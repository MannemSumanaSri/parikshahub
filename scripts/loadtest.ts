/**
 * Result lookups at rising concurrency. Prepares its own data: it publishes now,
 * which REPLACES the scoring demo data.
 */
import { spawnSync } from 'node:child_process';
import { issue } from '../src/shared/auth.js';

const RESULTS = process.env.RESULTS_URL ?? 'http://localhost:3004';
const secret = process.env.AUTH_SECRET ?? 'local-demo-only';
const token = issue('loadtest', 'staff', secret);
const auth = { authorization: `Bearer ${token}` };
const SHEETS = 60, SECONDS = Number(process.env.SECONDS_PER_STEP ?? 10);
const seed = Date.now() % 1_000_000;

// Scenario 12 publishes data; --keep-clock leaves the demo clock past the publish time.
const prep = spawnSync('npx', ['tsx', 'scripts/scenario.ts', '12', '--seed', String(seed), '--keep-clock'],
  { encoding: 'utf8' });
process.stdout.write(prep.stdout);
if (prep.status !== 0) { process.stderr.write(prep.stderr); process.exit(1); }

// Find the roll numbers just published: prefix s12-<seed>-<timestamp>-<i>.
const SCORING = process.env.SCORING_URL ?? 'http://localhost:3003';
const summary = await fetch(`${SCORING}/rolls?prefix=s12-${seed}-`, { headers: auth });
const urls = (await summary.json() as { shift: number; rollNo: string }[])
  .map((p) => `${RESULTS}/results/${p.shift}/${p.rollNo}`);
if (urls.length !== SHEETS) throw new Error(`expected ${SHEETS} candidates, found ${urls.length}`);

console.log('concurrency  requests/s  p50 ms  p95 ms  p99 ms  errors');
for (const concurrency of [10, 50, 200, 500]) {
  const times: number[] = [];
  let errors = 0;
  const end = performance.now() + SECONDS * 1000;
  await Promise.all(Array.from({ length: concurrency }, async (_, worker) => {
    for (let i = worker; performance.now() < end; i += concurrency) {
      const started = performance.now();
      try {
        const r = await fetch(urls[i % urls.length]!, { headers: auth });
        await r.arrayBuffer();
        if (r.status !== 200) errors++;
      } catch { errors++; }
      times.push(performance.now() - started);
    }
  }));
  times.sort((a, b) => a - b);
  const p = (q: number) => times[Math.min(times.length - 1, Math.floor(times.length * q))]!.toFixed(0);
  console.log([concurrency, (times.length / SECONDS).toFixed(0), p(0.5), p(0.95), p(0.99), errors]
    .map((v) => String(v).padStart(9)).join('  '));
}
await fetch(`${RESULTS}/demo/clock`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' },
  body: JSON.stringify({ offsetMs: 0 }) });
console.log('20 lakh lookups in one hour is about 560 per second on average; peaks are higher.');
