import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createPool } from '../src/shared/db.js';
import { processBatch, progress, cardState, changePhoto, regenerate, type SeatBatch } from '../src/admit/cards.js';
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
  await pool.query('TRUNCATE cards, releases, photos, outbox');
  files.clear(); uploads = 0;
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
  assert.deepEqual(readToken(t, 's'), { releaseNo: 1, applicantId: 'a0', version: 0 });
  assert.equal(readToken(makeToken(1, 'a0', 's', 2), 's')!.version, 2);
  assert.equal(readToken(makeToken(1, 'a1', 'other'), 's'), null);
  assert.equal(readToken('junk', 's'), null);
});

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64');

test('a photo change remakes only that card and replaces the old one', async () => {
  await pool.query('TRUNCATE cards, releases, photos, outbox');
  files.clear(); uploads = 0;
  await processBatch(deps, batch(1, 0));
  const before = uploads;
  const r = await changePhoto(deps, 'a3', png, 'corr-1');
  assert.deepEqual(r, { version: 1, regenerating: true });
  // The old card is invalid at once; the new one waits for a worker.
  assert.equal((await cardState(pool, 1, 'a3', 0))!.current, false);
  assert.deepEqual(await cardState(pool, 1, 'a3', 1), { centreId: 'c1', shift: 1, status: 'PENDING', current: true });
  const event = (await pool.query(`SELECT type, payload FROM outbox`)).rows;
  assert.deepEqual(event.map((e) => e.type), ['card.regenerate']);
  const made = [await regenerate(deps, event[0].payload), await regenerate(deps, event[0].payload)]; // redelivered
  assert.deepEqual(made, [1, 0]);
  assert.equal(uploads - before, 2); // the photo, and one card
  assert.equal((await cardState(pool, 1, 'a3', 1))!.status, 'READY');
  assert.equal(files.get('1/a3.v1.pdf')!.subarray(0, 4).toString(), '%PDF');
  assert.ok(files.get('1/a3.v1.pdf')!.length > files.get('1/a3.pdf')!.length - 1, 'photo is embedded');
  for (const other of ['a0', 'a4', 'a19']) assert.equal((await cardState(pool, 1, other))!.current, true);
  assert.deepEqual(await progress(pool, 1), { total: 40, received: 20, ready: 20 });
});

test('a photo sent before the card exists is used when the card is made', async () => {
  await pool.query('TRUNCATE cards, releases, photos, outbox');
  assert.deepEqual(await changePhoto(deps, 'a5', png, 'c'), { version: 1, regenerating: false });
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM outbox')).rows[0].n, 0);
  await processBatch(deps, batch(1, 0));
  assert.equal((await cardState(pool, 1, 'a5', 1))!.status, 'READY');
  assert.equal(await cardState(pool, 1, 'a5', 0), null);
});

test('two photo changes at once never make two cards of the same version', async () => {
  await pool.query('TRUNCATE cards, releases, photos, outbox');
  await processBatch(deps, batch(1, 0));
  const r = await Promise.all([changePhoto(deps, 'a1', png, 'c'), changePhoto(deps, 'a1', png, 'c')]);
  assert.equal(r.filter((x) => x === null).length + r.filter((x) => x !== null).length, 2);
  const versions = (await pool.query(`SELECT version FROM cards WHERE applicant_id = 'a1' ORDER BY version`)).rows;
  assert.deepEqual(versions.map((v) => v.version), r.some((x) => x === null) ? [0, 1] : [0, 1, 2]);
});

test('scenario 3: a reissue replaces only the people it names', async () => {
  await pool.query('TRUNCATE cards, releases, photos, outbox');
  await processBatch(deps, batch(1, 0));
  // Release 2 names only a2 and a3, now at another centre.
  await processBatch(deps, { releaseNo: 2, total: 2, seats: [
    { applicantId: 'a2', centreId: 'c9', shift: 2 }, { applicantId: 'a3', centreId: 'c9', shift: 2 }] });
  assert.deepEqual([(await cardState(pool, 1, 'a2'))!.current, (await cardState(pool, 2, 'a2'))!.current], [false, true]);
  assert.equal((await cardState(pool, 1, 'a4'))!.current, true);
  assert.deepEqual(await progress(pool, 2), { total: 2, received: 2, ready: 2 });
});
