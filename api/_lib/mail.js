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
