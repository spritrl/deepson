import { requireAdmin } from '../_lib/auth.js';
import { getDb, readBody } from '../_lib/firebase.js';

export const STATUSES = ['nouvelle', 'en cours', 'acceptée', 'refusée'];

const validId = id => typeof id === 'string' && /^[A-Za-z0-9]{10,40}$/.test(id);

/* POST : mise à jour du statut d'une demande — DELETE : suppression définitive */
export default async function handler(req, res) {
  if (req.method !== 'POST' && req.method !== 'DELETE') return res.status(405).end();
  if (!requireAdmin(req, res)) return;
  let b;
  try { b = readBody(req); } catch { return res.status(400).end(); }
  if (!validId(b.id)) return res.status(400).json({ error: 'invalid' });

  const ref = getDb().collection('bookings').doc(b.id);

  if (req.method === 'DELETE') {
    try {
      await ref.delete();
      return res.status(200).json({ ok: true });
    } catch (e) {
      console.error('booking delete', e);
      return res.status(500).json({ error: 'server' });
    }
  }

  if (!STATUSES.includes(b.status)) return res.status(400).json({ error: 'invalid' });
  try {
    await ref.update({ status: b.status });
    res.status(200).json({ ok: true });
  } catch (e) {
    console.error('booking status', e);
    res.status(e.code === 5 ? 404 : 500).json({ error: 'server' });
  }
}
