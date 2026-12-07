import crypto from 'node:crypto';
import { readBody } from './_lib/firebase.js';
import { MAIL_ADDRESS } from './_lib/mail.js';
import { findThread, addMessage, htmlToText, msgIds } from './_lib/threads.js';

/* Webhook ImprovMX : chaque email reçu sur l'adresse agence est rattaché à son fil.
   Destination à ajouter à l'alias dans ImprovMX (en plus de Gmail) :
   https://<site>/api/inbound?key=<INBOUND_SECRET>&attachments=false */
const keyOk = k => {
  const s = process.env.INBOUND_SECRET;
  if (!s || typeof k !== 'string') return false;
  const a = crypto.createHash('sha256').update(k).digest(), b = crypto.createHash('sha256').update(s).digest();
  return crypto.timingSafeEqual(a, b);
};

const header = (h, name) => {
  const k = Object.keys(h || {}).find(x => x.toLowerCase() === name);
  const v = k ? h[k] : '';
  return Array.isArray(v) ? v.join(' ') : String(v ?? '');
};
const addr = v => String(v?.email ?? v ?? '').trim().toLowerCase();

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).end();
  if (!keyOk(req.query?.key)) return res.status(401).end();

  let b;
  try { b = readBody(req); } catch { return res.status(400).end(); }
  const from = addr(b.from);
  if (!from || from === MAIL_ADDRESS) return res.status(200).json({ ignored: true });

  const subject = String(b.subject ?? '').replace(/\s+/g, ' ').trim().slice(0, 300) || '(sans objet)';
  const text = (String(b.text ?? '').trim() || htmlToText(b.html)).replace(/\r\n/g, '\n').slice(0, 50000);
  const messageId = (msgIds(b['message-id'] || header(b.headers, 'message-id'))[0] || '').slice(0, 300);
  const refs = [...new Set([...msgIds(header(b.headers, 'references')), ...msgIds(header(b.headers, 'in-reply-to'))])];
  const list = v => (Array.isArray(v) ? v : []).map(addr).filter(Boolean);

  try {
    const threadId = await findThread({ refs, from, subject });
    await addMessage(threadId, {
      dir: 'in',
      from,
      fromName: String(b.from?.name ?? '').slice(0, 120),
      to: list(b.to),
      cc: list(b.cc),
      subject,
      text,
      messageId: messageId || null,
      attachments: (b.attachments || []).map(a => String(a?.name ?? '')).filter(Boolean).slice(0, 20),
    }, { unread: true });
    res.status(200).json({ ok: true });
  } catch (e) {
    console.error('inbound', e);
    res.status(500).json({ error: 'server' });
  }
}
