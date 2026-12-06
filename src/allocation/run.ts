import { createHash, randomUUID } from 'node:crypto';
import type pg from 'pg';
import { tx } from '../shared/db.js';
import { allocate, reallocate, type Applicant, type Assignment, type Centre } from '../domain/allocation.js';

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
    const run = await c.query('SELECT status, base_run_id FROM runs WHERE id = $1 FOR UPDATE', [runId]);
    if (!run.rows[0]) throw new Error(`unknown run ${runId}`);
    if (run.rows[0].status === 'DONE') return false;

    const centres = (await c.query(
      `SELECT id, district, seats, ground_seats AS "groundSeats" FROM centres
       WHERE NOT cancelled ORDER BY id`)).rows as Centre[];
    const applicants = (await c.query(
      `SELECT id, applied_at::float8 AS "appliedAt", preferences, needs_ground_floor AS "needsGroundFloor"
       FROM applicants ORDER BY id`)).rows as Applicant[];
    const baseRunId = run.rows[0].base_run_id as string | null;
    const previous = baseRunId ? (await c.query(
      `SELECT applicant_id AS "applicantId", centre_id AS "centreId", shift, ground_floor AS "groundFloor",
              preference_rank AS "preferenceRank" FROM assignments WHERE run_id = $1`, [baseRunId])).rows as Assignment[] : [];
    // Without a base this is a full run. With one, only people whose centre was cancelled move.
    const result = baseRunId ? reallocate(centres, applicants, previous) : allocate(centres, applicants);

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
 * Seats to announce for a run: all of them, or for a re-placement run only the people who moved.
 * `baseParam` is the SQL placeholder holding the base run's id.
 */
const toPublish = (baseParam: string | null) => baseParam
  ? `SELECT a.applicant_id, a.centre_id, a.shift, b.centre_id AS from_centre FROM assignments a
     LEFT JOIN assignments b ON b.run_id = ${baseParam}::uuid AND b.applicant_id = a.applicant_id
     WHERE a.run_id = $1::uuid AND (b.applicant_id IS NULL OR b.centre_id <> a.centre_id OR b.shift <> a.shift)`
  : `SELECT applicant_id, centre_id, shift, NULL::text AS from_centre FROM assignments WHERE run_id = $1::uuid`;

/**
 * Announces a finished run's seats in batches. A higher release number supersedes lower ones.
 * Releasing the same run again returns the same number and publishes nothing.
 * A re-placement run announces only the people who moved, as `seats.reissued` (urgent cards)
 * and `seats.moved` (one notification each); everyone else keeps the card they have.
 */
export async function release(pool: pg.Pool, runId: string, batchSize = 500) {
  return tx(pool, async (c) => {
    const run = (await c.query(
      'SELECT status, placed, release_no, base_run_id FROM runs WHERE id = $1 FOR UPDATE', [runId])).rows[0];
    if (!run || run.status !== 'DONE') return null;
    const base = run.base_run_id as string | null;
    const total = base
      ? (await c.query(`SELECT count(*)::int AS n FROM (${toPublish('$2')}) x`, [runId, base])).rows[0].n as number
      : run.placed as number;
    if (run.release_no !== null) return { releaseNo: run.release_no as number, total };
    const releaseNo = (await c.query(`SELECT nextval('release_numbers')::int AS n`)).rows[0].n as number;
    await c.query('UPDATE runs SET release_no = $2 WHERE id = $1', [runId, releaseNo]);
    const batched = `SELECT *, (row_number() OVER (ORDER BY applicant_id) - 1) / $4::int AS batch
                     FROM (${toPublish(base ? '$5' : null)}) p`;
    const params = base ? [runId, releaseNo, total, batchSize, base] : [runId, releaseNo, total, batchSize];
    await c.query(
      `INSERT INTO outbox (type, correlation_id, payload)
       SELECT '${base ? 'seats.reissued' : 'seats.released'}', $1::text,
         jsonb_build_object('releaseNo', $2::int, 'total', $3::int,
         'seats', jsonb_agg(jsonb_build_object('applicantId', applicant_id, 'centreId', centre_id,
                  'shift', shift) ORDER BY applicant_id))
       FROM (${batched}) a GROUP BY batch`, params);
    if (base) await c.query(
      `INSERT INTO outbox (type, correlation_id, payload)
       SELECT 'seats.moved', $1::text, jsonb_build_object('releaseNo', $2::int, 'total', $3::int,
         'moves', jsonb_agg(jsonb_build_object('applicantId', applicant_id, 'fromCentreId', from_centre,
                  'centreId', centre_id, 'shift', shift) ORDER BY applicant_id))
       FROM (${batched}) a GROUP BY batch`, params);
    return { releaseNo, total };
  });
}

/**
 * A centre cancels. In one transaction: the centre is marked cancelled and a re-placement run
 * is requested, based on the newest released run. Asking again for the same centre does nothing.
 * Refuses (returns 'BUSY') while an earlier re-placement run is not yet released, so that two
 * cancellations never race, and null if there is nothing released to start from.
 */
export async function cancelCentre(pool: pg.Pool, centreId: string): Promise<
  { runId: string } | { already: true } | 'UNKNOWN' | 'BUSY' | null> {
  return tx(pool, async (c) => {
    await c.query(`SELECT pg_advisory_xact_lock(hashtext('cancel-centre'))`);
    const centre = (await c.query('SELECT cancelled FROM centres WHERE id = $1 FOR UPDATE', [centreId])).rows[0];
    if (!centre) return 'UNKNOWN';
    if (centre.cancelled) return { already: true };
    const open = await c.query('SELECT 1 FROM runs WHERE base_run_id IS NOT NULL AND release_no IS NULL');
    if (open.rowCount) return 'BUSY';
    const base = (await c.query(
      `SELECT id FROM runs WHERE status = 'DONE' AND release_no IS NOT NULL
       ORDER BY release_no DESC LIMIT 1`)).rows[0];
    if (!base) return null;
    await c.query('UPDATE centres SET cancelled = true WHERE id = $1', [centreId]);
    const runId = randomUUID();
    await c.query('INSERT INTO runs (id, base_run_id) VALUES ($1, $2)', [runId, base.id]);
    await c.query('INSERT INTO outbox (type, correlation_id, payload) VALUES ($1,$2,$3)',
      ['allocation.requested', runId, JSON.stringify({ runId })]);
    return { runId };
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
