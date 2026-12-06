import type pg from 'pg';
import { tx } from '../shared/db.js';

/** `refundId` is the objection id. The gateway must return the same answer for a repeated id. */
export type RefundGateway = { refund(refundId: string, orderId: string, amountPaise: number): Promise<void> };

/**
 * Sends owed refunds. Rows are locked while in flight, so copies never share one. If the worker
 * dies, or the answer is lost, after the gateway paid, the row is still REQUESTED and is sent
 * again with the same refund id; the gateway refunds each id once. Returns how many are done.
 */
export async function refundOnce(pool: pg.Pool, gateway: RefundGateway, limit = 50) {
  return tx(pool, async (c) => {
    const { rows } = await c.query(
      `SELECT objection_id AS id, amount_paise AS amount FROM refunds WHERE status = 'REQUESTED'
       ORDER BY created_at LIMIT $1 FOR UPDATE SKIP LOCKED`, [limit]);
    const done: string[] = [], failed: string[] = [];
    await Promise.all((rows as { id: string; amount: number }[]).map(async (r) => {
      try { await gateway.refund(r.id, r.id, r.amount); done.push(r.id); } catch { failed.push(r.id); }
    }));
    if (failed.length) await c.query('UPDATE refunds SET attempts = attempts + 1 WHERE objection_id = ANY($1)', [failed]);
    if (done.length) {
      await c.query(
        `UPDATE refunds SET status = 'REFUNDED', done_at = now(), attempts = attempts + 1
         WHERE objection_id = ANY($1)`, [done]);
      await c.query(
        `INSERT INTO outbox (type, correlation_id, payload)
         SELECT 'refund.issued', objection_id::text,
                jsonb_build_object('objectionId', objection_id, 'amountPaise', amount_paise)
         FROM refunds WHERE objection_id = ANY($1)`, [done]);
    }
    return { done: done.length, failed: failed.length };
  });
}
