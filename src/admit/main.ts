import express from 'express';
import { createPool } from '../shared/db.js';
import { cardState, changePhoto, keyOf, progress } from './cards.js';
import { connectBroker, relayOnce } from '../shared/messaging.js';
import { isJpeg, isPng } from './render.js';
import { makeToken, readToken } from './token.js';
import { s3Storage } from './storage.js';
import { guard } from '../shared/auth.js';

const pool = createPool();
const secret = process.env.CARD_SECRET!;
const storage = await s3Storage(process.env.S3_ENDPOINT!);
const broker = await connectBroker(process.env.AMQP_URL!);
broker.conn.on('close', () => process.exit(1));
const app = express();
app.use(guard(process.env.AUTH_SECRET!, [
  { method: 'GET', path: /^\/verify\/[^/]+$/, allow: 'public' },
  { method: 'GET', path: /^\/applicants\/([^/]+)\/card$/, allow: ['candidate'], owner: (m) => m[1] },
  { method: 'PUT', path: /^\/applicants\/([^/]+)\/photo$/, allow: ['candidate'], owner: (m) => m[1] },
  // The QR code holds the same token, so downloading also needs the owner's login.
  { method: 'GET', path: /^\/cards\/([^/]+)$/, allow: ['candidate'],
    owner: (m) => readToken(m[1]!, secret)?.applicantId },
]));
app.use(express.json());

app.get('/releases/:no/progress', async (req, res) => {
  const p = await progress(pool, Number(req.params.no) || 0);
  if (!p) return res.sendStatus(404);
  res.json(p);
});

// A sample of one release's cards, for staff to inspect. Newest photo version only.
app.get('/releases/:no/cards', async (req, res) => {
  const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 5000);
  const { rows } = await pool.query(
    `SELECT applicant_id AS "applicantId", centre_id AS "centreId", shift, status, version FROM cards
     WHERE release_no = $1 ORDER BY applicant_id, version LIMIT $2`, [Number(req.params.no) || 0, limit]);
  res.json({ cards: rows });
});

app.get('/applicants/:id/card', async (req, res) => {
  const { rows } = await pool.query(
    `SELECT release_no, version, status FROM cards WHERE applicant_id = $1
     ORDER BY release_no DESC, version DESC LIMIT 1`,
    [req.params.id]);
  if (!rows[0]) return res.sendStatus(404);
  const token = makeToken(rows[0].release_no, req.params.id, secret, rows[0].version);
  res.json({ status: rows[0].status,
    download: rows[0].status === 'READY' ? `/cards/${token}` : null, verify: `/verify/${token}` });
});

app.get('/cards/:token', async (req, res) => {
  const t = readToken(req.params.token, secret);
  const card = t && await cardState(pool, t.releaseNo, t.applicantId, t.version);
  if (!t || !card || card.status !== 'READY') return res.sendStatus(404);
  if (!card.current) return res.status(410).json({ error: 'card has been replaced' });
  res.type('application/pdf').send(await storage.get(keyOf(t.releaseNo, t.applicantId, t.version)));
});

// Public QR check: no personal details.
app.get('/verify/:token', async (req, res) => {
  const t = readToken(req.params.token, secret);
  const card = t && await cardState(pool, t.releaseNo, t.applicantId, t.version);
  if (!card) return res.status(404).json({ valid: false });
  res.json(card.current ? { valid: true, centreId: card.centreId, shift: card.shift } : { valid: false });
});

// The candidate's own photo, as a PNG or JPEG up to 200 KB. Only their card is made again.
app.put('/applicants/:id/photo', express.raw({ type: () => true, limit: '200kb' }), async (req, res) => {
  const image = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  if (!isPng(image) && !isJpeg(image)) return res.status(400).json({ error: 'send a PNG or JPEG body' });
  const r = await changePhoto({ pool, storage }, req.params.id, image, req.header('x-correlation-id')!);
  if (!r) return res.status(409).json({ error: 'another change was in progress; send it again' });
  res.status(202).json(r);
});

// Every card ever made for an applicant, for the helpdesk. Staff only.
app.get('/applicants/:id/cards', async (req, res) => {
  const { rows } = await pool.query(
    `SELECT c.release_no AS "releaseNo", c.version, c.centre_id AS "centreId", c.shift, c.status,
            NOT EXISTS (SELECT 1 FROM cards n WHERE n.applicant_id = c.applicant_id
                        AND (n.release_no, n.version) > (c.release_no, c.version)) AS current
     FROM cards c WHERE c.applicant_id = $1 ORDER BY c.release_no, c.version`, [req.params.id]);
  res.json({ cards: rows });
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

for (;;) { // publishes this service's events (photo changes) from its outbox
  const n = await relayOnce(pool, broker.publish).catch((e) => { console.error(e); return 0; });
  if (n === 0) await new Promise((r) => setTimeout(r, 500));
}
