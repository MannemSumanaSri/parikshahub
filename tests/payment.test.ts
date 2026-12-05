import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { createPool } from '../src/shared/db.js';
import { relayOnce, handleOnce, type Event } from '../src/shared/messaging.js';
import { createApp, sign } from '../src/payment/app.js';
import { reconcileOnce } from '../src/payment/reconcile.js';

const pool = createPool(process.env.PAYMENT_TEST_URL ?? process.env.DATABASE_URL);
let server: Server, base = '';
before(async () => {
  await pool.query('TRUNCATE payments, outbox, inbox');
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
