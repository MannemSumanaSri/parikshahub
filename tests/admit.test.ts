import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createPool } from '../src/shared/db.js';
import { processBatch, progress, cardState, type SeatBatch } from '../src/admit/cards.js';
import { makeToken, readToken } from '../src/admit/token.js';

const url = process.env.ADMIT_TEST_URL;
if (!url) throw new Error('ADMIT_TEST_URL is required (a disposable database)');
const pool = createPool(url);
after(() => pool.end());

const files = new Map<string, Buffer>();
let uploads = 0;
const deps = { pool, secret: 's', publicUrl: 'http://x', storage: {
  async put(k: string, b: Buffer) { uploads++; files.set(k, b); },
  async get(k: string) { return files.get(k)!; },
} };
const batch = (releaseNo: number, from: number): SeatBatch => ({ releaseNo, total: 40,
  seats: Array.from({ length: 20 }, (_, i) => ({ applicantId: `a${from + i}`, centreId: 'c1', shift: 1 })) });

test('scenario 4 (in process): a failure halfway leaves no gaps and no duplicates', async () => {
  await pool.query('TRUNCATE cards, releases');
  let n = 0;
  await assert.rejects(processBatch({ ...deps, afterCard: async () => { if (++n === 7) throw new Error('killed'); } },
    batch(1, 0)));
  assert.equal((await progress(pool, 1))!.ready, 7);
  await processBatch(deps, batch(1, 0));   // redelivery
  await processBatch(deps, batch(1, 20));
  await processBatch(deps, batch(1, 0));   // duplicate
  assert.deepEqual(await progress(pool, 1), { total: 40, received: 40, ready: 40 });
  assert.equal(files.size, 40);
  assert.equal(uploads, 40);
  assert.equal(files.get('1/a0.pdf')!.subarray(0, 4).toString(), '%PDF');
});

test('a newer release invalidates old cards, even if the old batch arrives late', async () => {
  await processBatch(deps, batch(3, 0));
  await processBatch(deps, batch(2, 0));
  assert.equal((await cardState(pool, 1, 'a0'))!.current, false);
  assert.equal((await cardState(pool, 2, 'a0'))!.current, false);
  assert.equal((await cardState(pool, 3, 'a0'))!.current, true);
});

test('QR tokens cannot be forged', () => {
  const t = makeToken(1, 'a0', 's');
  assert.deepEqual(readToken(t, 's'), { releaseNo: 1, applicantId: 'a0' });
  assert.equal(readToken(makeToken(1, 'a1', 'other'), 's'), null);
  assert.equal(readToken('junk', 's'), null);
});
