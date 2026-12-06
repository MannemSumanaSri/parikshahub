import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createPool } from '../src/shared/db.js';
import { seedDemo, requestRun, executeRun, report, release, cancelCentre } from '../src/allocation/run.js';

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

test('scenario 3: a cancelled centre moves its people and nobody else', async () => {
  await seedDemo(pool, 27_000, 5);
  const first = await requestRun(pool);
  await executeRun(pool, first);
  assert.equal(await cancelCentre(pool, 'c000'), null); // nothing released yet
  const one = (await release(pool, first))!;
  const rows = async (id: string) => new Map((await pool.query(
    'SELECT applicant_id, centre_id, shift FROM assignments WHERE run_id = $1', [id])).rows
    .map((r) => [r.applicant_id, `${r.centre_id}/${r.shift}`]));
  const was = await rows(first);
  const atCentre = [...was.values()].filter((v) => v.startsWith('c000/')).length;
  assert.ok(atCentre > 700, `the centre should be busy, has ${atCentre}`);

  const started = await cancelCentre(pool, 'c000');
  if (!started || typeof started === 'string' || !('runId' in started)) throw new Error('not started');
  assert.equal(await cancelCentre(pool, 'c001'), 'BUSY'); // the first move is not released yet
  assert.equal(await cancelCentre(pool, 'nope'), 'UNKNOWN');
  await executeRun(pool, started.runId);
  const now = await rows(started.runId);
  assert.equal(now.size, was.size);
  const moved = [...now].filter(([id, v]) => v !== was.get(id)).map(([id]) => id);
  assert.equal(moved.length, atCentre);
  for (const [id, v] of was) if (v.startsWith('c000/')) assert.ok(moved.includes(id));
  assert.ok([...now.values()].every((v) => !v.startsWith('c000/')));
  const r = await report(pool, started.runId);
  assert.deepEqual([r!.overfilled, r!.unmetAccessibility, r!.unplaced], [0, 0, 0]);

  const [a, b] = await Promise.all([release(pool, started.runId), release(pool, started.runId)]);
  assert.deepEqual(a, b);
  assert.deepEqual(a, { releaseNo: one.releaseNo + 1, total: atCentre });
  const sent = await pool.query(
    `SELECT type, count(*)::int AS events, sum(jsonb_array_length(payload->'seats'))::int AS people
     FROM outbox WHERE type = 'seats.reissued' GROUP BY type`);
  assert.deepEqual(sent.rows[0], { type: 'seats.reissued', events: Math.ceil(atCentre / 500), people: atCentre });
  const told = await pool.query(
    `SELECT count(DISTINCT m->>'applicantId')::int AS people, count(*)::int AS rows
     FROM outbox, jsonb_array_elements(payload->'moves') m WHERE type = 'seats.moved'`);
  assert.deepEqual(told.rows[0], { people: atCentre, rows: atCentre });
  assert.deepEqual(await cancelCentre(pool, 'c000'), { already: true }); // asking again changes nothing
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM runs')).rows[0].n, 2);
  // A later full run does not use the cancelled centre either.
  const full = await requestRun(pool);
  await executeRun(pool, full);
  assert.equal((await pool.query(`SELECT count(*)::int AS n FROM assignments WHERE run_id = $1 AND centre_id = 'c000'`, [full])).rows[0].n, 0);
});
