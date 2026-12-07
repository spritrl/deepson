import { requireAdmin } from '../_lib/auth.js';
import { getDb, readBody } from '../_lib/firebase.js';
import { sendMail, MAIL_ADDRESS } from '../_lib/mail.js';
import { addMessage, threadRef, validId } from '../_lib/threads.js';

const EMAIL = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;
const MAX_RECIPIENTS = 20;
const iso = t => t?.toDate?.().toISOString() ?? null;

/* Liste d'adresses : tableau ou chaîne séparée par virgules / points-virgules */
const parseList = v =>
  (Array.isArray(v) ? v : String(v ?? '').split(/[,;\n]/))
    .map(s => String(s).trim().toLowerCase())
    .filter(Boolean);

/* GET : liste des fils (ou un fil avec ses messages : ?thread=id, le marque lu)
   POST : envoi d'un email (nouveau fil, ou réponse dans un fil : threadId)
   PATCH : { thread, unread } — DELETE : { thread } suppression du fil */
export default async function handler(req, res) {
  if (!requireAdmin(req, res)) return;
  const db = getDb();

  try {
    if (req.method === 'GET') {
      const id = req.query?.thread;
      if (id) {
        if (!validId(id)) return res.status(400).json({ error: 'invalid' });
        const tRef = db.collection('threads').doc(id);
        const [t, msgs] = await Promise.all([tRef.get(), tRef.collection('messages').orderBy('at').get()]);
        if (!t.exists) return res.status(404).json({ error: 'not found' });
        if (t.data().unread) await tRef.update({ unread: false });
        const { msgIds, ...x } = t.data();
        return res.status(200).json({
          thread: { id, ...x, unread: false, lastAt: iso(x.lastAt), createdAt: iso(x.createdAt) },
          messages: msgs.docs.map(d => ({ id: d.id, ...d.data(), at: iso(d.data().at) })),
        });
      }
      const snap = await db.collection('threads').orderBy('lastAt', 'desc').limit(200).get();
      const threads = snap.docs.map(d => {
        const { msgIds, norm, ...x } = d.data();
        return { id: d.id, ...x, lastAt: iso(x.lastAt), createdAt: iso(x.createdAt) };
      });
      return res.status(200).json({ from: MAIL_ADDRESS, threads });
    }

    let b;
    try { b = readBody(req); } catch { return res.status(400).json({ error: 'json' }); }

    if (req.method === 'PATCH' || req.method === 'DELETE') {
      if (!validId(b.thread)) return res.status(400).json({ error: 'invalid' });
      const tRef = db.collection('threads').doc(b.thread);
      if (req.method === 'PATCH') await tRef.update({ unread: !!b.unread });
      else await db.recursiveDelete(tRef);
      return res.status(200).json({ ok: true });
    }

    if (req.method !== 'POST') return res.status(405).end();

    const to = parseList(b.to), cc = parseList(b.cc);
    const subject = String(b.subject ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
    const text = String(b.text ?? '').replace(/\r\n/g, '\n').trim().slice(0, 20000);
    const bookingId = validId(b.bookingId) ? b.bookingId : null;
    let threadId = validId(b.threadId) ? b.threadId : null;

    if (!to.length) return res.status(400).json({ error: 'Destinataire manquant' });
    const bad = [...to, ...cc].find(a => !EMAIL.test(a));
    if (bad) return res.status(400).json({ error: `Adresse invalide : ${bad}` });
    if (to.length + cc.length > MAX_RECIPIENTS) return res.status(400).json({ error: 'Trop de destinataires' });
    if (!subject) return res.status(400).json({ error: 'Objet manquant' });
    if (!text) return res.status(400).json({ error: 'Message vide' });

    /* Réponse dans un fil : en-têtes de threading vers le dernier message reçu */
    let lastIn = null, create = false;
    if (threadId) {
      const tRef = db.collection('threads').doc(threadId);
      const [t, last] = await Promise.all([tRef.get(), tRef.collection('messages').orderBy('at', 'desc').limit(50).get()]);
      if (!t.exists) threadId = null;
      else lastIn = last.docs.map(d => d.data()).find(m => m.dir === 'in' && m.messageId)?.messageId || null;
    }
    if (!threadId) { threadId = db.collection('threads').doc().id; create = true; }
    const headers = { References: [threadRef(threadId), lastIn].filter(Boolean).join(' ') };
    if (lastIn) headers['In-Reply-To'] = lastIn;

    let resendId;
    try {
      resendId = await sendMail({ to, cc, subject, text, headers });
    } catch (e) {
      console.error('mail send', e);
      return res.status(502).json({ error: "L'envoi a échoué" });
    }

    /* L'email est parti : l'enregistrement dans le fil est secondaire */
    try {
      await addMessage(threadId, { dir: 'out', from: MAIL_ADDRESS, to, cc, subject, text, resendId: resendId || null }, { bookingId, create });
      return res.status(201).json({ ok: true, saved: true, threadId });
    } catch (e) {
      console.error('mail save', e);
      return res.status(201).json({ ok: true, saved: false });
    }
  } catch (e) {
    console.error('mail', req.method, e);
    return res.status(500).json({ error: 'server' });
  }
}
