import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { createPool } from '../src/shared/db.js';
import { queueResults, queueMoves, sendDue, confirm, report, reserveSlot, type Vendor, type Channel } from '../src/notify/dispatch.js';

const url = process.env.NOTIFY_TEST_URL;
if (!url) throw new Error('NOTIFY_TEST_URL is required (a disposable database)');
const pool = createPool(url);
after(() => pool.end());
before(() => pool.query('TRUNCATE limiter'));
beforeEach(() => pool.query('TRUNCATE messages'));

function fake(drop: string[] = [], behaviour: 'accepted' | 'rejected' | 'timeout' = 'accepted') {
  const sent: string[] = [];
  const state = { behaviour };
  const vendor: Vendor = {
    async send(_c, id) {
      if (state.behaviour === 'rejected') return 'rejected';
      sent.push(id);
      if (state.behaviour === 'timeout') throw new Error('timeout');
      return 'accepted';
    },
    async delivered(_c, ids) { return ids.filter((id) => sent.includes(id) && !drop.includes(id)); },
  };
  return { vendor, sent, state };
}
const publish = (n: number, at = new Date()) => queueResults(pool, { revision: 1, publishAt: at.toISOString(),
  rows: Array.from({ length: n }, (_, i) => ({ shift: 1, rollNo: `c${i}` })) });
const drain = (v: Vendor, c: Channel) => Promise.all([1, 2, 3].map(() => sendDue(pool, v, c, 100)));

test('scenario 13: a silent drop is found and reached by WhatsApp, with no duplicates', async () => {
  const f = fake(['1:1:c3:sms']);
  await publish(10);
  await publish(10); // the event delivered twice
  await drain(f.vendor, 'sms');
  await drain(f.vendor, 'sms');
  await confirm(pool, f.vendor, 'sms', 0);
  await Promise.all([confirm(pool, f.vendor, 'sms', 0), drain(f.vendor, 'whatsapp')]);
  await drain(f.vendor, 'whatsapp');
  await confirm(pool, f.vendor, 'whatsapp', 60);
  assert.equal(f.sent.length, 11);
  assert.equal(new Set(f.sent).size, 11);
  const r = await report(pool, 'c');
  assert.deepEqual([r.candidates, r.reached], [10, 10]);
});

test('nothing is sent before the announced time', async () => {
  const f = fake();
  await publish(3, new Date(Date.now() + 60_000));
  assert.equal((await sendDue(pool, f.vendor, 'sms', 100)).claimed, 0);
  assert.equal(f.sent.length, 0);
});

test('a timeout is never resent on the same channel; a refusal is retried later', async () => {
  const slow = fake([], 'timeout');
  await publish(2);
  await sendDue(pool, slow.vendor, 'sms', 100);
  assert.equal((await sendDue(pool, slow.vendor, 'sms', 100)).claimed, 0);
  assert.equal(slow.sent.length, 2);

  await pool.query('TRUNCATE messages');
  const busy = fake([], 'rejected');
  await publish(2);
  assert.deepEqual(await sendDue(pool, busy.vendor, 'sms', 100), { claimed: 2, rejected: 2 });
  busy.state.behaviour = 'accepted';
  await pool.query('UPDATE messages SET send_after = now()');
  await sendDue(pool, busy.vendor, 'sms', 100);
  assert.equal(busy.sent.length, 2);
});

test('a late receipt still counts, and all copies share the sending rate', async () => {
  const f = fake(['1:1:c0:whatsapp', '1:1:c0:sms']);
  await publish(1);
  await sendDue(pool, f.vendor, 'sms', 100);
  await confirm(pool, f.vendor, 'sms', 0);
  await sendDue(pool, f.vendor, 'whatsapp', 100);
  await confirm(pool, f.vendor, 'whatsapp', 0);
  assert.equal((await report(pool, 'c')).reached, 0);
  await confirm(pool, { ...f.vendor, delivered: async (_c, ids) => ids }, 'whatsapp', 0);
  assert.equal((await report(pool, 'c')).reached, 1);
  const waits = await Promise.all([1, 2, 3].map(() => reserveSlot(pool, 'sms')));
  assert.ok(Math.max(...waits) > 1.5);
});

test('scenario 3: a moved candidate is told once, however often the event arrives', async () => {
  const f = fake();
  const moves = Array.from({ length: 5 }, (_, i) => ({ applicantId: `m${i}`, shift: 2 }));
  await Promise.all([queueMoves(pool, { releaseNo: 4, moves }), queueMoves(pool, { releaseNo: 4, moves })]);
  await queueMoves(pool, { releaseNo: 4, moves });
  await drain(f.vendor, 'sms');
  await drain(f.vendor, 'sms');
  assert.equal(f.sent.length, 5);
  assert.deepEqual(f.sent.slice().sort(), moves.map((m) => `-4:2:${m.applicantId}:sms`).sort());
  // A result revision for the same person is a different message.
  await queueResults(pool, { revision: 1, publishAt: new Date().toISOString(), rows: [{ shift: 2, rollNo: 'm0' }] });
  await drain(f.vendor, 'sms');
  assert.equal(f.sent.length, 6);
});
