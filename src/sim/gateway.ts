import express from 'express';
import { sign } from '../payment/app.js';

const app = express();
app.use(express.json());
const secret = process.env.GATEWAY_SECRET!;
const callbackUrl = process.env.CALLBACK_URL!;
const faults = { timeout: false, callbacks: 1, delayMs: 100, loseRefundEvery: 0 };
const charged = new Set<string>();

app.post('/faults', (req, res) => { Object.assign(faults, req.body); res.json(faults); });

app.post('/charge', (req, res) => {
  const { orderId } = req.body as { orderId: string };
  charged.add(orderId); // same order id is one charge
  const body = JSON.stringify({ orderId, status: 'SUCCESS' });
  for (let i = 0; i < faults.callbacks; i++)
    setTimeout(() => {
      fetch(callbackUrl, { method: 'POST', body,
        headers: { 'content-type': 'application/json', 'x-signature': sign(body, secret) } })
        .catch((e) => console.error('callback failed', String(e)));
    }, faults.delayMs * (i + 1));
  if (!faults.timeout) res.json({ accepted: true }); // otherwise never answer
});

// Refunds are idempotent by refund id. With loseRefundEvery = n, every n-th call is recorded
// but its answer is lost (504), as in a real timeout after the money moved.
const refunded = new Map<string, number>();
let refundCalls = 0;
app.post('/refund', (req, res) => {
  const { refundId, amountPaise } = req.body as { refundId: string; orderId: string; amountPaise: number };
  refundCalls++;
  const repeat = refunded.has(refundId);
  if (!repeat) refunded.set(refundId, amountPaise);
  if (faults.loseRefundEvery > 0 && refundCalls % faults.loseRefundEvery === 0) return void res.sendStatus(504);
  res.json({ refunded: true, repeat });
});
app.get('/refunds', (_req, res) => res.json({
  distinct: refunded.size, calls: refundCalls, totalPaise: [...refunded.values()].reduce((a, b) => a + b, 0) }));

app.get('/status/:orderId', (req, res) =>
  res.json({ status: charged.has(req.params.orderId) ? 'SUCCESS' : 'UNKNOWN' }));

// Re-sends the success callback now: stands in for one arriving an hour late.
app.post('/replay/:orderId', async (req, res) => {
  const body = JSON.stringify({ orderId: req.params.orderId, status: 'SUCCESS' });
  const r = await fetch(callbackUrl, { method: 'POST', body,
    headers: { 'content-type': 'application/json', 'x-signature': sign(body, secret) } });
  res.json({ delivered: r.status });
});

app.listen(4000);
