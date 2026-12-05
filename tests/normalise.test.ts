import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createPool } from '../src/shared/db.js';
import { publishKey, scoreAll } from '../src/scoring/score.js';
import { requestNormalisation, runNormalisation, normalisation, explanation, isKey } from '../src/scoring/normalise.js';
import type { KeyItem } from '../src/domain/scoring.js';

const url = process.env.SCORING_TEST_URL;
if (!url) throw new Error('SCORING_TEST_URL is required (a disposable database)');
const pool = createPool(url);
const key: KeyItem[] = Array.from({ length: 150 }, () => ({ kind: 'accept', options: ['A'] }));
const revised: KeyItem[] = key.map((k, i): KeyItem =>
  i < 3 ? { kind: 'accept', options: ['B'] } : i === 3 ? { kind: 'drop' } : k);

before(async () => {
  await pool.query(`TRUNCATE chunks, uploads, sheets, conflicts, answer_keys, scores,
                    normalisation_runs, results, outbox RESTART IDENTITY`);
  // Three candidates per shift with different numbers of A answers. Candidate 0 marked B on 1 to 3.
  for (const shift of [1, 2, 3]) {
    for (const i of [0, 1, 2]) {
      const answers = (i === 0 ? 'BBBC' : 'AAAA') + 'A'.repeat(20 * (i + 1) + shift);
      await pool.query(
        `INSERT INTO sheets VALUES ($1,$2,'hash','key','hub','READ',$3)`,
        [shift, `n${shift}-${i}`, answers.padEnd(150, '-')]);
    }
    await publishKey(pool, shift, key, 't');
  }
});
after(() => pool.end());

test('normalisation waits until every sheet is scored', async () => {
  assert.match((await requestNormalisation(pool, 't') as { reason: string }).reason, /not scored/);
  for (const shift of [1, 2, 3]) await scoreAll(pool, shift, 1);
  await pool.query(`UPDATE sheets SET status = 'REVIEW' WHERE roll_no = 'n1-0'`);
  assert.match((await requestNormalisation(pool, 't') as { reason: string }).reason, /not read/);
  await pool.query(`UPDATE sheets SET status = 'READ' WHERE roll_no = 'n1-0'`);
});

test('scenario 10: revised key, new versions, and an explanation per candidate', async () => {
  const one = await requestNormalisation(pool, 't') as { version: number };
  await Promise.all([runNormalisation(pool, one.version), runNormalisation(pool, one.version)]);
  const v = await publishKey(pool, 2, revised, 't');
  await scoreAll(pool, 2, v);
  const two = await requestNormalisation(pool, 't') as { version: number };
  assert.equal(await runNormalisation(pool, two.version), 'DONE');

  assert.equal((await normalisation(pool, one.version))!.candidates, 9);
  assert.deepEqual((await normalisation(pool, two.version))!.keyVersions, { 1: 1, 2: 2, 3: 1 });

  const changed = (await explanation(pool, 2, 'n2-0', one.version, two.version))!;
  // Three wrong answers become correct (+1.25 each) and the dropped one too.
  assert.equal(changed.after.raw - changed.before.raw, 5);
  assert.equal(changed.questions.length, 4);
  assert.equal(changed.questions.reduce((n, q) => n + q.after - q.before, 0), 5);

  const other = (await explanation(pool, 1, 'n1-1', one.version, two.version))!;
  assert.equal(other.after.raw, other.before.raw);
  assert.notEqual(other.after.normalised, other.before.normalised);
  assert.deepEqual(other.questions, []);
  assert.match(other.reasons.join(), /normalisation was recalculated/);
});

test('a run requested before a newer key is blocked, not half applied', async () => {
  const run = await requestNormalisation(pool, 't') as { version: number };
  await publishKey(pool, 3, revised, 't');
  assert.equal(await runNormalisation(pool, run.version), 'BLOCKED');
  assert.equal((await normalisation(pool, run.version))!.candidates, 0);
});

test('malformed keys are rejected', () => {
  assert.equal(isKey(revised), true);
  assert.equal(isKey(key.slice(1)), false);
  assert.equal(isKey(key.map(() => ({ kind: 'accept', options: [] }))), false);
});
