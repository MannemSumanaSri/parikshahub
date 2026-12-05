/** Runs a scenario against the running platform: scenario.ts <1|2|4> [--seed N] [--applicants N] */
import assert from 'node:assert/strict';

const [which, ...rest] = process.argv.slice(2);
const opt = (name: string, fallback: number) => {
  const i = rest.indexOf(`--${name}`);
  return i < 0 ? fallback : Number(rest[i + 1]);
};
const PAYMENT = process.env.PAYMENT_URL ?? 'http://localhost:3000';
const ALLOCATION = process.env.ALLOCATION_URL ?? 'http://localhost:3001';
const GATEWAY = process.env.GATEWAY_URL ?? 'http://localhost:4000';
const ADMIT = process.env.ADMIT_URL ?? 'http://localhost:3002';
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

const seed = opt('seed', 42);
if (which === '1') await scenario1(seed);
else if (which === '2') await scenario2(seed, opt('applicants', 20_000));
else if (which === '4') await scenario4(seed, opt('applicants', 1_000));
else throw new Error('usage: scenario.ts <1|2|4> [--seed N] [--applicants N]');
