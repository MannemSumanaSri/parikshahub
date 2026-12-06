/** SMS and WhatsApp simulator with switches for drops, rate limit, late receipts and outage. */
import express from 'express';
import { createHash } from 'node:crypto';

const app = express();
app.use(express.json({ limit: '1mb' }));
const defaults = { dropRate: 0, seed: 42, smsPerSecond: 100, whatsappDelayMs: 2000, down: false };
let faults = { ...defaults };
type Entry = { channel: string; to: string; times: number; deliverAt: number };
const log = new Map<string, Entry>();
let recent: number[] = [];

app.post('/faults', (req, res) => { faults = { ...defaults, ...req.body }; res.json(faults); });

app.post('/:channel/send', (req, res) => {
  if (faults.down) return res.sendStatus(503);
  const { channel } = req.params, { id, to } = req.body as { id: string; to: string };
  const now = Date.now();
  if (channel === 'sms') {
    recent = recent.filter((t) => t > now - 1000);
    if (recent.length >= faults.smsPerSecond) return res.sendStatus(429);
    recent.push(now);
  }
  // Drops depend only on the seed and the candidate's number within a run, so a seed repeats them.
  // The sender is not told.
  const n = createHash('sha256').update(`${faults.seed}:${to.slice(to.lastIndexOf('-') + 1)}`).digest().readUInt32BE(0) / 2 ** 32;
  const dropped = channel === 'sms' && n < faults.dropRate;
  const old = log.get(id);
  log.set(id, { channel, to, times: (old?.times ?? 0) + 1,
    deliverAt: dropped ? Infinity : now + (channel === 'whatsapp' ? faults.whatsappDelayMs : 0) });
  res.status(202).json({ accepted: true });
});

app.post('/:channel/status', (req, res) => {
  if (faults.down) return res.sendStatus(503);
  const ids = req.body.ids as string[];
  res.json({ delivered: ids.filter((id) => (log.get(id)?.deliverAt ?? Infinity) <= Date.now()) });
});

app.get('/stats', (req, res) => {
  const prefix = String(req.query.prefix ?? '');
  const mine = [...log.values()].filter((e) => e.to.startsWith(prefix));
  const of = (c: string) => mine.filter((e) => e.channel === c);
  res.json({ sms: of('sms').length, smsDropped: of('sms').filter((e) => e.deliverAt === Infinity).length,
    whatsapp: of('whatsapp').length, sentTwice: mine.filter((e) => e.times > 1).length });
});

app.listen(4001);
