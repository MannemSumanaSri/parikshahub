import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { createPool } from '../src/shared/db.js';
import { relayOnce, handleOnce, type Event } from '../src/shared/messaging.js';
import { createApp, sign } from '../src/payment/app.js';
import { reconcileOnce } from '../src/payment/reconcile.js';
import { fileObjection, markObjectionPaid, decide, summary } from '../src/payment/objections.js';
import { refundOnce } from '../src/payment/refund.js';

const pool = createPool(process.env.PAYMENT_TEST_URL ?? process.env.DATABASE_URL);
let server: Server, base = '';
before(async () => {
  await pool.query('TRUNCATE payments, outbox, inbox, refunds, objections, objection_decisions');
  const timeout = { charge: async () => { throw new Error('timeout'); } };
  server = createApp(pool, timeout, 's').listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => { server.close(); await pool.end(); });


const pay = async () => (await fetch(`${base}/applications/app-1/pay`, { method: 'POST' })).json() as
  Promise<{ orderId: string; status: string }>;
const callback = (orderId: string, status = 'SUCCESS', secret = 's') => {
  const body = JSON.stringify({ orderId, status });
  return fetch(`${base}/callbacks/gateway`, { method: 'POST', body,
    headers: { 'content-type': 'application/json', 'x-signature': sign(body, secret) } });
};

test('scenario 1: timeout, retries, duplicate and late callbacks charge once', async () => {
  const orders = await Promise.all(Array.from({ length: 8 }, pay));
  assert.equal(new Set(orders.map((o) => o.orderId)).size, 1);
  const id = orders[0]!.orderId;
  assert.equal((await callback(id, 'SUCCESS', 'wrong')).status, 401);
  await Promise.all([callback(id), callback(id)]);
  await callback(id);            // the late one
  await callback(id, 'FAILED');  // out of order
  assert.equal((await pay()).status, 'PAID');
  const { rows } = await pool.query('SELECT status FROM payments');
  assert.deepEqual(rows, [{ status: 'PAID' }]);
  const events = await pool.query(`SELECT * FROM outbox WHERE type = 'fee.paid'`);
  assert.equal(events.rowCount, 1);
});

test('outbox survives a failed publish; consumer ignores repeats', async () => {
  await assert.rejects(relayOnce(pool, async () => { throw new Error('broker down'); }));
  const sent: Event[] = [];
  await relayOnce(pool, async (e) => { sent.push(e); });
  assert.equal(sent.length, 1);
  let effects = 0;
  const run = () => handleOnce(pool, 'test', sent[0]!, async () => { effects++; });
  await Promise.all([run(), run(), run()]);
  assert.equal(effects, 1);
});

test('reconciliation settles an order whose callback never arrived, once', async () => {
  await fetch(`${base}/applications/app-2/pay`, { method: 'POST' });
  assert.equal(await reconcileOnce(pool, async () => 'UNKNOWN', 0), 0);
  await Promise.all([1, 2, 3].map(() => reconcileOnce(pool, async () => 'SUCCESS', 0)));
  const r = await (await fetch(`${base}/applications/app-2/payments`)).json() as
    { payments: { status: string }[]; paidEvents: number };
  assert.deepEqual(r.payments.map((p) => p.status), ['PAID']);
  assert.equal(r.paidEvents, 1);
});

test('scenario 9: objections are paid once and upheld ones are refunded exactly once', async () => {
  await pool.query('TRUNCATE refunds, objections, objection_decisions, outbox');
  const charges: string[] = [];
  const gateway = { charge: async (id: string) => { charges.push(id); } };
  // 40 candidates object to question 7; each asks again (a retry) and their payment is confirmed twice.
  const ids = await Promise.all(Array.from({ length: 40 }, async (_, i) => {
    const a = await fileObjection(pool, gateway, `c${i}`, 1, 7);
    const b = await fileObjection(pool, gateway, `c${i}`, 1, 7);
    assert.equal(a.objectionId, b.objectionId);
    return a.objectionId;
  }));
  assert.equal(new Set(ids).size, 40);
  assert.equal(charges.length, 80); // asked twice, but with one order id each: the gateway charges once
  for (const id of ids.slice(0, 30)) await Promise.all([markObjectionPaid(pool, id), markObjectionPaid(pool, id)]);
  // Question 7 is upheld while 10 payments are still on their way; question 9 is rejected.
  assert.deepEqual(await decide(pool, 1, 7, 'UPHELD'), { outcome: 'UPHELD', newRefunds: 30 });
  assert.deepEqual(await decide(pool, 1, 7, 'UPHELD'), { outcome: 'UPHELD', newRefunds: 0 });
  assert.equal(await decide(pool, 1, 7, 'REJECTED'), 'CONFLICT');
  await fileObjection(pool, gateway, 'c0', 1, 9);
  await decide(pool, 1, 9, 'REJECTED');
  for (const id of ids.slice(30)) await markObjectionPaid(pool, id); // the late payments
  assert.equal((await markObjectionPaid(pool, ids[0]!)), 'PAID');
  assert.equal(await markObjectionPaid(pool, '00000000-0000-4000-8000-000000000000'), 'UNKNOWN');

  // The gateway moves money once per refund id, but answers get lost on every third call.
  const paid = new Map<string, number>();
  let calls = 0;
  const bank = { refund: async (id: string, _o: string, amount: number) => {
    calls++;
    if (!paid.has(id)) paid.set(id, amount);
    if (calls % 3 === 0) throw new Error('timeout after the money moved');
  } };
  let rounds = 0, left = 1;
  while (left > 0 && rounds++ < 50) {
    await Promise.all([refundOnce(pool, bank, 7), refundOnce(pool, bank, 7)]); // two workers at once
    left = (await pool.query(`SELECT count(*)::int AS n FROM refunds WHERE status = 'REQUESTED'`)).rows[0].n;
  }
  assert.equal(left, 0);
  assert.equal(paid.size, 40);
  assert.equal([...paid.values()].reduce((a, b) => a + b, 0), 40 * 10_000);
  assert.ok(calls > 40, 'lost answers were retried');
  const s = await summary(pool, 'c');
  assert.deepEqual([s.total, s.paid, s.upheldPaid, s.rejected, s.refundsOwed, s.refunded, s.wrongRefunds],
    [41, 40, 40, 1, 40, 40, 0]);
  assert.equal((await pool.query(`SELECT count(*)::int AS n FROM outbox WHERE type = 'refund.issued'`)).rows[0].n, 40);
});
