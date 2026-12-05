import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createPool } from '../src/shared/db.js';
import { seedDemo, requestRun, executeRun, report, release } from '../src/allocation/run.js';

const url = process.env.ALLOCATION_TEST_URL;
if (!url) throw new Error('ALLOCATION_TEST_URL is required (a disposable database)');
const pool = createPool(url);
after(() => pool.end());

test('scenario 2 (scaled down): no overfill, needs met, repeatable, safe under duplicates', async () => {
  await seedDemo(pool, 20_000, 7);
  const first = await requestRun(pool);
  const executed = await Promise.all([executeRun(pool, first), executeRun(pool, first)]);
  assert.deepEqual(executed.sort(), [false, true]);
  const second = await requestRun(pool);
  await executeRun(pool, second);
  const [a, b] = [await report(pool, first), await report(pool, second)];
  assert.equal(a!.placed + a!.unplaced, 20_000);
  assert.equal(a!.overfilled, 0);
  assert.equal(a!.unmetAccessibility, 0);
  assert.equal(a!.resultHash, b!.resultHash);
  const done = await pool.query(`SELECT count(*)::int AS n FROM outbox WHERE type = 'allocation.completed'`);
  assert.equal(done.rows[0].n, 2);
});

test('release publishes every seat exactly once, even if requested twice', async () => {
  await seedDemo(pool, 1_200, 3);
  const id = await requestRun(pool);
  assert.equal(await release(pool, id), null); // not finished yet
  await executeRun(pool, id);
  const [a, b] = await Promise.all([release(pool, id), release(pool, id)]);
  assert.deepEqual(a, b);
  const { rows } = await pool.query(
    `SELECT count(*)::int AS seats, count(DISTINCT s->>'applicantId')::int AS people
     FROM outbox, jsonb_array_elements(payload->'seats') s WHERE type = 'seats.released'`);
  assert.deepEqual(rows[0], { seats: 1_200, people: 1_200 });
});
