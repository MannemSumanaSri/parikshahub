import { createHash, randomUUID } from 'node:crypto';
import type pg from 'pg';
import { tx } from '../shared/db.js';
import { allocate, type Applicant, type Centre } from '../domain/allocation.js';

const hash = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
const CHUNK = 10_000;

/** Demo data. The same seed and size always give the same rows. */
export async function seedDemo(pool: pg.Pool, count: number, seed: number) {
  let s = (seed % 2147483646) + 1;
  const rnd = (n: number) => { s = (s * 48271) % 2147483647; return s % n; };
  // 450 centres at full size; scaled down for small data sets.
  const nCentres = Math.max(30, Math.ceil(count / 2000));
  await tx(pool, async (c) => {
    await c.query('TRUNCATE assignments, runs, applicants, centres, outbox');
    for (let i = 0; i < nCentres; i++) {
      const seats = 600 + rnd(401);
      await c.query('INSERT INTO centres VALUES ($1,$2,$3,$4)',
        [`c${String(i).padStart(3, '0')}`, `d${i % 30}`, seats, Math.floor(seats * 0.2)]);
    }
    for (let from = 0; from < count; from += CHUNK) {
      const rows = Array.from({ length: Math.min(CHUNK, count - from) }, (_, j) => {
        const d = rnd(30);
        return { id: `a${from + j}`, applied_at: rnd(1_000_000), needs_ground_floor: rnd(100) < 3,
          preferences: [d, (d + 1) % 30, (d + 2) % 30].map((x) => `d${x}`) };
      });
      await c.query(
        `INSERT INTO applicants (id, applied_at, preferences, needs_ground_floor)
         SELECT id, applied_at, preferences, needs_ground_floor FROM jsonb_to_recordset($1::jsonb)
         AS t(id text, applied_at bigint, preferences text[], needs_ground_floor boolean)`,
        [JSON.stringify(rows)]);
    }
  });
  return { applicants: count, centres: nCentres };
}

/** The run row and its event commit together. */
export async function requestRun(pool: pg.Pool) {
  const runId = randomUUID();
  await tx(pool, async (c) => {
    await c.query('INSERT INTO runs (id) VALUES ($1)', [runId]);
    await c.query('INSERT INTO outbox (type, correlation_id, payload) VALUES ($1,$2,$3)',
      ['allocation.requested', runId, JSON.stringify({ runId })]);
  });
  return runId;
}

/**
 * All or nothing: a worker killed halfway leaves no rows, and the redelivered
 * message starts again. A repeated or concurrent message finds the run DONE.
 */
export async function executeRun(pool: pg.Pool, runId: string) {
  return tx(pool, async (c) => {
    const run = await c.query('SELECT status FROM runs WHERE id = $1 FOR UPDATE', [runId]);
    if (!run.rows[0]) throw new Error(`unknown run ${runId}`);
    if (run.rows[0].status === 'DONE') return false;

    const centres = (await c.query(
      'SELECT id, district, seats, ground_seats AS "groundSeats" FROM centres ORDER BY id')).rows as Centre[];
    const applicants = (await c.query(
      `SELECT id, applied_at::float8 AS "appliedAt", preferences, needs_ground_floor AS "needsGroundFloor"
       FROM applicants ORDER BY id`)).rows as Applicant[];
    const result = allocate(centres, applicants);

    for (let i = 0; i < result.assignments.length; i += CHUNK) {
      await c.query(
        `INSERT INTO assignments SELECT $1::uuid, t."applicantId", t."centreId", t.shift,
         t."groundFloor", t."preferenceRank" FROM jsonb_to_recordset($2::jsonb)
         AS t("applicantId" text, "centreId" text, shift int, "groundFloor" boolean, "preferenceRank" int)`,
        [runId, JSON.stringify(result.assignments.slice(i, i + CHUNK))]);
    }
    // Check capacity in the database too, before anything becomes visible.
    if ((await overfilled(c, runId)) > 0) throw new Error('capacity exceeded');

    await c.query(
      `UPDATE runs SET status = 'DONE', placed = $2, unplaced = $3, input_hash = $4, result_hash = $5
       WHERE id = $1`,
      [runId, result.assignments.length, result.unplaced.length,
        hash([centres, applicants]), hash(result)]);
    await c.query('INSERT INTO outbox (type, correlation_id, payload) VALUES ($1,$2,$3)',
      ['allocation.completed', runId, JSON.stringify({ runId, unplaced: result.unplaced.length })]);
    return true;
  });
}

/**
 * Announces a finished run's seats in batches. A higher release number supersedes lower ones.
 * Releasing the same run again returns the same number and publishes nothing.
 */
export async function release(pool: pg.Pool, runId: string, batchSize = 500) {
  return tx(pool, async (c) => {
    const run = (await c.query(
      'SELECT status, placed, release_no FROM runs WHERE id = $1 FOR UPDATE', [runId])).rows[0];
    if (!run || run.status !== 'DONE') return null;
    if (run.release_no !== null) return { releaseNo: run.release_no as number, total: run.placed as number };
    const releaseNo = (await c.query(`SELECT nextval('release_numbers')::int AS n`)).rows[0].n as number;
    await c.query('UPDATE runs SET release_no = $2 WHERE id = $1', [runId, releaseNo]);
    await c.query(
      `INSERT INTO outbox (type, correlation_id, payload)
       SELECT 'seats.released', $1::text, jsonb_build_object('releaseNo', $2::int, 'total', $3::int,
         'seats', jsonb_agg(jsonb_build_object('applicantId', applicant_id, 'centreId', centre_id,
                  'shift', shift) ORDER BY applicant_id))
       FROM (SELECT *, (row_number() OVER (ORDER BY applicant_id) - 1) / $4::int AS batch
             FROM assignments WHERE run_id = $1::uuid) a
       GROUP BY batch`, [runId, releaseNo, run.placed, batchSize]);
    return { releaseNo, total: run.placed as number };
  });
}

/** Number of (centre, shift) pairs over total or ground-floor capacity. */
export async function overfilled(c: pg.Pool | pg.PoolClient, runId: string): Promise<number> {
  const { rows } = await c.query(
    `SELECT count(*)::int AS n FROM (
       SELECT a.centre_id FROM assignments a JOIN centres c ON c.id = a.centre_id
       WHERE a.run_id = $1 GROUP BY a.centre_id, a.shift, c.seats, c.ground_seats
       HAVING count(*) > c.seats OR count(*) FILTER (WHERE a.ground_floor) > c.ground_seats) x`, [runId]);
  return rows[0].n;
}

export async function report(pool: pg.Pool, runId: string) {
  const { rows } = await pool.query(
    `SELECT status, placed, unplaced, input_hash AS "inputHash", result_hash AS "resultHash"
     FROM runs WHERE id = $1`, [runId]);
  if (!rows[0]) return null;
  const unmet = await pool.query(
    `SELECT count(*)::int AS n FROM applicants p LEFT JOIN assignments a
     ON a.applicant_id = p.id AND a.run_id = $1
     WHERE p.needs_ground_floor AND a.ground_floor IS NOT TRUE`, [runId]);
  return { ...rows[0], overfilled: await overfilled(pool, runId), unmetAccessibility: unmet.rows[0].n };
}
