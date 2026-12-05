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

/**
 * Pure and deterministic: output depends only on the data, never on input order.
 * Pass 1 places applicants who need a ground floor, pass 2 everyone else.
 * Within a pass, earlier applicants get their best preference that has room.
 */
export function allocate(centres: Centre[], applicants: Applicant[]): Result {
  const byDistrict = new Map<string, Slot[]>();
  for (const c of [...centres].sort((a, b) => cmp(a.id, b.id))) {
    if (c.groundSeats < 0 || c.groundSeats > c.seats) throw new Error(`bad centre ${c.id}`);
    const slots = byDistrict.get(c.district) ?? [];
    for (const shift of SHIFTS)
      slots.push({ centreId: c.id, shift, ground: c.groundSeats, upper: c.seats - c.groundSeats });
    byDistrict.set(c.district, slots);
  }
  const districts = [...byDistrict.keys()].sort(cmp);
  const ordered = [...applicants].sort(
    (a, b) => Number(b.needsGroundFloor) - Number(a.needsGroundFloor)
      || a.appliedAt - b.appliedAt || cmp(a.id, b.id));

  const result: Result = { assignments: [], unplaced: [] };
  const seen = new Set<string>();
  for (const a of ordered) {
    if (seen.has(a.id)) throw new Error(`duplicate applicant ${a.id}`);
    seen.add(a.id);
    // Preferred districts first, then any district, in a fixed order.
    const search = [...a.preferences, ...districts.filter((d) => !a.preferences.includes(d))];
    let placed = false;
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
      result.assignments.push({
        applicantId: a.id, centreId: best.centreId, shift: best.shift,
        groundFloor, preferenceRank: rank < 0 ? null : rank + 1,
      });
      placed = true;
      break;
    }
    if (!placed) result.unplaced.push(a.id);
  }
  return result;
}
