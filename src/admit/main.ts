import express from 'express';
import { createPool } from '../shared/db.js';
import { cardState, keyOf, progress } from './cards.js';
import { makeToken, readToken } from './token.js';
import { s3Storage } from './storage.js';

const pool = createPool();
const secret = process.env.CARD_SECRET!;
const storage = await s3Storage(process.env.S3_ENDPOINT!);
const app = express();
app.use(express.json());

app.get('/releases/:no/progress', async (req, res) => {
  const p = await progress(pool, Number(req.params.no) || 0);
  if (!p) return res.sendStatus(404);
  res.json(p);
});

// TODO: require the candidate's own login. Until then this exposes seat details by id.
app.get('/applicants/:id/card', async (req, res) => {
  const { rows } = await pool.query(
    'SELECT release_no, status FROM cards WHERE applicant_id = $1 ORDER BY release_no DESC LIMIT 1',
    [req.params.id]);
  if (!rows[0]) return res.sendStatus(404);
  const token = makeToken(rows[0].release_no, req.params.id, secret);
  res.json({ status: rows[0].status,
    download: rows[0].status === 'READY' ? `/cards/${token}` : null, verify: `/verify/${token}` });
});

app.get('/cards/:token', async (req, res) => {
  const t = readToken(req.params.token, secret);
  const card = t && await cardState(pool, t.releaseNo, t.applicantId);
  if (!t || !card || card.status !== 'READY') return res.sendStatus(404);
  if (!card.current) return res.status(410).json({ error: 'card has been replaced' });
  res.type('application/pdf').send(await storage.get(keyOf(t.releaseNo, t.applicantId)));
});

// Public QR check: no personal details.
app.get('/verify/:token', async (req, res) => {
  const t = readToken(req.params.token, secret);
  const card = t && await cardState(pool, t.releaseNo, t.applicantId);
  if (!card) return res.status(404).json({ valid: false });
  res.json(card.current ? { valid: true, centreId: card.centreId, shift: card.shift } : { valid: false });
});

if (process.env.DEMO_FAULTS === '1') {
  app.post('/demo/faults/crash-worker', async (req, res) => {
    await pool.query(
      `INSERT INTO faults VALUES ('crash', $1) ON CONFLICT (name) DO UPDATE SET after_cards = $1`,
      [Number(req.body?.afterCards) || 100]);
    res.json({ armed: true });
  });
  app.get('/demo/faults', async (_req, res) => res.json((await pool.query('SELECT * FROM faults')).rows));
}
app.listen(3002);
