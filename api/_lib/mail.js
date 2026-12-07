/* Envoi d'email via l'API Resend (variable RESEND_API_KEY).
   Expéditeur : un domaine vérifié dans Resend (BOOKING_FROM),
   destinataire : l'adresse agence (BOOKING_TO). */
const FROM = process.env.BOOKING_FROM || 'DEEPSON Booking <booking@airsky.agency>';
const TO = process.env.BOOKING_TO || 'deepson@airsky.agency';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const LABELS = { type: 'Type', date: 'Date', horaires: 'Horaires', lieu: 'Lieu', invites: 'Invités', budget: 'Budget', nom: 'Nom', etablissement: 'Établissement', email: 'Email', telephone: 'Téléphone', message: 'Message' };

export async function sendBookingMail(data) {
  const key = process.env.RESEND_API_KEY;
  if (!key) throw new Error('RESEND_API_KEY manquant');
  const rows = Object.entries(LABELS).filter(([k]) => data[k]);
  const text = rows.map(([k, l]) => `${l} : ${data[k]}`).join('\n');
  const html = `<table cellpadding="6" style="border-collapse:collapse;font-family:sans-serif;font-size:14px">${rows
    .map(([k, l]) => `<tr><th align="left" valign="top" style="border-bottom:1px solid #eee">${l}</th><td style="border-bottom:1px solid #eee;white-space:pre-wrap">${esc(data[k])}</td></tr>`)
    .join('')}</table>`;
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: FROM,
      to: [TO],
      reply_to: data.email,
      subject: `Proposition de booking · ${data.type} · ${data.date} · ${data.lieu}`,
      text,
      html,
    }),
  });
  if (!r.ok) throw new Error(`resend ${r.status} ${await r.text().catch(() => '')}`);
}

/* Emails rédigés depuis l'admin : envoyés au nom de l'adresse agence
   (MAIL_FROM). */
export const MAIL_ADDRESS = process.env.MAIL_ADDRESS || 'deepson@airsky.agency';
const MAIL_FROM = process.env.MAIL_FROM || `DEEPSON <${MAIL_ADDRESS}>`;
/* Les réponses partent vers un sous-domaine reçu par Resend (MX → Resend),
   le domaine principal restant chez ImprovMX → Gmail. */
export const REPLY_ADDRESS = process.env.REPLY_ADDRESS || 'deepson@reply.airsky.agency';

const textToHtml = text =>
  `<div style="font-family:Helvetica,Arial,sans-serif;font-size:15px;line-height:1.55;color:#111">${esc(text)
    .split(/\n{2,}/)
    .map(p => `<p style="margin:0 0 14px">${p.replace(/\n/g, '<br>')}</p>`)
    .join('')}</div>`;

export async function sendMail({ to, cc = [], subject, text, headers, replyTo, attachments }) {
  const key = process.env.RESEND_API_KEY;
  if (!key) throw new Error('RESEND_API_KEY manquant');
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: MAIL_FROM,
      to,
      ...(cc.length ? { cc } : {}),
      reply_to: replyTo || REPLY_ADDRESS,
      subject,
      text,
      html: textToHtml(text),
      ...(headers ? { headers } : {}),
      ...(attachments?.length ? { attachments } : {}),
    }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`resend ${r.status} ${j.message || ''}`);
  return j.id;
}

/* Copie des réponses reçues vers la boîte de l'agence (Gmail) */
export const NOTIFY_TO = process.env.BOOKING_TO || MAIL_ADDRESS;
