import { createPool } from '../shared/db.js';
import { connectBroker, relayOnce } from '../shared/messaging.js';
import { s3Storage } from '../shared/storage.js';
import { createApp } from './app.js';

const pool = createPool();
const storage = await s3Storage(process.env.S3_ENDPOINT!, 'answer-sheets');
const broker = await connectBroker(process.env.AMQP_URL!);
broker.conn.on('close', () => process.exit(1));
createApp(pool, storage).listen(3003);

for (;;) {
  const n = await relayOnce(pool, broker.publish).catch((e) => { console.error(e); return 0; });
  if (n === 0) await new Promise((r) => setTimeout(r, 500));
}
