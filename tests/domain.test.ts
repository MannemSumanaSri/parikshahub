import { test } from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { allocate, reallocate, type Centre, type Applicant } from '../src/domain/allocation.js';
import { score, stats, normalise, rank, explain, type KeyItem } from '../src/domain/scoring.js';

const D = ['d1', 'd2', 'd3', 'd4'];
const centres = fc.uniqueArray(fc.record({
  id: fc.string({ minLength: 1 }), district: fc.constantFrom(...D),
  seats: fc.integer({ min: 0, max: 8 }), ground: fc.integer({ min: 0, max: 8 }),
}), { selector: (c) => c.id, maxLength: 8 }).map((l): Centre[] =>
  l.map((c) => ({ id: c.id, district: c.district, seats: c.seats, groundSeats: Math.min(c.ground, c.seats) })));
const applicants = fc.uniqueArray(fc.record({
  id: fc.string({ minLength: 1 }), appliedAt: fc.integer({ min: 0, max: 5 }),
  preferences: fc.shuffledSubarray(D, { minLength: 3, maxLength: 3 }), needsGroundFloor: fc.boolean(),
}), { selector: (a) => a.id, maxLength: 120 });

test('allocation invariants hold for random inputs', () => {
  fc.assert(fc.property(centres, applicants, (cs, as: Applicant[]) => {
    const r = allocate(cs, as);
    assert.deepEqual(allocate([...cs].reverse(), [...as].reverse()), r);
    const ids = [...r.assignments.map((a) => a.applicantId), ...r.unplaced];
    assert.equal(ids.length, as.length);
    assert.equal(new Set(ids).size, as.length);
    for (const c of cs) for (const shift of [1, 2, 3]) {
      const here = r.assignments.filter((a) => a.centreId === c.id && a.shift === shift);
      assert.ok(here.length <= c.seats);
      assert.ok(here.filter((a) => a.groundFloor).length <= c.groundSeats);
    }
    const need = new Set(as.filter((a) => a.needsGroundFloor).map((a) => a.id));
    for (const a of r.assignments) if (need.has(a.applicantId)) assert.ok(a.groundFloor);
    const capacity = cs.reduce((n, c) => n + c.groundSeats * 3, 0);
    const unplacedNeed = r.unplaced.filter((id) => need.has(id)).length;
    assert.equal(unplacedNeed, Math.max(0, need.size - capacity));
  }), { numRuns: 300 });
});

test('a cancelled centre moves only its own people, within capacity, repeatably', () => {
  fc.assert(fc.property(centres, applicants, fc.nat(), (cs, as: Applicant[], pick) => {
    fc.pre(cs.length > 1);
    const before = allocate(cs, as);
    const gone = cs[pick % cs.length]!;
    const rest = cs.filter((c) => c.id !== gone.id);
    const r = reallocate(rest, as, before.assignments);
    assert.deepEqual(reallocate([...rest].reverse(), [...as].reverse(), [...before.assignments].reverse()), r);
    const was = new Map(before.assignments.map((a) => [a.applicantId, a]));
    for (const a of r.assignments) {
      assert.notEqual(a.centreId, gone.id);
      const old = was.get(a.applicantId)!;
      if (old.centreId !== gone.id) assert.deepEqual(a, old); // nobody else is disturbed
    }
    // Everyone is accounted for exactly once.
    const ids = [...r.assignments.map((a) => a.applicantId), ...r.unplaced, ...before.unplaced];
    assert.equal(new Set(ids).size, as.length);
    assert.equal(ids.length, as.length);
    for (const c of rest) for (const shift of [1, 2, 3]) {
      const here = r.assignments.filter((a) => a.centreId === c.id && a.shift === shift);
      assert.ok(here.length <= c.seats);
      assert.ok(here.filter((a) => a.groundFloor).length <= c.groundSeats);
    }
    const need = new Set(as.filter((a) => a.needsGroundFloor).map((a) => a.id));
    for (const a of r.assignments) if (need.has(a.applicantId)) assert.ok(a.groundFloor);
  }), { numRuns: 300 });
});

const K = (o: 'A' | 'B'): KeyItem => ({ kind: 'accept', options: [o] });

test('marking rules: correct, wrong, blank, multiple, dropped', () => {
  const key: KeyItem[] = [K('A'), K('A'), K('A'), { kind: 'accept', options: ['A', 'B'] }, { kind: 'drop' }];
  assert.deepEqual(score(['A', 'C', null, 'B', 'D'], key), { rawQuarters: 11, wrong: 1 });
});

test('normalisation matches the formula', () => {
  const shift = stats([4, 8, 12]); // marks 1, 2, 3
  assert.equal(normalise(12, shift, { mean: 10, sd: 2 }), 1245);
  assert.throws(() => normalise(4, stats([4, 4]), shift));
});

test('revised key explains each changed question', () => {
  assert.deepEqual(explain(['B', 'A'], [K('A'), K('A')], [K('B'), { kind: 'drop' }]),
    [{ question: 1, yourAnswer: 'B', before: -0.25, after: 1 }]);
});

test('ties: fewer wrong, then earlier birth', () => {
  const c = (id: string, wrong: number, dob: string) => ({ id, normalised: 100, wrong, dob });
  assert.deepEqual(rank([c('x', 2, '1990-01-01'), c('y', 1, '2000-01-01'), c('z', 1, '1999-01-01')]).map((v) => v.id),
    ['z', 'y', 'x']);
});
