import { createPool } from '../shared/db.js';
import { connectBroker } from '../shared/messaging.js';
import { applyBatch, type Batch } from './store.js';

const pool = createPool();
const broker = await connectBroker(process.env.AMQP_URL!);
broker.conn.on('close', () => process.exit(1));
await broker.consume('results.apply', async (e) => {
  const batch = e.payload as Batch;
  await applyBatch(pool, batch);
  console.log(JSON.stringify({ correlationId: e.correlationId, revision: batch.revision, rows: batch.rows.length }));
});
