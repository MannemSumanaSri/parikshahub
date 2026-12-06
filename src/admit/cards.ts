import type pg from 'pg';
import { tx } from '../shared/db.js';
import { renderCard, type Card } from './render.js';
import { makeToken } from './token.js';
import type { Storage } from './storage.js';

export type SeatBatch = { releaseNo: number; total: number; seats: Omit<Card, 'releaseNo' | 'version'>[] };
export type Deps = {
  pool: pg.Pool; storage: Storage; secret: string; publicUrl: string;
  afterCard?: () => Promise<void>;
};
/** Version 0 keeps the original file name, so cards made before photos existed are unchanged. */
export const keyOf = (releaseNo: number, applicantId: string, version = 0) =>
  `${releaseNo}/${encodeURIComponent(applicantId)}${version ? `.v${version}` : ''}.pdf`;
export const photoKey = (applicantId: string, version: number) =>
  `photos/${encodeURIComponent(applicantId)}/${version}`;

/** Renders and uploads each card to a fixed key, then marks it READY. Safe to repeat. */
async function makeCards(d: Deps, cards: Card[]) {
  for (const card of cards) {
    const url = `${d.publicUrl}/verify/${makeToken(card.releaseNo, card.applicantId, d.secret, card.version)}`;
    const photo = card.version ? await d.storage.get(photoKey(card.applicantId, card.version)) : undefined;
    await d.storage.put(keyOf(card.releaseNo, card.applicantId, card.version), await renderCard(card, url, photo));
    await d.pool.query(
      `UPDATE cards SET status = 'READY' WHERE release_no = $1 AND applicant_id = $2 AND version = $3`,
      [card.releaseNo, card.applicantId, card.version]);
    await d.afterCard?.();
  }
}

const PENDING = `SELECT release_no AS "releaseNo", applicant_id AS "applicantId", centre_id AS "centreId",
                        shift, version FROM cards`;

/**
 * Safe to repeat. Rows are recorded first, then each card is uploaded to a fixed key
 * and only then marked READY. After a crash, redelivery does only what is left.
 * A new card takes the applicant's newest photo version.
 */
export async function processBatch(d: Deps, batch: SeatBatch) {
  const { releaseNo, total, seats } = batch;
  await tx(d.pool, async (c) => {
    await c.query('INSERT INTO releases VALUES ($1,$2) ON CONFLICT DO NOTHING', [releaseNo, total]);
    await c.query(
      `INSERT INTO cards (release_no, applicant_id, centre_id, shift, version)
       SELECT $1, t."applicantId", t."centreId", t.shift, coalesce(p.version, 0)
       FROM jsonb_to_recordset($2::jsonb) AS t("applicantId" text, "centreId" text, shift int)
       LEFT JOIN photos p ON p.applicant_id = t."applicantId" ON CONFLICT DO NOTHING`,
      [releaseNo, JSON.stringify(seats)]);
  });
  const { rows } = await d.pool.query(
    `${PENDING} WHERE release_no = $1 AND applicant_id = ANY($2) AND status = 'PENDING'`,
    [releaseNo, seats.map((s) => s.applicantId)]);
  await makeCards(d, rows as Card[]);
  return rows.length;
}

/** Makes the one card named by a photo change. The row already exists; repeats find it READY. */
export async function regenerate(d: Deps, e: { releaseNo: number; applicantId: string; version: number }) {
  const { rows } = await d.pool.query(
    `${PENDING} WHERE release_no = $1 AND applicant_id = $2 AND version = $3 AND status = 'PENDING'`,
    [e.releaseNo, e.applicantId, e.version]);
  await makeCards(d, rows as Card[]);
  return rows.length;
}

/**
 * Stores a new photo and, if the applicant already has a card, adds a new card version for the
 * same seat. The photo row, the new card row and the event to make it commit together.
 * Returns null if another change for the same applicant got in first; the caller may retry.
 */
export async function changePhoto(
  d: Pick<Deps, 'pool' | 'storage'>, applicantId: string, image: Buffer, correlationId: string,
) {
  const next = ((await d.pool.query('SELECT version FROM photos WHERE applicant_id = $1', [applicantId]))
    .rows[0]?.version ?? 0) + 1;
  await d.storage.put(photoKey(applicantId, next), image); // fixed key: a retry overwrites itself
  return tx(d.pool, async (c) => {
    await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [applicantId]);
    const current = (await c.query('SELECT version FROM photos WHERE applicant_id = $1', [applicantId]))
      .rows[0]?.version ?? 0;
    if (current + 1 !== next) return null; // another change got in first; the caller may retry
    await c.query(
      `INSERT INTO photos (applicant_id, version) VALUES ($1, $2)
       ON CONFLICT (applicant_id) DO UPDATE SET version = $2, updated_at = now()`, [applicantId, next]);
    const latest = (await c.query(
      `SELECT release_no, centre_id, shift FROM cards WHERE applicant_id = $1
       ORDER BY release_no DESC, version DESC LIMIT 1`, [applicantId])).rows[0];
    if (!latest) return { version: next, regenerating: false }; // the first card will use this photo
    await c.query(
      `INSERT INTO cards (release_no, applicant_id, version, centre_id, shift) VALUES ($1,$2,$3,$4,$5)`,
      [latest.release_no, applicantId, next, latest.centre_id, latest.shift]);
    await c.query('INSERT INTO outbox (type, correlation_id, payload) VALUES ($1,$2,$3)',
      ['card.regenerate', correlationId,
        JSON.stringify({ releaseNo: latest.release_no, applicantId, version: next })]);
    return { version: next, regenerating: true };
  });
}

/** Counts people, not card rows, so a photo change never makes a release look bigger. */
export async function progress(pool: pg.Pool, releaseNo: number) {
  const { rows } = await pool.query(
    `SELECT r.total, count(DISTINCT c.applicant_id)::int AS received,
            count(DISTINCT c.applicant_id) FILTER (WHERE c.status = 'READY')::int AS ready
     FROM releases r LEFT JOIN cards c USING (release_no) WHERE r.release_no = $1 GROUP BY r.total`,
    [releaseNo]);
  return (rows[0] ?? null) as { total: number; received: number; ready: number } | null;
}

/** A card is valid only while nothing newer exists for the same applicant. */
export async function cardState(pool: pg.Pool, releaseNo: number, applicantId: string, version = 0) {
  const { rows } = await pool.query(
    `SELECT c.centre_id AS "centreId", c.shift, c.status,
            NOT EXISTS (SELECT 1 FROM cards n WHERE n.applicant_id = c.applicant_id
                        AND (n.release_no, n.version) > (c.release_no, c.version)) AS current
     FROM cards c WHERE c.release_no = $1 AND c.applicant_id = $2 AND c.version = $3`,
    [releaseNo, applicantId, version]);
  return (rows[0] ?? null) as { centreId: string; shift: number; status: string; current: boolean } | null;
}
