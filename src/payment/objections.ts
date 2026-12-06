import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { tx } from '../shared/db.js';
import type { Gateway } from './app.js';

/** 100 rupees per question. */
export const OBJECTION_PAISE = 10_000;

/** Questions that two decisions or two payments could touch at once are serialised by this lock. */
const lock = (c: pg.PoolClient, shift: number, question: number) =>
  c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`objection:${shift}:${question}`]);

/**
 * Files an objection and asks the gateway to charge for it. Asking again for the same question
 * returns the same objection and the same order, so the gateway can deduplicate retries.
 */
export async function fileObjection(
  pool: pg.Pool, gateway: Gateway, applicantId: string, shift: number, question: number,
) {
  await pool.query(
    `INSERT INTO objections (id, applicant_id, shift, question, amount_paise) VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT DO NOTHING`, [randomUUID(), applicantId, shift, question, OBJECTION_PAISE]);
  const o = (await pool.query(
    `SELECT id, status, amount_paise FROM objections WHERE applicant_id = $1 AND shift = $2 AND question = $3`,
    [applicantId, shift, question])).rows[0] as { id: string; status: string; amount_paise: number };
  if (o.status === 'FILED') {
    try { await gateway.charge(o.id, o.amount_paise); } catch { /* unknown, not failed: stays FILED */ }
  }
  return { objectionId: o.id, status: o.status };
}

/**
 * Called when the gateway says an order succeeded. Idempotent. If the question has already been
 * upheld, the refund is queued in the same transaction, so a late payment is still refunded.
 */
export async function markObjectionPaid(pool: pg.Pool, orderId: string) {
  return tx(pool, async (c) => {
    const found = (await c.query('SELECT shift, question FROM objections WHERE id = $1', [orderId])).rows[0];
    if (!found) return 'UNKNOWN';
    await lock(c, found.shift, found.question);
    const r = await c.query(`UPDATE objections SET status = 'PAID' WHERE id = $1 AND status = 'FILED'`, [orderId]);
    if (r.rowCount) await c.query(
      `INSERT INTO refunds (objection_id, amount_paise)
       SELECT o.id, o.amount_paise FROM objections o JOIN objection_decisions d USING (shift, question)
       WHERE o.id = $1 AND d.outcome = 'UPHELD' ON CONFLICT DO NOTHING`, [orderId]);
    return 'PAID';
  });
}

/**
 * The experts decide one question. Upheld: every paid objection to it is owed a refund.
 * Deciding again the same way changes nothing; deciding the other way is refused.
 */
export async function decide(pool: pg.Pool, shift: number, question: number, outcome: 'UPHELD' | 'REJECTED') {
  return tx(pool, async (c) => {
    await lock(c, shift, question);
    const was = (await c.query('SELECT outcome FROM objection_decisions WHERE shift = $1 AND question = $2',
      [shift, question])).rows[0];
    if (was) return was.outcome === outcome ? { outcome, newRefunds: 0 } : 'CONFLICT' as const;
    await c.query('INSERT INTO objection_decisions (shift, question, outcome) VALUES ($1,$2,$3)',
      [shift, question, outcome]);
    if (outcome === 'REJECTED') return { outcome, newRefunds: 0 };
    const r = await c.query(
      `INSERT INTO refunds (objection_id, amount_paise)
       SELECT id, amount_paise FROM objections WHERE shift = $1 AND question = $2 AND status = 'PAID'
       ON CONFLICT DO NOTHING`, [shift, question]);
    return { outcome, newRefunds: r.rowCount ?? 0 };
  });
}

export async function listObjections(pool: pg.Pool, applicantId: string) {
  const { rows } = await pool.query(
    `SELECT o.id AS "objectionId", o.shift, o.question, o.status, d.outcome AS decision,
            r.status AS refund
     FROM objections o LEFT JOIN objection_decisions d USING (shift, question)
     LEFT JOIN refunds r ON r.objection_id = o.id
     WHERE o.applicant_id = $1 ORDER BY o.shift, o.question`, [applicantId]);
  return rows;
}

/** Counts for the applicants whose id starts with `prefix`. `wrongRefunds` must always be 0. */
export async function summary(pool: pg.Pool, prefix: string) {
  const like = `${prefix.replace(/[%_\\]/g, '\\$&')}%`;
  const { rows } = await pool.query(
    `SELECT count(*)::int AS total,
            count(*) FILTER (WHERE o.status = 'PAID')::int AS paid,
            count(*) FILTER (WHERE o.status = 'PAID' AND d.outcome = 'UPHELD')::int AS "upheldPaid",
            count(*) FILTER (WHERE d.outcome = 'REJECTED')::int AS rejected,
            count(r.objection_id)::int AS "refundsOwed",
            count(*) FILTER (WHERE r.status = 'REFUNDED')::int AS refunded,
            coalesce(sum(r.amount_paise) FILTER (WHERE r.status = 'REFUNDED'), 0)::int AS "refundedPaise",
            count(*) FILTER (WHERE r.objection_id IS NOT NULL
              AND (o.status <> 'PAID' OR d.outcome IS DISTINCT FROM 'UPHELD'))::int AS "wrongRefunds"
     FROM objections o LEFT JOIN objection_decisions d USING (shift, question)
     LEFT JOIN refunds r ON r.objection_id = o.id WHERE o.applicant_id LIKE $1`, [like]);
  return rows[0];
}
