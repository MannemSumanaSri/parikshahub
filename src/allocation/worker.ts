import { createPool } from '../shared/db.js';
import { connectBroker } from '../shared/messaging.js';
import { executeRun } from './run.js';

const pool = createPool();
const broker = await connectBroker(process.env.AMQP_URL!);
broker.conn.on('close', () => process.exit(1));
// The service's relay publishes allocation.completed from the outbox.
await broker.consume('allocation.run', 'allocation.requested', async (e) => {
  const { runId } = e.payload as { runId: string };
  const done = await executeRun(pool, runId);
  console.log(JSON.stringify({ correlationId: e.correlationId, runId, executed: done }));
});
