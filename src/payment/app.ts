import express from 'express';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type pg from 'pg';
import { tx } from '../shared/db.js';
import { decide, fileObjection, listObjections, markObjectionPaid, summary } from './objections.js';

export const sign = (body: string, secret: string) => createHmac('sha256', secret).update(body).digest('hex');
export type Gateway = { charge(orderId: string, amountPaise: number): Promise<void> };

/** Success is sticky and idempotent. Callback and status query both end up here. */
export async function markPaid(pool: pg.Pool, orderId: string, correlationId: string) {
  return tx(pool, async (c) => {
    const found = await c.query('SELECT application_id FROM payments WHERE order_id = $1', [orderId]);
    if (!found.rows[0]) return 'UNKNOWN';
    const app: string = found.rows[0].application_id;
    // Serialise all payments of one application.
    await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [app]);
    const { rows } = await c.query('SELECT status FROM payments WHERE order_id = $1', [orderId]);
    if (rows[0].status !== 'PENDING') return rows[0].status as string;
    const paid = await c.query(
      `SELECT 1 FROM payments WHERE application_id = $1 AND status = 'PAID'`, [app]);
    const status = paid.rowCount ? 'DUPLICATE' : 'PAID';
    await c.query('UPDATE payments SET status = $2 WHERE order_id = $1', [orderId, status]);
    // A DUPLICATE means money arrived twice: a refund worker must return it.
    await c.query('INSERT INTO outbox (type, correlation_id, payload) VALUES ($1, $2, $3)', [
      status === 'PAID' ? 'fee.paid' : 'fee.duplicate', correlationId,
      JSON.stringify({ orderId, applicationId: app })]);
    return status;
  });
}

export function createApp(pool: pg.Pool, gateway: Gateway, secret: string) {
  const app = express();
  app.use(express.raw({ type: 'application/json' }));

  // TODO: authenticate the applicant and check the application belongs to them.
  app.post('/applications/:id/pay', async (req, res) => {
    const id = req.params.id;
    // Retries reuse the pending order id, so the gateway can deduplicate.
    await pool.query(
      `INSERT INTO payments (order_id, application_id, amount_paise)
       SELECT $1, $2, 50000 WHERE NOT EXISTS (SELECT 1 FROM payments WHERE application_id = $2)
       ON CONFLICT DO NOTHING`, [randomUUID(), id]);
    const { rows } = await pool.query(
      `SELECT order_id, amount_paise, status FROM payments WHERE application_id = $1
       AND status IN ('PAID','PENDING') ORDER BY status LIMIT 1`, [id]);
    const p = rows[0];
    if (p.status === 'PAID') return res.json({ orderId: p.order_id, status: 'PAID' });
    try {
      await gateway.charge(p.order_id, p.amount_paise);
    } catch {
      // A timeout means unknown, not failed: stay PENDING.
    }
    res.status(202).json({ orderId: p.order_id, status: 'PENDING' });
  });

  // For the scenario runner. TODO: restrict to the owner and staff.
  app.get('/applications/:id/payments', async (req, res) => {
    const { rows } = await pool.query(
      `SELECT order_id AS "orderId", status FROM payments WHERE application_id = $1`, [req.params.id]);
    const events = await pool.query(
      `SELECT count(*)::int AS n FROM outbox WHERE type = 'fee.paid' AND payload->>'applicationId' = $1`,
      [req.params.id]);
    res.json({ payments: rows, paidEvents: events.rows[0].n });
  });

  app.post('/callbacks/gateway', async (req, res) => {
    const raw = (req.body as Buffer).toString();
    const given = Buffer.from(req.header('x-signature') ?? '');
    const want = Buffer.from(sign(raw, secret));
    if (given.length !== want.length || !timingSafeEqual(given, want)) return res.sendStatus(401);
    const body = JSON.parse(raw) as { orderId: string; status: string };
    // A failure never overrides a success; reconciliation settles pending orders.
    if (body.status !== 'SUCCESS') return res.json({ ignored: true });
    let status = await markPaid(pool, body.orderId, req.header('x-correlation-id') ?? randomUUID());
    if (status === 'UNKNOWN') status = await markObjectionPaid(pool, body.orderId); // not a fee: an objection?
    res.status(status === 'UNKNOWN' ? 404 : 200).json({ status });
  });

  // Objections to the answer key: 100 rupees per question, refunded once if upheld.
  const json = (req: express.Request) => {
    try { return JSON.parse((req.body as Buffer).toString()) as Record<string, unknown>; } catch { return null; }
  };
  app.post('/applicants/:id/objections', async (req, res) => {
    const b = json(req);
    const [shift, question] = [Number(b?.shift), Number(b?.question)];
    if (![1, 2, 3].includes(shift) || !Number.isInteger(question) || question < 1 || question > 150)
      return res.status(400).json({ error: 'shift 1-3 and question 1-150 are required' });
    res.status(202).json(await fileObjection(pool, gateway, req.params.id, shift, question));
  });
  app.get('/applicants/:id/objections', async (req, res) =>
    res.json({ objections: await listObjections(pool, req.params.id) }));
  app.post('/objections/decisions', async (req, res) => {
    const b = json(req);
    const [shift, question] = [Number(b?.shift), Number(b?.question)];
    if (![1, 2, 3].includes(shift) || !Number.isInteger(question) || question < 1 || question > 150
      || !['UPHELD', 'REJECTED'].includes(String(b?.outcome)))
      return res.status(400).json({ error: 'shift, question and outcome UPHELD or REJECTED are required' });
    const r = await decide(pool, shift, question, b!.outcome as 'UPHELD' | 'REJECTED');
    if (r === 'CONFLICT') return res.status(409).json({ error: 'this question was decided the other way' });
    res.json(r);
  });
  app.get('/objections/summary', async (req, res) => res.json(await summary(pool, String(req.query.prefix ?? ''))));

  return app;
}
