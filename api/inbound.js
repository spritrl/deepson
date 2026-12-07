import crypto from 'node:crypto';
import { MAIL_ADDRESS, REPLY_ADDRESS, NOTIFY_TO, sendMail } from './_lib/mail.js';
import { getDb, FieldValue } from './_lib/firebase.js';
import { findThread, addMessage, htmlToText, msgIds } from './_lib/threads.js';

/* Webhook Resend « email.received » : les réponses envoyées à REPLY_ADDRESS
   (sous-domaine dont le MX pointe vers Resend) sont rattachées à leur fil.
   Signature Svix vérifiée avec RESEND_WEBHOOK_SECRET (whsec_…). */
export const config = { api: { bodyParser: false } };

async function rawBody(req) {
  if (typeof req.body === 'string') return req.body;
  if (Buffer.isBuffer(req.body)) return req.body.toString('utf8');
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return Buffer.concat(chunks).toString('utf8');
}

function verify(headers, body) {
  const secret = process.env.RESEND_WEBHOOK_SECRET;
  const id = headers['svix-id'], ts = headers['svix-timestamp'], sigs = headers['svix-signature'];
  if (!secret || !id || !ts || !sigs) return false;
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false;
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  const expected = crypto.createHmac('sha256', key).update(`${id}.${ts}.${body}`).digest();
  return String(sigs).split(' ').some(s => {
    const [v, sig] = s.split(',');
    if (v !== 'v1' || !sig) return false;
    const got = Buffer.from(sig, 'base64');
    return got.length === expected.length && crypto.timingSafeEqual(got, expected);
  });
}

const api = path => fetch(`https://api.resend.com${path}`, { headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}` } });

/* En-têtes de threading : dans headers si Resend les fournit, sinon lus dans le message brut */
async function threadingRefs(mail) {
  const h = mail.headers || {};
  let refs = [...msgIds(h.references), ...msgIds(h['in-reply-to'])];
  if (!refs.length && mail.raw?.download_url) {
    try {
      const raw = await (await fetch(mail.raw.download_url)).text();
      const head = raw.split(/\r?\n\r?\n/)[0].replace(/\r?\n[ \t]+/g, ' ');
      for (const line of head.split(/\r?\n/)) if (/^(references|in-reply-to):/i.test(line)) refs.push(...msgIds(line));
    } catch (e) { console.error('inbound raw', e); }
  }
  return [...new Set(refs)];
}

const addr = v => String(v ?? '').match(/<([^>]+)>/)?.[1] ?? String(v ?? '').trim();
const name = v => String(v ?? '').match(/^\s*"?([^"<]*?)"?\s*</)?.[1] ?? '';
const list = v => (Array.isArray(v) ? v : []).map(x => addr(x).toLowerCase()).filter(Boolean);

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).end();
  const body = await rawBody(req);
  if (!verify(req.headers, body)) return res.status(401).end();

  let evt;
  try { evt = JSON.parse(body); } catch { return res.status(400).end(); }
  if (evt.type !== 'email.received' || !evt.data?.email_id) return res.status(200).json({ ignored: true });

  /* Resend peut renvoyer le même événement : un marqueur par email reçu */
  const db = getDb(), mark = db.collection('inbound').doc(String(evt.data.email_id).replace(/[^\w-]/g, '').slice(0, 100));
  if ((await mark.get()).exists) return res.status(200).json({ duplicate: true });

  try {
    const r = await api(`/emails/receiving/${encodeURIComponent(evt.data.email_id)}`);
    if (!r.ok) throw new Error(`resend get ${r.status} ${await r.text().catch(() => '')}`);
    const mail = await r.json();

    const from = addr(mail.from).toLowerCase();
    if (!from || from === MAIL_ADDRESS || from === REPLY_ADDRESS) return res.status(200).json({ ignored: true });
    const subject = String(mail.subject ?? '').replace(/\s+/g, ' ').trim().slice(0, 300) || '(sans objet)';
    const text = (String(mail.text ?? '').trim() || htmlToText(mail.html)).replace(/\r\n/g, '\n').slice(0, 50000);
    const refs = await threadingRefs(mail);

    const threadId = await findThread({ refs, from, subject });
    await addMessage(threadId, {
      dir: 'in',
      from,
      fromName: name(mail.headers?.from || mail.from).slice(0, 120),
      to: list(mail.to),
      cc: list(mail.cc),
      subject,
      text,
      messageId: msgIds(mail.message_id)[0] || null,
      attachments: (mail.attachments || []).map(a => String(a?.filename ?? '')).filter(Boolean).slice(0, 20),
    }, { unread: true });
    await mark.set({ at: FieldValue.serverTimestamp() });

    /* Copie dans Gmail (avec pièces jointes) : en cas d'échec, le message reste dans l'admin */
    try {
      const atts = [];
      if (mail.attachments?.length) {
        const la = await api(`/emails/receiving/${encodeURIComponent(mail.id)}/attachments`);
        const j = la.ok ? await la.json() : {};
        for (const a of j.data || []) if (a.download_url) atts.push({ filename: a.filename, path: a.download_url });
      }
      await sendMail({
        to: [NOTIFY_TO],
        subject: `[Réponse] ${subject}`,
        text: `De : ${mail.from}\nÀ répondre depuis l'admin DEEPSON (fil de discussion).\n\n${text}`,
        replyTo: from,
        attachments: atts.slice(0, 10),
      });
    } catch (e) { console.error('inbound notify', e); }

    res.status(200).json({ ok: true });
  } catch (e) {
    console.error('inbound', e);
    res.status(500).json({ error: 'server' });
  }
}
