import { createPool } from '../shared/db.js';
import { connectBroker } from '../shared/messaging.js';
import { s3Storage } from '../shared/storage.js';
import { processSheet, scoreAll } from './score.js';
import { runNormalisation } from './normalise.js';

const pool = createPool();
const storage = await s3Storage(process.env.S3_ENDPOINT!, 'answer-sheets');
const broker = await connectBroker(process.env.AMQP_URL!);
broker.conn.on('close', () => process.exit(1));

await broker.consume('normalise.run', async (e) => {
  const { version } = e.payload as { version: number };
  const status = await runNormalisation(pool, version);
  console.log(JSON.stringify({ correlationId: e.correlationId, normalisation: version, status }));
});
/** Scenario 11 fault: a real process crash in the middle of a scoring transaction, once. */
async function crashHook() {
  if (process.env.DEMO_FAULTS !== '1') return undefined;
  const armed = (await pool.query(`SELECT after_rows FROM faults WHERE name = 'crash'`)).rows[0];
  if (!armed) return undefined;
  let left = armed.after_rows as number;
  return async () => {
    if (--left > 0) return;
    await pool.query(`DELETE FROM faults WHERE name = 'crash'`);
    console.error('injected crash');
    process.exit(1);
  };
}

await broker.consume('keys.score', async (e) => {
  const { shift, version } = e.payload as { shift: number; version: number };
  const scored = await scoreAll(pool, shift, version, 500, await crashHook());
  console.log(JSON.stringify({ correlationId: e.correlationId, shift, version, scored }));
});
await broker.consume('sheets.read', async (e) => {
  const { shift, rollNo } = e.payload as { shift: number; rollNo: string };
  await processSheet(pool, storage, shift, rollNo);
  console.log(JSON.stringify({ correlationId: e.correlationId, shift, rollNo }));
}, 10);
