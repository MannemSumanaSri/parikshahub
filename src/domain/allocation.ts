export type Centre = { id: string; district: string; seats: number; groundSeats: number };
export type Applicant = {
  id: string; appliedAt: number; preferences: string[]; needsGroundFloor: boolean;
};
export type Assignment = {
  applicantId: string; centreId: string; shift: number; groundFloor: boolean; preferenceRank: number | null;
};
export type Result = { assignments: Assignment[]; unplaced: string[] };

export const SHIFTS = [1, 2, 3] as const;
type Slot = { centreId: string; shift: number; ground: number; upper: number };

// Plain code-unit comparison: localeCompare can differ between machines.
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

type Slots = { byDistrict: Map<string, Slot[]>; districts: string[] };

function buildSlots(centres: Centre[]): Slots {
  const byDistrict = new Map<string, Slot[]>();
  for (const c of [...centres].sort((a, b) => cmp(a.id, b.id))) {
    if (c.groundSeats < 0 || c.groundSeats > c.seats) throw new Error(`bad centre ${c.id}`);
    const slots = byDistrict.get(c.district) ?? [];
    for (const shift of SHIFTS)
      slots.push({ centreId: c.id, shift, ground: c.groundSeats, upper: c.seats - c.groundSeats });
    byDistrict.set(c.district, slots);
  }
  return { byDistrict, districts: [...byDistrict.keys()].sort(cmp) };
}

const inOrder = (applicants: Applicant[]) => [...applicants].sort(
  (a, b) => Number(b.needsGroundFloor) - Number(a.needsGroundFloor)
    || a.appliedAt - b.appliedAt || cmp(a.id, b.id));

/** Gives one applicant their best preference that has room, or null. */
function place(a: Applicant, { byDistrict, districts }: Slots): Assignment | null {
  // Preferred districts first, then any district, in a fixed order.
  const search = [...a.preferences, ...districts.filter((d) => !a.preferences.includes(d))];
  for (const district of search) {
    let best: Slot | undefined;
    let bestFree = 0;
    for (const s of byDistrict.get(district) ?? []) {
      const free = a.needsGroundFloor ? s.ground : s.ground + s.upper;
      if (free > bestFree) { best = s; bestFree = free; } // ties keep centre/shift order
    }
    if (!best) continue;
    // Others use upper floors first.
    const groundFloor = a.needsGroundFloor || best.upper === 0;
    if (groundFloor) best.ground--; else best.upper--;
    const rank = a.preferences.indexOf(district);
    return { applicantId: a.id, centreId: best.centreId, shift: best.shift,
      groundFloor, preferenceRank: rank < 0 ? null : rank + 1 };
  }
  return null;
}

/**
 * Pure and deterministic: output depends only on the data, never on input order.
 * Pass 1 places applicants who need a ground floor, pass 2 everyone else.
 * Within a pass, earlier applicants get their best preference that has room.
 */
export function allocate(centres: Centre[], applicants: Applicant[]): Result {
  const slots = buildSlots(centres);
  const result: Result = { assignments: [], unplaced: [] };
  const seen = new Set<string>();
  for (const a of inOrder(applicants)) {
    if (seen.has(a.id)) throw new Error(`duplicate applicant ${a.id}`);
    seen.add(a.id);
    const placed = place(a, slots);
    if (placed) result.assignments.push(placed); else result.unplaced.push(a.id);
  }
  return result;
}

/**
 * A centre cancels. `centres` no longer lists it. Everyone whose seat is still in a listed
 * centre keeps that seat exactly; only people whose centre is gone are placed again, with the
 * same rules, into whatever room is left.
 */
export function reallocate(centres: Centre[], applicants: Applicant[], previous: Assignment[]): Result {
  const slots = buildSlots(centres);
  const slotOf = new Map<string, Slot>();
  for (const list of slots.byDistrict.values()) for (const s of list) slotOf.set(`${s.centreId}/${s.shift}`, s);
  const result: Result = { assignments: [], unplaced: [] };
  const displaced: string[] = [];
  for (const a of previous) {
    const slot = slotOf.get(`${a.centreId}/${a.shift}`);
    if (!slot) { displaced.push(a.applicantId); continue; }
    if (a.groundFloor) slot.ground--; else slot.upper--;
    result.assignments.push(a);
  }
  const byId = new Map(applicants.map((a) => [a.id, a]));
  const people = displaced.map((id) => {
    const a = byId.get(id);
    if (!a) throw new Error(`unknown applicant ${id}`);
    return a;
  });
  for (const a of inOrder(people)) {
    const placed = place(a, slots);
    if (placed) result.assignments.push(placed); else result.unplaced.push(a.id);
  }
  result.assignments.sort((x, y) => cmp(x.applicantId, y.applicantId));
  return result;
}
