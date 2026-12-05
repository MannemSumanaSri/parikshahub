import express from 'express';
import { sign } from '../payment/app.js';

const app = express();
app.use(express.json());
const secret = process.env.GATEWAY_SECRET!;
const callbackUrl = process.env.CALLBACK_URL!;
const faults = { timeout: false, callbacks: 1, delayMs: 100 };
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

app.get('/status/:orderId', (req, res) =>
  res.json({ status: charged.has(req.params.orderId) ? 'SUCCESS' : 'UNKNOWN' }));

app.listen(4000);
