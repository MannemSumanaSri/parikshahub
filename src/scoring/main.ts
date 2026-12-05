import { createPool } from '../shared/db.js';
import { connectBroker, relayOnce } from '../shared/messaging.js';
import { s3Storage } from '../shared/storage.js';
import express from 'express';
import { createApp } from './app.js';
import { guard } from '../shared/auth.js';

const pool = createPool();
const storage = await s3Storage(process.env.S3_ENDPOINT!, 'answer-sheets');
const broker = await connectBroker(process.env.AMQP_URL!);
broker.conn.on('close', () => process.exit(1));
const root = express();
root.use(guard(process.env.AUTH_SECRET!, [
  { method: 'POST', path: /^\/uploads$/, allow: ['hub'] },
  { method: 'PUT', path: /^\/uploads\/[^/]+\/chunks\/\d+$/, allow: ['hub'] },
  { method: 'POST', path: /^\/uploads\/[^/]+\/complete$/, allow: ['hub'] },
  { method: 'GET', path: /^\/candidates\/\d\/([^/]+)\/explanation$/, allow: ['candidate'], owner: (m) => m[1] },
]));
root.use(createApp(pool, storage));
root.listen(3003);

for (;;) {
  const n = await relayOnce(pool, broker.publish).catch((e) => { console.error(e); return 0; });
  if (n === 0) await new Promise((r) => setTimeout(r, 500));
}
