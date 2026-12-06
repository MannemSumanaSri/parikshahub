/** Runs a scenario against the running platform: scenario.ts <1|2|3|4|7|9|10|11|12|13> [--seed N] [--applicants N] */
import assert from 'node:assert/strict';
import { uploadSheet } from '../src/sim/hub.js';
import { makeSheet } from '../src/scoring/sheet-format.js';
import { score, stats, normalise, type KeyItem, type Option } from '../src/domain/scoring.js';

import { issue } from '../src/shared/auth.js';

// The runner acts as staff on every call, including those made by the hub simulator.
const staffToken = issue('runner', 'staff', process.env.AUTH_SECRET ?? 'local-demo-only');
const plainFetch = globalThis.fetch;
globalThis.fetch = (input, init = {}) => {
  const headers = new Headers(init.headers);
  if (!headers.has('authorization')) headers.set('authorization', `Bearer ${staffToken}`);
  return plainFetch(input, { ...init, headers });
};

const [which, ...rest] = process.argv.slice(2);
const opt = (name: string, fallback: number) => {
  const i = rest.indexOf(`--${name}`);
  return i < 0 ? fallback : Number(rest[i + 1]);
};
const PAYMENT = process.env.PAYMENT_URL ?? 'http://localhost:3000';
const ALLOCATION = process.env.ALLOCATION_URL ?? 'http://localhost:3001';
const GATEWAY = process.env.GATEWAY_URL ?? 'http://localhost:4000';
const ADMIT = process.env.ADMIT_URL ?? 'http://localhost:3002';
const SCORING = process.env.SCORING_URL ?? 'http://localhost:3003';
const RESULTS = process.env.RESULTS_URL ?? 'http://localhost:3004';
const NOTIFY = process.env.NOTIFY_URL ?? 'http://localhost:3005';
const VENDORS = process.env.VENDORS_URL ?? 'http://localhost:4001';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function call<T>(url: string, body?: unknown, method = body === undefined ? 'GET' : 'POST'): Promise<T> {
  const r = await fetch(url, { method,
    headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  assert.ok(r.ok, `${method} ${url} returned ${r.status}`);
  return r.json() as Promise<T>;
}
async function until<T>(what: string, fn: () => Promise<T | false>, seconds: number): Promise<T> {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(1000)) {
    const v = await fn();
    if (v !== false) return v;
  }
  throw new Error(`timed out: ${what}`);
}
type Payments = { payments: { orderId: string; status: string }[]; paidEvents: number };

async function scenario1(seed: number) {
  const id = `s1-${seed}-${Date.now()}`; // fresh applicant each time
  try {
    await call(`${GATEWAY}/faults`, { timeout: true, callbacks: 2, delayMs: 3000 });
    const first = await call<{ orderId: string; status: string }>(`${PAYMENT}/applications/${id}/pay`, undefined, 'POST');
    assert.equal(first.status, 'PENDING');
    console.log('gateway timed out; order stays PENDING');
    await sleep(6000); // let both callbacks arrive
    await call(`${GATEWAY}/replay/${first.orderId}`, undefined, 'POST');
    console.log('sent a third, late callback');
    const state = await call<Payments>(`${PAYMENT}/applications/${id}/payments`);
    assert.deepEqual(state.payments, [{ orderId: first.orderId, status: 'PAID' }]);
    assert.equal(state.paidEvents, 1);
    console.log('PASS: one order, one charge, one fee.paid event');
  } finally {
    await call(`${GATEWAY}/faults`, { timeout: false, callbacks: 1, delayMs: 100 });
  }
}

async function scenario2(seed: number, count: number) {
  console.log('seeding (replaces allocation demo data)', await call(`${ALLOCATION}/demo/seed`, { applicants: count, seed }));
  const run = async () => {
    const started = Date.now();
    const { runId } = await call<{ runId: string }>(`${ALLOCATION}/runs`, undefined, 'POST');
    const r = await until('allocation run', async () => {
      const s = await call<{ status: string; placed: number; unplaced: number; overfilled: number;
        unmetAccessibility: number; resultHash: string }>(`${ALLOCATION}/runs/${runId}`);
      return s.status === 'DONE' ? s : false;
    }, 600);
    console.log({ seconds: (Date.now() - started) / 1000, ...r });
    assert.equal(r.placed + r.unplaced, count);
    assert.equal(r.overfilled, 0);
    assert.equal(r.unmetAccessibility, 0);
    return r.resultHash;
  };
  assert.equal(await run(), await run());
  console.log('PASS: no centre overfilled, accessibility met, identical results');
}

async function scenario4(seed: number, count: number) {
  await call(`${ALLOCATION}/demo/seed`, { applicants: count, seed });
  const { runId } = await call<{ runId: string }>(`${ALLOCATION}/runs`, undefined, 'POST');
  await until('allocation run', async () =>
    (await call<{ status: string }>(`${ALLOCATION}/runs/${runId}`)).status === 'DONE' || false, 600);
  await call(`${ADMIT}/demo/faults/crash-worker`, { afterCards: Math.floor(count / 2) });
  const rel = await call<{ releaseNo: number; total: number }>(`${ALLOCATION}/runs/${runId}/release`, undefined, 'POST');
  console.log(`released ${rel.total} seats; the worker will crash after ${Math.floor(count / 2)} cards`);
  const started = Date.now();
  await until('all cards', async () => {
    const r = await fetch(`${ADMIT}/releases/${rel.releaseNo}/progress`);
    if (!r.ok) return false;
    const p = await r.json() as { total: number; received: number; ready: number };
    assert.ok(p.received <= p.total && p.ready <= p.received, 'duplicate cards');
    console.log(p);
    return p.ready === p.total || false;
  }, 120 + count / 20);
  assert.deepEqual(await call(`${ADMIT}/demo/faults`), [], 'the crash never happened');
  const card = await call<{ download: string; verify: string }>(`${ADMIT}/applicants/a0/card`);
  const pdf = await fetch(`${ADMIT}${card.download}`);
  assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0, 4).toString(), '%PDF');
  assert.equal((await call<{ valid: boolean }>(`${ADMIT}${card.verify}`)).valid, true);
  console.log({ seconds: (Date.now() - started) / 1000 });
  console.log('PASS: worker crashed halfway; every card was made, none twice');
}

async function scenario7(seed: number, count: number) {
  const prefix = `s7-${seed}-${Date.now()}-`;
  let s = (seed % 2147483646) + 1;
  const rnd = (n: number) => { s = (s * 48271) % 2147483647; return s % n; };
  const batch = Array.from({ length: count }, (_, i) => {
    const rollNo = `${prefix}${i}`, shift = 1 + (i % 3);
    const answers = Array.from({ length: 150 }, () => 'ABCD-'[rnd(5)]).join('');
    return { shift, rollNo, image: makeSheet(shift, rollNo, answers) };
  });
  const items = Array.from({ length: 150 }, () => ({ kind: 'accept', options: ['A'] }));
  for (const shift of [1, 2, 3]) await call(`${SCORING}/keys/${shift}`, { items });

  for (const scan of batch) assert.equal((await uploadSheet(SCORING, 'hub-1', scan, 2)).status, 'BROKEN');
  console.log(`hub-1: ${count} uploads broke halfway`);
  for (const scan of batch) {
    const r = await uploadSheet(SCORING, 'hub-1', scan);
    assert.deepEqual([r.status, r.skipped], ['STORED', 2]);
  }
  console.log('hub-1: all resumed without resending held chunks');
  for (let round = 0; round < 2; round++) for (const scan of batch)
    assert.equal((await uploadSheet(SCORING, 'hub-2', scan)).status, 'DUPLICATE');
  console.log('hub-2: same batch sent twice, all recognised as duplicates');

  type Summary = { sheets: { status: string; n: number }[]; scores: number; conflicts: number };
  const done = await until('scoring', async () => {
    const r = await call<Summary>(`${SCORING}/summary?prefix=${prefix}`);
    return r.scores === count && r.sheets.every((x) => x.status === 'READ') ? r : false;
  }, 120);
  assert.deepEqual(done, { sheets: [{ status: 'READ', n: count }], scores: count, conflicts: 0 });
  console.log(done);
  console.log('PASS: no sheet lost, none stored or scored twice');
}

async function scenario10(seed: number, count: number) {
  let s = (seed % 2147483646) + 1;
  const rnd = (n: number) => { s = (s * 48271) % 2147483647; return s % n; };
  const reset = await fetch(`${SCORING}/demo/reset`, { method: 'POST' }); // replaces scoring demo data
  assert.equal(reset.status, 204);
  const provisional: KeyItem[] = Array.from({ length: 150 }, () => ({ kind: 'accept', options: ['ABCD'[rnd(4)] as Option] }));
  // Revised: three answers change and one question is dropped, all in the shift 2 paper.
  const revised = provisional.map((k, i): KeyItem => {
    if (i === 3) return { kind: 'drop' };
    if (i > 2 || k.kind !== 'accept') return k;
    return { kind: 'accept', options: [k.options[0] === 'A' ? 'B' : 'A'] };
  });
  for (const shift of [1, 2, 3]) await call(`${SCORING}/keys/${shift}`, { items: provisional });

  const people = Array.from({ length: count }, (_, i) => {
    const shift = 1 + (i % 3), rollNo = `s10-${i}`;
    const answers = Array.from({ length: 150 }, () => 'ABCD-'[rnd(5)]).join('');
    return { shift, rollNo, answers };
  });
  for (const p of people) await uploadSheet(SCORING, 'hub-1',
    { shift: p.shift, rollNo: p.rollNo, image: makeSheet(p.shift, p.rollNo, p.answers) });

  const run = async () => {
    const version = await until('all sheets scored', async () => {
      const r = await fetch(`${SCORING}/normalisations`, { method: 'POST' });
      return r.status === 202 ? (await r.json() as { version: number }).version : false;
    }, 180);
    const done = await until('normalisation', async () => {
      const n = await call<{ status: string; candidates: number; keyVersions: Record<string, number> }>(
        `${SCORING}/normalisations/${version}`);
      assert.notEqual(n.status, 'BLOCKED');
      return n.status === 'DONE' ? n : false;
    }, 120);
    assert.equal(done.candidates, count);
    console.log(`normalisation ${version}: ${done.candidates} candidates, keys`, done.keyVersions);
    return version;
  };
  const before = await run();
  await call(`${SCORING}/keys/2`, { items: revised });
  console.log('published the revised key for shift 2');
  const after = await run();

  // Recompute everything here from the raw answers and compare with the platform.
  const expect = (shift2: KeyItem[]) => {
    const rows = people.map((p) => ({ ...p, raw: score(
      [...p.answers].map((c) => (c === '-' ? null : c as Option)), p.shift === 2 ? shift2 : provisional).rawQuarters }));
    const overall = stats(rows.map((r) => r.raw));
    return new Map(rows.map((r) => {
      const shift = stats(rows.filter((x) => x.shift === r.shift).map((x) => x.raw));
      return [r.rollNo, { raw: r.raw / 4, normalised: normalise(r.raw, shift, overall) / 100 }];
    }));
  };
  const [was, now] = [expect(provisional), expect(revised)];
  type Side = { raw: number; normalised: number };
  let changed = 0, sample: unknown;
  for (const p of people) {
    const e = await call<{ before: Side; after: Side; questions: { before: number; after: number }[];
      reasons: string[] }>(`${SCORING}/candidates/${p.shift}/${p.rollNo}/explanation?from=${before}&to=${after}`);
    assert.deepEqual({ raw: e.before.raw, normalised: e.before.normalised }, was.get(p.rollNo));
    assert.deepEqual({ raw: e.after.raw, normalised: e.after.normalised }, now.get(p.rollNo));
    assert.equal(e.questions.reduce((n, q) => n + q.after - q.before, 0), e.after.raw - e.before.raw);
    if (e.before.normalised !== e.after.normalised) { changed++; assert.ok(e.reasons.length > 0); }
    if (e.questions.length) sample ??= { rollNo: p.rollNo, ...e };
  }
  console.log(JSON.stringify(sample, null, 1));
  console.log(`PASS: ${changed} of ${count} normalised marks changed, each matches and is explained`);
}

async function scenario12(seed: number, count: number) {
  const prefix = `s12-${seed}-${Date.now()}-`;
  let s = (seed % 2147483646) + 1;
  const rnd = (n: number) => { s = (s * 48271) % 2147483647; return s % n; };
  assert.equal((await fetch(`${SCORING}/demo/reset`, { method: 'POST' })).status, 204); // scoring demo data
  const clock = async (offsetMs: number) => assert.equal((await fetch(`${RESULTS}/demo/clock`, { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ offsetMs }) })).status, 204);
  await clock(0);
  const items = Array.from({ length: 150 }, () => ({ kind: 'accept', options: ['A'] }));
  for (const shift of [1, 2, 3]) await call(`${SCORING}/keys/${shift}`, { items });
  const people = Array.from({ length: count }, (_, i) => ({ shift: 1 + (i % 3), rollNo: `${prefix}${i}` }));
  for (const p of people) await uploadSheet(SCORING, 'hub-1', { ...p,
    image: makeSheet(p.shift, p.rollNo, Array.from({ length: 150 }, () => 'ABCD-'[rnd(5)]).join('')) });

  const version = await until('all sheets scored', async () => {
    const r = await fetch(`${SCORING}/normalisations`, { method: 'POST' });
    return r.status === 202 ? (await r.json() as { version: number }).version : false;
  }, 180);
  await until('normalisation', async () =>
    (await call<{ status: string }>(`${SCORING}/normalisations/${version}`)).status === 'DONE' || false, 120);

  const hour = 3_600_000;
  const publishAt = new Date(Date.now() + hour).toISOString();
  const { revision } = await call<{ revision: number }>(`${SCORING}/publications`,
    { normalisationVersion: version, publishAt, reason: 'first publication' });
  const codes = () => Promise.all(people.map(async (p) =>
    (await fetch(`${RESULTS}/results/${p.shift}/${p.rollNo}`)).status));
  try {
    await new Promise((r) => setTimeout(r, 3000)); // let the batches arrive
    assert.deepEqual(new Set(await codes()), new Set([404]));
    await clock(hour - 20_000);
    assert.deepEqual(new Set(await codes()), new Set([404]));
    console.log('hidden an hour and 20 seconds before the announced time');
    await clock(hour + 1000);
    await until('results live', async () => (await codes()).every((c) => c === 200) || false, 30);
    console.log(`revision ${revision}: all ${count} results visible after the announced time`);
    const other = await plainFetch(`${RESULTS}/results/${people[1]!.shift}/${people[1]!.rollNo}`, {
      headers: { authorization: `Bearer ${issue(people[0]!.rollNo, 'candidate',
        process.env.AUTH_SECRET ?? 'local-demo-only')}` } });
    assert.equal(other.status, 403);
    console.log('PASS: nothing early, everyone after; one candidate cannot read another');
  } finally {
    // Leave the results published for the load test, on the real clock afterwards.
    if (!rest.includes('--keep-clock')) await clock(0);
  }
}

async function scenario13(seed: number, count: number) {
  const prefix = `s13-${Date.now()}-`;
  try {
    await call(`${VENDORS}/faults`, { dropRate: 0.02, seed, smsPerSecond: 100, whatsappDelayMs: 4000 });
    const r = await fetch(`${NOTIFY}/demo/notify`, { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ count, prefix }) });
    assert.equal(r.status, 202);
    const started = Date.now();
    type Report = { candidates: number; reached: number; counts: unknown[] };
    const done = await until('everyone reached', async () => {
      const s = await call<Report>(`${NOTIFY}/report?prefix=${prefix}`);
      return s.reached === count ? s : false;
    }, 120 + count / 40);
    const vendor = await call<{ sms: number; smsDropped: number; whatsapp: number; sentTwice: number }>(
      `${VENDORS}/stats?prefix=${prefix}`);
    console.log({ seconds: (Date.now() - started) / 1000, ...done, vendor });
    assert.equal(vendor.sms, count);
    assert.ok(vendor.smsDropped > 0, 'the fault never dropped anything: use more candidates');
    assert.equal(vendor.whatsapp, vendor.smsDropped);
    assert.equal(vendor.sentTwice, 0);
    console.log(`PASS: ${vendor.smsDropped} silent drops found and reached by WhatsApp; no duplicates`);
  } finally {
    await call(`${VENDORS}/faults`, {});
  }
}


type Progress = { total: number; received: number; ready: number };
const progressOf = async (releaseNo: number): Promise<Progress> => {
  const r = await fetch(`${ADMIT}/releases/${releaseNo}/progress`); // 404 until the first batch arrives
  return r.ok ? await r.json() as Progress : { total: 0, received: 0, ready: 0 };
};
const cardOf = (id: string) => call<{ status: string; download: string | null; verify: string }>(`${ADMIT}/applicants/${id}/card`);
const checkQr = async (verify: string) => (await fetch(`${ADMIT}${verify}`)).json() as Promise<{ valid: boolean; centreId?: string; shift?: number }>;

async function scenario3(seed: number, count: number) {
  await call(`${VENDORS}/faults`, {});
  console.log('seeding (replaces allocation demo data)', await call(`${ALLOCATION}/demo/seed`, { applicants: count, seed }));
  const finish = async (runId: string) => until('allocation run', async () => {
    const s = await call<{ status: string; placed: number; unplaced: number; overfilled: number; unmetAccessibility: number }>(
      `${ALLOCATION}/runs/${runId}`);
    return s.status === 'DONE' ? s : false;
  }, 600);
  const first = await call<{ runId: string }>(`${ALLOCATION}/runs`, undefined, 'POST');
  const before = await finish(first.runId);
  const rel1 = await call<{ releaseNo: number; total: number }>(`${ALLOCATION}/runs/${first.runId}/release`, undefined, 'POST');
  console.log(`release ${rel1.releaseNo}: ${rel1.total} cards are being made in the background`);

  // Wait for the first batch of cards, and keep some of the old QR codes to check afterwards.
  await until('first cards', async () => (await progressOf(rel1.releaseNo)).ready >= 100 || false, 300);
  const sample = (await call<{ cards: { applicantId: string; centreId: string; shift: number; status: string }[] }>(
    `${ADMIT}/releases/${rel1.releaseNo}/cards?limit=500`)).cards.filter((c) => c.status === 'READY');
  const old = await Promise.all(sample.map(async (c) => ({ ...c, verify: (await cardOf(c.applicantId)).verify })));
  const atCancelled = old.filter((c) => c.centreId === 'c000').length;
  console.log(`kept ${old.length} old QR codes, ${atCancelled} of them for the centre that will cancel`);
  assert.ok(atCancelled > 0 && atCancelled < old.length, 'sample has no candidate to move or to keep: use more applicants');

  const notified = async () => call<{ candidates: number; reached: number }>(`${NOTIFY}/report?prefix=a`);
  const vendorBefore = await call<{ sms: number; whatsapp: number; sentTwice: number }>(`${VENDORS}/stats?prefix=a`);
  const notifiedBefore = await notified();

  const cancel = await call<{ runId: string }>(`${ALLOCATION}/centres/c000/cancel`, {});
  const after = await finish(cancel.runId);
  assert.equal(after.placed, before.placed);
  assert.deepEqual([after.overfilled, after.unmetAccessibility, after.unplaced], [0, 0, before.unplaced]);
  const rel2 = await call<{ releaseNo: number; total: number }>(`${ALLOCATION}/runs/${cancel.runId}/release`, undefined, 'POST');
  console.log(`centre c000 cancelled: ${rel2.total} candidates moved (release ${rel2.releaseNo})`);
  assert.ok(rel2.total > 0 && rel2.total < before.placed / 5, 'only the cancelled centre should move');
  const again = await fetch(`${ALLOCATION}/centres/c000/cancel`, { method: 'POST' });
  assert.equal(again.status, 200); // asking twice changes nothing

  // The reissued cards overtake the bulk run.
  await until('reissued cards', async () => (await progressOf(rel2.releaseNo)).ready === rel2.total || false, 120 + rel2.total / 10);
  const bulk = await progressOf(rel1.releaseNo);
  console.log('bulk run when the reissued cards were all ready:', bulk);
  assert.ok(bulk.ready < bulk.total, 'the reissued cards waited for the bulk run: use more applicants');

  const moved = (await call<{ cards: { applicantId: string; centreId: string; status: string }[] }>(
    `${ADMIT}/releases/${rel2.releaseNo}/cards?limit=5000`)).cards;
  assert.equal(moved.length, rel2.total);
  assert.ok(moved.every((c) => c.centreId !== 'c000' && c.status === 'READY'));
  const movedIds = new Set(moved.map((c) => c.applicantId));
  for (const c of old) {
    const qr = await checkQr(c.verify);
    if (c.centreId === 'c000') {
      assert.ok(movedIds.has(c.applicantId));
      assert.equal(qr.valid, false, `old card of ${c.applicantId} still valid`);
    } else {
      assert.ok(!movedIds.has(c.applicantId), `${c.applicantId} was moved without reason`);
      assert.deepEqual([qr.valid, qr.centreId, qr.shift], [true, c.centreId, c.shift]);
    }
  }
  for (const c of moved.slice(0, 20)) {
    const card = await cardOf(c.applicantId);
    assert.ok(card.download);
    assert.equal((await checkQr(card.verify)).valid, true);
  }
  console.log('old cards of moved candidates are invalid; everyone else kept a valid card; new cards are valid');

  await until('everyone told', async () => (await notified()).reached - notifiedBefore.reached === rel2.total || false, 120 + rel2.total / 40);
  const notifiedNow = await notified();
  const vendor = await call<{ sms: number; whatsapp: number; sentTwice: number }>(`${VENDORS}/stats?prefix=a`);
  assert.equal(notifiedNow.candidates - notifiedBefore.candidates, rel2.total);
  assert.equal(vendor.sms - vendorBefore.sms, rel2.total);
  assert.equal(vendor.whatsapp - vendorBefore.whatsapp, 0);
  assert.equal(vendor.sentTwice, vendorBefore.sentTwice);
  console.log(`PASS: ${rel2.total} moved, nobody else disturbed, old cards invalid, each told once by SMS`);
}


/** Runs `work` for every item, `width` at a time. */
async function pool<T>(items: T[], width: number, work: (item: T) => Promise<unknown>) {
  let next = 0;
  await Promise.all(Array.from({ length: width }, async () => {
    for (let i = next++; i < items.length; i = next++) await work(items[i]!);
  }));
}

async function scenario9(count: number) {
  const prefix = `s9-${Date.now() % 1_000_000}-`;
  const people = Array.from({ length: count }, (_, i) => i);
  const shiftOf = (i: number) => (i % 3) + 1;
  const questionOf = (i: number) => (Math.floor(i / 3) % 150) + 1;
  const upheld = (shift: number, question: number) => (shift + question) % 3 === 0;
  const expectedRefunds = people.filter((i) => upheld(shiftOf(i), questionOf(i))).length;
  type Summary = { total: number; paid: number; upheldPaid: number; rejected: number; refundsOwed: number;
    refunded: number; refundedPaise: number; wrongRefunds: number };
  const summary = () => call<Summary>(`${PAYMENT}/objections/summary?prefix=${prefix}`);
  const file = (i: number) => call(`${PAYMENT}/applicants/${prefix}${i}/objections`, { shift: shiftOf(i), question: questionOf(i) });
  const calm = { timeout: false, callbacks: 2, delayMs: 100, loseRefundEvery: 0 }; // every payment confirmed twice
  const before = await call<{ distinct: number; calls: number; totalPaise: number }>(`${GATEWAY}/refunds`);

  // 1. Most objections are filed and paid at once. Every payment confirmation arrives twice.
  await call(`${GATEWAY}/faults`, calm);
  const late = Math.min(1000, Math.floor(count / 10));
  const early = people.slice(0, count - late), slow = people.slice(count - late);
  await pool(early, 100, file);
  await until('payments', async () => (await summary()).paid === early.length || false, 300);
  console.log(`${early.length} objections filed and paid (each confirmed twice)`);

  // 2. The gateway now loses every 5th refund answer after moving the money, and the last
  //    objections are paid slowly: their questions are decided before their payments arrive.
  await call(`${GATEWAY}/faults`, { ...calm, delayMs: 8000, loseRefundEvery: 5 });
  await pool(slow, 100, file);
  const questions = [1, 2, 3].flatMap((shift) => Array.from({ length: 150 }, (_, q) => ({ shift, question: q + 1 })));
  await pool(questions, 20, async ({ shift, question }) => {
    const outcome = upheld(shift, question) ? 'UPHELD' : 'REJECTED';
    // Two experts submit the same decision at once; a third disagrees and is refused.
    const same = await Promise.all([1, 2].map(() => fetch(`${PAYMENT}/objections/decisions`, { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ shift, question, outcome }) })));
    assert.deepEqual(same.map((r) => r.status), [200, 200]);
    if (question % 50 === 0) {
      const other = await fetch(`${PAYMENT}/objections/decisions`, { method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ shift, question, outcome: outcome === 'UPHELD' ? 'REJECTED' : 'UPHELD' }) });
      assert.equal(other.status, 409);
    }
  });
  console.log(`${questions.length} questions decided, ${late} payments still on their way`);

  // 3. Everything settles: all paid, every upheld one refunded, nothing else.
  const end = await until('refunds', async () => {
    const s = await summary();
    return s.paid === count && s.refunded === expectedRefunds && s.refundsOwed === expectedRefunds ? s : false;
  }, 600);
  await call(`${GATEWAY}/faults`, { ...calm, delayMs: 100 });
  const bank = await call<{ distinct: number; calls: number; totalPaise: number }>(`${GATEWAY}/refunds`);
  const moved = { distinct: bank.distinct - before.distinct, calls: bank.calls - before.calls, totalPaise: bank.totalPaise - before.totalPaise };
  console.log({ ...end, gateway: moved });
  assert.equal(end.total, count);
  assert.equal(end.upheldPaid, expectedRefunds);
  assert.equal(end.wrongRefunds, 0);
  assert.equal(moved.distinct, expectedRefunds);                    // each refunded exactly once at the gateway
  assert.equal(moved.totalPaise, expectedRefunds * 10_000);         // and for exactly 100 rupees
  assert.ok(moved.calls > moved.distinct, 'some answers were lost and the refund was asked for again');
  assert.equal(end.refundedPaise, expectedRefunds * 10_000);
  console.log(`PASS: ${count} objections paid once each; ${expectedRefunds} upheld ones refunded exactly once; rejected ones not refunded`);
}

async function scenario11(seed: number, count: number) {
  let s = (seed % 2147483646) + 1;
  const rnd = (n: number) => { s = (s * 48271) % 2147483647; return s % n; };
  assert.equal((await fetch(`${SCORING}/demo/reset`, { method: 'POST' })).status, 204);
  const provisional: KeyItem[] = Array.from({ length: 150 }, () => ({ kind: 'accept', options: ['ABCD'[rnd(4)] as Option] }));
  // The revised key changes 3 answers and drops 1 question, in every shift.
  const revised = provisional.map((k, i): KeyItem => {
    if (i === 3) return { kind: 'drop' };
    if (i > 2 || k.kind !== 'accept') return k;
    return { kind: 'accept', options: [k.options[0] === 'A' ? 'B' : 'A'] };
  });
  for (const shift of [1, 2, 3]) await call(`${SCORING}/keys/${shift}`, { items: provisional });
  const prefix = 's11-';
  const people = Array.from({ length: count }, (_, i) => ({
    shift: 1 + (i % 3), rollNo: `${prefix}${i}`, answers: Array.from({ length: 150 }, () => 'ABCD-'[rnd(5)]).join('') }));
  await pool(people, 20, (p) => uploadSheet(SCORING, 'hub-1', { shift: p.shift, rollNo: p.rollNo, image: makeSheet(p.shift, p.rollNo, p.answers) }));
  console.log(`${count} sheets uploaded`);

  const normalise1 = async () => {
    const version = await until('all sheets scored', async () => {
      const r = await fetch(`${SCORING}/normalisations`, { method: 'POST' });
      return r.status === 202 ? (await r.json() as { version: number }).version : false;
    }, 300);
    const done = await until('normalisation', async () => {
      const n = await call<{ status: string; candidates: number }>(`${SCORING}/normalisations/${version}`);
      assert.notEqual(n.status, 'BLOCKED');
      return n.status === 'DONE' ? n : false;
    }, 180);
    assert.equal(done.candidates, count);
    return version;
  };
  const before = await normalise1();

  // Re-score everything, and kill the worker partway through, inside a scoring transaction.
  const crashAfter = Math.floor(count / 3 * 0.7); // about 70% of the way through the first shift
  await call(`${SCORING}/demo/faults/crash-worker`, { afterRows: crashAfter });
  for (const shift of [1, 2, 3]) await call(`${SCORING}/keys/${shift}`, { items: revised });
  const crashed = await until('the worker to crash', async () =>
    (await call<unknown[]>(`${SCORING}/demo/faults`)).length === 0 || false, 120);
  void crashed;
  console.log(`the sheet worker crashed after ${crashAfter} sheets of the re-scoring; waiting for it to restart`);
  const after = await normalise1();

  // No gaps, no duplicates: exactly one score per sheet and key version, and every number correct.
  const summary = await call<{ scores: number; sheets: { status: string; n: number }[] }>(`${SCORING}/summary?prefix=${prefix}`);
  assert.equal(summary.scores, count); // scores under the newest key: one each
  const expect = (items: KeyItem[]) => {
    const rows = people.map((p) => ({ ...p, raw: score([...p.answers].map((c) => (c === '-' ? null : c as Option)), items).rawQuarters }));
    const overall = stats(rows.map((r) => r.raw));
    return new Map(rows.map((r) => {
      const shift = stats(rows.filter((x) => x.shift === r.shift).map((x) => x.raw));
      return [r.rollNo, { raw: r.raw / 4, normalised: normalise(r.raw, shift, overall) / 100 }];
    }));
  };
  const [was, now] = [expect(provisional), expect(revised)];
  type Side = { raw: number; normalised: number };
  let changed = 0;
  await pool(people, 20, async (p) => {
    const e = await call<{ before: Side; after: Side; reasons: string[] }>(
      `${SCORING}/candidates/${p.shift}/${p.rollNo}/explanation?from=${before}&to=${after}`);
    assert.deepEqual({ raw: e.before.raw, normalised: e.before.normalised }, was.get(p.rollNo));
    assert.deepEqual({ raw: e.after.raw, normalised: e.after.normalised }, now.get(p.rollNo));
    if (e.before.normalised !== e.after.normalised) changed++;
  });
  console.log(`PASS: worker crashed mid re-scoring; all ${count} sheets re-scored once each, ${changed} marks changed, every number matches a fresh calculation`);
}

const seed = opt('seed', 42);
if (which === '1') await scenario1(seed);
else if (which === '2') await scenario2(seed, opt('applicants', 20_000));
else if (which === '3') await scenario3(seed, opt('applicants', 27_000));
else if (which === '4') await scenario4(seed, opt('applicants', 1_000));
else if (which === '7') await scenario7(seed, opt('sheets', 30));
else if (which === '9') await scenario9(opt('objections', 12_000));
else if (which === '10') await scenario10(seed, opt('sheets', 60));
else if (which === '11') await scenario11(seed, opt('sheets', 3_000));
else if (which === '12') await scenario12(seed, opt('sheets', 60));
else if (which === '13') await scenario13(seed, opt('candidates', 1_000));
else throw new Error('usage: scenario.ts <1|2|3|4|7|9|10|11|12|13> [--seed N] [--applicants N] [--sheets N] [--candidates N]');
