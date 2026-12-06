import type pg from 'pg';
import { markPaid } from './app.js';
import { markObjectionPaid } from './objections.js';

export type Status = (orderId: string) => Promise<'SUCCESS' | 'UNKNOWN'>;

/**
 * Settles orders whose callback never arrived. Safe to run in several copies,
 * because markPaid is idempotent. A status of UNKNOWN leaves the order PENDING.
 */
export async function reconcileOnce(pool: pg.Pool, status: Status, olderThanSeconds: number) {
  const { rows } = await pool.query(
    `SELECT order_id FROM payments WHERE status = 'PENDING'
     AND created_at <= now() - make_interval(secs => $1) ORDER BY random() LIMIT 100`, [olderThanSeconds]);
  let settled = 0;
  for (const { order_id: id } of rows) {
    try {
      if ((await status(id)) !== 'SUCCESS') continue;
      await markPaid(pool, id, `reconcile-${id}`);
      settled++;
    } catch (e) {
      console.error(JSON.stringify({ orderId: id, error: String(e) })); // retried next round
    }
  }
  // Objection payments are settled the same way.
  const objections = await pool.query(
    `SELECT id FROM objections WHERE status = 'FILED'
     AND created_at <= now() - make_interval(secs => $1) ORDER BY random() LIMIT 100`, [olderThanSeconds]);
  for (const { id } of objections.rows) {
    try {
      if ((await status(id)) !== 'SUCCESS') continue;
      await markObjectionPaid(pool, id);
      settled++;
    } catch (e) {
      console.error(JSON.stringify({ orderId: id, error: String(e) }));
    }
  }
  return settled;
}
