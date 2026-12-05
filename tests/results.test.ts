import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createPool } from '../src/shared/db.js';
import { applyBatch, reader, type Batch } from '../src/results/store.js';

const url = process.env.RESULTS_TEST_URL;
if (!url) throw new Error('RESULTS_TEST_URL is required (a disposable database)');
const pool = createPool(url);
before(() => pool.query('TRUNCATE entries, publications'));
after(() => pool.end());

const at = Date.parse('2027-01-01T10:00:00Z');
let clock = at - 1;
const down = { get: async () => { throw new Error('redis down'); }, set: async () => { throw new Error('redis down'); } };
const lookup = reader(pool, down, async () => clock, 0);
const batch = (revision: number, publishAt: number, rollNo: string, normalised: number, total = 2): Batch => ({
  revision, publishAt: new Date(publishAt).toISOString(), reason: `reason ${revision}`, total,
  rows: [{ shift: 1, rollNo, raw: 400, normalised }] });

test('scenario 12: nothing is visible early or half loaded, even without Redis', async () => {
  await applyBatch(pool, batch(1, at, 'a', 5000));
  clock = at;
  assert.equal(await lookup(1, 'a'), null); // incomplete
  clock = at - 1;
  await applyBatch(pool, batch(1, at, 'b', 6000));
  assert.equal(await lookup(1, 'a'), null); // one millisecond early
  clock = at;
  assert.equal((await lookup(1, 'a'))!.normalised, 50);
});

test('a correction is a new numbered revision with a reason, and keeps history', async () => {
  const later = at + 60_000;
  await Promise.all([applyBatch(pool, batch(2, later, 'b', 6100)), applyBatch(pool, batch(2, later, 'a', 5100))]);
  await applyBatch(pool, batch(2, later, 'a', 5100)); // duplicate
  assert.equal((await lookup(1, 'a'))!.revision, 1);
  clock = later;
  const r = (await lookup(1, 'a'))!;
  assert.deepEqual([r.revision, r.reason, r.normalised], [2, 'reason 2', 51]);
  assert.deepEqual(r.history.map((h) => h.normalised), [51, 50]);
});
