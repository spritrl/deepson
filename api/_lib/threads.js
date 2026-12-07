import crypto from 'node:crypto';
import { getDb, FieldValue } from './firebase.js';
import { MAIL_ADDRESS } from './mail.js';

/* Fils de discussion : threads/{id} + threads/{id}/messages/{id}
   - les emails envoyés portent « References: <t-{id}@domaine> » : les réponses
     reprennent cet en-tête, ce qui permet de retrouver le fil ;
   - à défaut : In-Reply-To / References connus, puis même correspondant + même objet. */
const DOMAIN = MAIL_ADDRESS.split('@')[1];
export const threadRef = id => `<t-${id}@${DOMAIN}>`;
const TOKEN = new RegExp(`<t-([A-Za-z0-9]{10,40})@${DOMAIN.replace(/\./g, '\\.')}>`, 'i');

export const validId = id => typeof id === 'string' && /^[A-Za-z0-9]{10,40}$/.test(id);
export const normSubject = s =>
  String(s ?? '').replace(/^(\s*((re|fwd?|tr|aw|sv|réf)\s*(\[\d+\])?\s*:|\[[^\]]*\]))+\s*/i, '').replace(/\s+/g, ' ').trim().toLowerCase();
export const snippet = t => String(t ?? '').replace(/^>.*$/gm, '').replace(/\s+/g, ' ').trim().slice(0, 160);
export const msgIds = v => String(v ?? '').match(/<[^<>\s]+>/g) || [];
/* Firestore n'accepte pas n'importe quel caractère dans un array-contains-any : on stocke un hash */
const hid = id => crypto.createHash('sha1').update(id.toLowerCase()).digest('hex').slice(0, 20);

export function htmlToText(html) {
  return String(html ?? '')
    .replace(/<(head|style|script)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h\d|blockquote)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&amp;/g, '&')
    .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

/* Retrouve le fil auquel rattacher un email reçu */
export async function findThread({ refs, from, subject }) {
  const db = getDb();
  for (const r of refs) {
    const m = r.match(TOKEN);
    if (m) {
      const doc = await db.collection('threads').doc(m[1]).get();
      if (doc.exists) return doc.id;
    }
  }
  if (refs.length) {
    const snap = await db.collection('threads').where('msgIds', 'array-contains-any', refs.slice(-30).map(hid)).limit(1).get();
    if (!snap.empty) return snap.docs[0].id;
  }
  const subj = normSubject(subject);
  if (subj) {
    const snap = await db.collection('threads').where('participants', 'array-contains', from).limit(50).get();
    const hit = snap.docs
      .filter(d => d.data().norm === subj)
      .sort((a, b) => (b.data().lastAt?.toMillis?.() || 0) - (a.data().lastAt?.toMillis?.() || 0))[0];
    if (hit) return hit.id;
  }
  return null;
}

/* Ajoute un message à un fil ; le fil est créé si threadId est null ou si create
   est vrai (id choisi à l'avance). Renvoie l'id du fil. */
export async function addMessage(threadId, msg, { bookingId = null, unread = false, create = false } = {}) {
  const db = getDb();
  const isNew = create || !threadId;
  const tRef = threadId ? db.collection('threads').doc(threadId) : db.collection('threads').doc();
  const mRef = tRef.collection('messages').doc();
  const external = msg.dir === 'in' ? [msg.from] : [...msg.to, ...(msg.cc || [])];
  const batch = db.batch();
  batch.set(mRef, { ...msg, at: FieldValue.serverTimestamp() });
  const upd = {
    participants: FieldValue.arrayUnion(...external.filter(a => a !== MAIL_ADDRESS)),
    lastAt: FieldValue.serverTimestamp(),
    lastDir: msg.dir,
    snippet: snippet(msg.text),
    count: FieldValue.increment(1),
    unread,
  };
  if (msg.messageId) upd.msgIds = FieldValue.arrayUnion(hid(msg.messageId));
  if (isNew) Object.assign(upd, { subject: msg.subject, norm: normSubject(msg.subject), bookingId, createdAt: FieldValue.serverTimestamp() });
  else if (bookingId) upd.bookingId = bookingId;
  batch.set(tRef, upd, { merge: true });
  await batch.commit();
  return tRef.id;
}
