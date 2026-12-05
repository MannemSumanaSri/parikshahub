import type pg from 'pg';
import { tx } from '../shared/db.js';

/**
 * Announces a finished normalisation as a new numbered revision. Refused unless it used
 * the latest keys and covers every sheet. Asking again returns the same revision.
 */
export async function publishResults(
  pool: pg.Pool, version: number, publishAt: Date, reason: string, correlationId: string, batchSize = 500,
) {
  return tx(pool, async (c) => {
    await c.query('SELECT pg_advisory_xact_lock(900)'); // one publication at a time
    const done = (await c.query(
      'SELECT revision FROM publications WHERE normalisation_version = $1', [version])).rows[0];
    if (done) return { revision: done.revision as number };

    const state = (await c.query(
      `SELECT status,
         key_versions = (SELECT jsonb_object_agg(shift::text, v) FROM
           (SELECT shift, max(version) AS v FROM answer_keys GROUP BY shift) k) AS latest,
         (SELECT count(*)::int FROM results WHERE normalisation_version = $1) AS covered,
         (SELECT count(*)::int FROM sheets) AS sheets
       FROM normalisation_runs WHERE version = $1`, [version])).rows[0];
    if (!state || state.status !== 'DONE') return { error: 'normalisation is not finished' };
    if (!state.latest) return { error: 'a newer answer key exists' };
    if (state.covered !== state.sheets) return { error: 'some sheets are not covered' };

    const revision: number = (await c.query(`SELECT nextval('revision_numbers')::int AS n`)).rows[0].n;
    await c.query('INSERT INTO publications VALUES ($1,$2,$3,$4)', [revision, version, publishAt, reason]);
    await c.query(
      `INSERT INTO outbox (type, correlation_id, payload)
       SELECT 'results.published', $1, jsonb_build_object('revision', $2::int, 'publishAt', $3::text,
         'reason', $4::text, 'total', $5::int, 'rows', jsonb_agg(jsonb_build_object('shift', shift,
         'rollNo', roll_no, 'raw', raw_quarters, 'normalised', normalised_hundredths) ORDER BY shift, roll_no))
       FROM (SELECT *, (row_number() OVER (ORDER BY shift, roll_no) - 1) / $6::int AS batch
             FROM results WHERE normalisation_version = $7) r GROUP BY batch`,
      [correlationId, revision, publishAt.toISOString(), reason, state.covered, batchSize, version]);
    return { revision };
  });
}
