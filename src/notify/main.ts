import express from 'express';
import { createPool } from '../shared/db.js';
import { guard } from '../shared/auth.js';
import { queueResults, report } from './dispatch.js';

const pool = createPool();
const app = express();
app.use(guard(process.env.AUTH_SECRET!, [])); // staff only
app.use(express.json());
app.get('/report', async (req, res) => res.json(await report(pool, String(req.query.prefix ?? ''))));

if (process.env.DEMO_FAULTS === '1') {
  // Synthetic publication, so large volumes can be tried without scanning sheets.
  app.post('/demo/notify', async (req, res) => {
    const count = Number(req.body?.count), prefix = String(req.body?.prefix ?? '');
    if (!Number.isInteger(count) || count < 1 || count > 50_000 || !/^[\w-]{1,40}$/.test(prefix))
      return res.status(400).json({ error: 'count 1..50000 and a prefix are required' });
    await queueResults(pool, { revision: 0, publishAt: new Date().toISOString(),
      rows: Array.from({ length: count }, (_, i) => ({ shift: 1, rollNo: `${prefix}${i}` })) });
    res.sendStatus(202);
  });
}
app.listen(3005);
