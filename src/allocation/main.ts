import express from 'express';
import { createPool } from '../shared/db.js';
import { connectBroker, relayOnce } from '../shared/messaging.js';
import { requestRun, report, seedDemo, release, cancelCentre } from './run.js';
import { guard } from '../shared/auth.js';

const pool = createPool();
const broker = await connectBroker(process.env.AMQP_URL!);
broker.conn.on('close', () => process.exit(1));

const app = express();
app.use(guard(process.env.AUTH_SECRET!, [])); // everything here is staff only
app.use(express.json());

// Demo data on first start, so one command gives a usable platform.
if ((await pool.query('SELECT 1 FROM applicants LIMIT 1')).rowCount === 0)
  console.log('seeded', await seedDemo(pool, 2_000, 42));
app.post('/demo/seed', async (req, res) => {
  const count = Number(req.body?.applicants ?? 10_000), seed = Number(req.body?.seed ?? 42);
  if (!Number.isInteger(count) || count < 1 || count > 900_000 || !Number.isInteger(seed) || seed < 0)
    return res.status(400).json({ error: 'applicants 1..900000, seed >= 0' });
  res.json(await seedDemo(pool, count, seed));
});
app.post('/runs', async (_req, res) => res.status(202).json({ runId: await requestRun(pool) }));
app.get('/runs/:id', async (req, res) => {
  if (!/^[0-9a-f-]{36}$/.test(req.params.id)) return res.sendStatus(404);
  const r = await report(pool, req.params.id);
  if (!r) return res.sendStatus(404);
  res.json(r);
});
app.post('/runs/:id/release', async (req, res) => {
  if (!/^[0-9a-f-]{36}$/.test(req.params.id)) return res.sendStatus(404);
  const r = await release(pool, req.params.id);
  if (!r) return res.status(409).json({ error: 'run is not finished' });
  res.status(202).json(r);
});
app.post('/centres/:id/cancel', async (req, res) => {
  const r = await cancelCentre(pool, req.params.id);
  if (r === 'UNKNOWN') return res.status(404).json({ error: 'unknown centre' });
  if (r === 'BUSY') return res.status(409).json({ error: 'release the earlier re-placement run first' });
  if (r === null) return res.status(409).json({ error: 'no released run to start from' });
  if ('already' in r) return res.status(200).json({ cancelled: true });
  res.status(202).json(r);
});
app.listen(3001);

for (;;) {
  const n = await relayOnce(pool, broker.publish).catch((e) => { console.error(e); return 0; });
  if (n === 0) await new Promise((r) => setTimeout(r, 500));
}
