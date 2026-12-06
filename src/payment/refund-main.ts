import { createPool } from '../shared/db.js';
import { refundOnce } from './refund.js';

const pool = createPool();
const gateway = process.env.GATEWAY_URL!;

for (;;) {
  let wait = 500;
  try {
    const r = await refundOnce(pool, {
      async refund(refundId, orderId, amountPaise) {
        const res = await fetch(`${gateway}/refund`, { method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ refundId, orderId, amountPaise }), signal: AbortSignal.timeout(3000) });
        if (!res.ok) throw new Error(`gateway ${res.status}`);
      },
    });
    if (r.done || r.failed) console.log(JSON.stringify(r));
    if (r.done > 0) wait = 0; // more may be waiting
    else if (r.failed > 0) wait = 1000; // the gateway is having trouble: back off
  } catch (e) {
    console.error(e);
    wait = 2000;
  }
  if (wait) await new Promise((r) => setTimeout(r, wait));
}
