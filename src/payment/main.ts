import { createPool } from '../shared/db.js';
import { connectBroker, relayOnce } from '../shared/messaging.js';
import { createApp } from './app.js';

const env = (k: string) => { const v = process.env[k]; if (!v) throw new Error(`${k} is required`); return v; };

const pool = createPool(env('DATABASE_URL'));
const broker = await connectBroker(env('AMQP_URL'));
// If the broker connection drops, exit and let the container restart.
broker.conn.on('close', () => process.exit(1));
const gatewayUrl = env('GATEWAY_URL');

createApp(pool, {
  async charge(orderId, amountPaise) {
    const r = await fetch(`${gatewayUrl}/charge`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ orderId, amountPaise }), signal: AbortSignal.timeout(2000),
    });
    if (!r.ok) throw new Error(`gateway ${r.status}`);
  },
}, env('GATEWAY_SECRET')).listen(3000);

for (;;) {
  const n = await relayOnce(pool, broker.publish).catch((e) => { console.error(e); return 0; });
  if (n === 0) await new Promise((r) => setTimeout(r, 500));
}
