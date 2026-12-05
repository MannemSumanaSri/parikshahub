import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { createPool } from '../src/shared/db.js';
import { createApp } from '../src/scoring/app.js';
import { processSheet, publishKey, scoreAll, resolveReview } from '../src/scoring/score.js';
import { makeSheet } from '../src/scoring/sheet-format.js';
import { uploadSheet } from '../src/sim/hub.js';
import type { KeyItem } from '../src/domain/scoring.js';

const url = process.env.SCORING_TEST_URL;
if (!url) throw new Error('SCORING_TEST_URL is required (a disposable database)');
const pool = createPool(url);
const files = new Map<string, Buffer>();
const storage = {
  async put(k: string, b: Buffer) { files.set(k, Buffer.from(b)); },
  async get(k: string) { return files.get(k)!; },
};
const key: KeyItem[] = Array.from({ length: 150 }, () => ({ kind: 'accept', options: ['A'] }));
let server: Server, base = '';
before(async () => {
  await pool.query('TRUNCATE chunks, uploads, sheets, conflicts, answer_keys, scores, outbox');
  server = createApp(pool, storage).listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => { server.close(); await pool.end(); });

const scan = (rollNo: string, answers = 'A'.repeat(150)) => ({ shift: 1, rollNo, image: makeSheet(1, rollNo, answers) });
const count = async (sql: string) => (await pool.query(`SELECT count(*)::int AS n FROM ${sql}`)).rows[0].n;

test('scenario 7: broken upload resumes; a batch sent twice is stored and scored once', async () => {
  await publishKey(pool, 1, key, 't');
  const batch = ['r1', 'r2', 'r3'].map((r) => scan(r));
  assert.equal((await uploadSheet(base, 'h1', batch[0]!, 2)).status, 'BROKEN');
  assert.equal(await count('sheets'), 0);
  const resumed = await uploadSheet(base, 'h1', batch[0]!);
  assert.deepEqual(resumed, { status: 'STORED', sent: 2, skipped: 2 });
  await Promise.all([...batch, ...batch].map((s) => uploadSheet(base, 'h2', s)));
  assert.equal(await count('sheets'), 3);
  assert.equal(await count(`outbox WHERE type = 'sheet.received'`), 3);
  await Promise.all(batch.flatMap((s) => [1, 2].map(() => processSheet(pool, storage, 1, s.rollNo))));
  await scoreAll(pool, 1, 1);
  assert.equal(await count('scores'), 3);
});

test('a different image for the same candidate is flagged, never overwritten', async () => {
  const r = await uploadSheet(base, 'h3', scan('r1', 'B'.repeat(150)));
  assert.equal(r.status, 'CONFLICT');
  assert.equal(await count('conflicts'), 1);
  assert.equal(await count(`sheets WHERE roll_no = 'r1' AND answers = '${'A'.repeat(150)}'`), 1);
});

test('unreadable and corrupt sheets are set aside; review scores them', async () => {
  await uploadSheet(base, 'h1', scan('bad', '?'.repeat(150)));
  await uploadSheet(base, 'h1', { shift: 1, rollNo: 'junk', image: Buffer.from('not a sheet') });
  await processSheet(pool, storage, 1, 'bad');
  await processSheet(pool, storage, 1, 'junk');
  assert.equal(await count(`sheets WHERE status IN ('REVIEW','CORRUPT')`), 2);
  assert.equal(await count(`outbox WHERE type = 'sheet.flagged'`), 2);
  assert.equal(await resolveReview(pool, 1, 'bad', 'A'.repeat(150)), true);
  assert.equal(await count(`scores WHERE roll_no = 'bad'`), 1);
});

test('a new key version scores every read sheet once, keeping older scores', async () => {
  const v = await publishKey(pool, 1, key.map((k, i): KeyItem => (i === 0 ? { kind: 'drop' } : k)), 't');
  assert.equal(await scoreAll(pool, 1, v, 2), 4);
  assert.equal(await scoreAll(pool, 1, v), 0);
  assert.equal(await count('scores'), 8);
});
