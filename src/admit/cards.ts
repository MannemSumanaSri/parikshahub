import type pg from 'pg';
import { tx } from '../shared/db.js';
import { renderCard, type Card } from './render.js';
import { makeToken } from './token.js';
import type { Storage } from './storage.js';

export type SeatBatch = { releaseNo: number; total: number; seats: Omit<Card, 'releaseNo'>[] };
export type Deps = {
  pool: pg.Pool; storage: Storage; secret: string; publicUrl: string;
  afterCard?: () => Promise<void>;
};
export const keyOf = (releaseNo: number, applicantId: string) =>
  `${releaseNo}/${encodeURIComponent(applicantId)}.pdf`;

/**
 * Safe to repeat. Rows are recorded first, then each card is uploaded to a fixed key
 * and only then marked READY. After a crash, redelivery does only what is left.
 */
export async function processBatch(d: Deps, batch: SeatBatch) {
  const { releaseNo, total, seats } = batch;
  await tx(d.pool, async (c) => {
    await c.query('INSERT INTO releases VALUES ($1,$2) ON CONFLICT DO NOTHING', [releaseNo, total]);
    await c.query(
      `INSERT INTO cards (release_no, applicant_id, centre_id, shift)
       SELECT $1, "applicantId", "centreId", shift FROM jsonb_to_recordset($2::jsonb)
       AS t("applicantId" text, "centreId" text, shift int) ON CONFLICT DO NOTHING`,
      [releaseNo, JSON.stringify(seats)]);
  });
  const { rows } = await d.pool.query(
    `SELECT release_no AS "releaseNo", applicant_id AS "applicantId", centre_id AS "centreId", shift
     FROM cards WHERE release_no = $1 AND applicant_id = ANY($2) AND status = 'PENDING'`,
    [releaseNo, seats.map((s) => s.applicantId)]);
  for (const card of rows as Card[]) {
    const url = `${d.publicUrl}/verify/${makeToken(card.releaseNo, card.applicantId, d.secret)}`;
    await d.storage.put(keyOf(card.releaseNo, card.applicantId), await renderCard(card, url));
    await d.pool.query(`UPDATE cards SET status = 'READY' WHERE release_no = $1 AND applicant_id = $2`,
      [card.releaseNo, card.applicantId]);
    await d.afterCard?.();
  }
  return rows.length;
}

export async function progress(pool: pg.Pool, releaseNo: number) {
  const { rows } = await pool.query(
    `SELECT r.total, count(c.*)::int AS received,
            count(c.*) FILTER (WHERE c.status = 'READY')::int AS ready
     FROM releases r LEFT JOIN cards c USING (release_no) WHERE r.release_no = $1 GROUP BY r.total`,
    [releaseNo]);
  return (rows[0] ?? null) as { total: number; received: number; ready: number } | null;
}

/** A card is valid only if it belongs to the newest release this service has seen. */
export async function cardState(pool: pg.Pool, releaseNo: number, applicantId: string) {
  const { rows } = await pool.query(
    `SELECT centre_id AS "centreId", shift, status,
            release_no = (SELECT max(release_no) FROM releases) AS current
     FROM cards WHERE release_no = $1 AND applicant_id = $2`, [releaseNo, applicantId]);
  return (rows[0] ?? null) as { centreId: string; shift: number; status: string; current: boolean } | null;
}
