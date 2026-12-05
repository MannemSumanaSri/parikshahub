import type pg from 'pg';
import { tx } from '../shared/db.js';

export type Batch = {
  revision: number; publishAt: string; reason: string; total: number;
  rows: { shift: number; rollNo: string; raw: number; normalised: number }[];
};
export type Cache = { get(k: string): Promise<string | null>; set(k: string, v: string): Promise<unknown> };

/** Safe for repeats, any order and several workers. A revision counts only once complete. */
export async function applyBatch(pool: pg.Pool, b: Batch) {
  await tx(pool, async (c) => {
    // Serialise one revision, so the last batch to commit sees all the others.
    await c.query('SELECT pg_advisory_xact_lock($1)', [b.revision]);
    await c.query('INSERT INTO publications VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING',
      [b.revision, b.publishAt, b.reason, b.total]);
    await c.query(
      `INSERT INTO entries SELECT $1::int, shift, "rollNo", raw, normalised FROM jsonb_to_recordset($2::jsonb)
       AS t(shift int, "rollNo" text, raw int, normalised int) ON CONFLICT DO NOTHING`,
      [b.revision, JSON.stringify(b.rows)]);
    await c.query(
      `UPDATE publications SET complete = (SELECT count(*) FROM entries WHERE revision = $1) = total
       WHERE revision = $1`, [b.revision]);
  });
}

type Release = { revision: number; publishAt: number };

/**
 * Read side. It needs only its own database and cache, never the scoring service.
 * `now` is injected so the publication minute can be tested without waiting.
 */
export function reader(pool: pg.Pool, cache: Cache, now: () => Promise<number>, refreshMs = 1000) {
  let releases: Release[] = [];
  let loadedAt = -Infinity;
  let loading: Promise<void> | null = null;

  async function refresh() {
    if (Date.now() - loadedAt < refreshMs) return;
    loading ??= (async () => {
      try {
        releases = (await pool.query(
          'SELECT revision, publish_at FROM publications WHERE complete ORDER BY revision DESC'))
          .rows.map((r) => ({ revision: r.revision, publishAt: (r.publish_at as Date).getTime() }));
        loadedAt = Date.now();
      } finally { loading = null; }
    })();
    // If the database is unreachable, keep serving the last known list.
    await loading.catch((e) => { if (loadedAt === -Infinity) throw e; });
  }

  return async function lookup(shift: number, rollNo: string) {
    await refresh();
    const t = await now();
    // The list may be cached; the time check runs on every request.
    const visible = releases.filter((r) => r.publishAt <= t);
    if (!visible.length) return null;
    const key = `result:${visible[0]!.revision}:${shift}:${rollNo}`;
    const hit = await cache.get(key).catch(() => null);
    if (hit) return JSON.parse(hit) as Result;
    const { rows } = await pool.query(
      `SELECT e.revision, e.raw_quarters AS raw, e.normalised_hundredths AS normalised, p.reason
       FROM entries e JOIN publications p USING (revision)
       WHERE e.shift = $1 AND e.roll_no = $2 AND e.revision = ANY($3::int[]) ORDER BY e.revision DESC`,
      [shift, rollNo, visible.map((r) => r.revision)]);
    if (!rows.length || rows[0].revision !== visible[0]!.revision) return null;
    const history = rows.map((r) => ({ revision: r.revision as number, reason: r.reason as string,
      raw: r.raw / 4, normalised: r.normalised / 100 }));
    const result: Result = { shift, rollNo, ...history[0]!, history };
    await cache.set(key, JSON.stringify(result)).catch(() => {});
    return result;
  };
}

export type Result = {
  shift: number; rollNo: string; revision: number; reason: string; raw: number; normalised: number;
  history: { revision: number; reason: string; raw: number; normalised: number }[];
};
