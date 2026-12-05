import { createHash } from 'node:crypto';
import { allocate, type Centre, type Applicant } from '../src/domain/allocation.js';

let seed = Number(process.env.SEED ?? 42);
const rnd = (n: number) => { seed = (seed * 48271) % 2147483647; return seed % n; };
const centres: Centre[] = Array.from({ length: 450 }, (_, i) => {
  const seats = 500 + rnd(501);
  return { id: `c${String(i).padStart(3, '0')}`, district: `d${i % 30}`, seats, groundSeats: Math.floor(seats * 0.2) };
});
const applicants: Applicant[] = Array.from({ length: 900_000 }, (_, i) => {
  const first = rnd(30);
  return { id: `a${i}`, appliedAt: rnd(1_000_000), needsGroundFloor: rnd(100) < 3,
    preferences: [first, (first + 1) % 30, (first + 2) % 30].map((d) => `d${d}`) };
});
const run = () => {
  const t = Date.now();
  const r = allocate(centres, applicants);
  const hash = createHash('sha256').update(JSON.stringify(r)).digest('hex').slice(0, 16);
  console.log({ ms: Date.now() - t, placed: r.assignments.length, unplaced: r.unplaced.length, hash });
  return hash;
};
if (run() !== run()) throw new Error('not deterministic');
