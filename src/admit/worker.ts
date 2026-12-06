import { createPool } from '../shared/db.js';
import { connectBroker } from '../shared/messaging.js';
import { processBatch, regenerate, type SeatBatch } from './cards.js';
import { s3Storage } from './storage.js';

const pool = createPool();
const storage = await s3Storage(process.env.S3_ENDPOINT!);
const broker = await connectBroker(process.env.AMQP_URL!);
broker.conn.on('close', () => process.exit(1));

/** Scenario fault: a real process crash, partway through a batch. */
async function maybeCrash() {
  if (process.env.DEMO_FAULTS !== '1') return;
  const r = await pool.query(`UPDATE faults SET after_cards = after_cards - 1 WHERE name = 'crash'
                              RETURNING after_cards`);
  if (r.rows[0] && r.rows[0].after_cards <= 0) {
    await pool.query(`DELETE FROM faults WHERE name = 'crash'`);
    console.error('injected crash');
    process.exit(1);
  }
}

const deps = { pool, storage, secret: process.env.CARD_SECRET!,
  publicUrl: process.env.PUBLIC_URL ?? 'http://localhost:3002', afterCard: maybeCrash };

// Urgent work (reissued cards, photo changes) is always taken before the bulk queue.
await broker.consumeInOrder(['cards.urgent', 'cards.generate'], async (e) => {
  if (e.type === 'card.regenerate') {
    const made = await regenerate(deps, e.payload as { releaseNo: number; applicantId: string; version: number });
    console.log(JSON.stringify({ correlationId: e.correlationId, urgent: 'photo', made }));
    return;
  }
  const batch = e.payload as SeatBatch;
  const made = await processBatch(deps, batch);
  console.log(JSON.stringify({ correlationId: e.correlationId, type: e.type, releaseNo: batch.releaseNo, made }));
});
