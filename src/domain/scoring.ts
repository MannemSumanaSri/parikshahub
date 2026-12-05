export type Option = 'A' | 'B' | 'C' | 'D';
export type KeyItem = { kind: 'accept'; options: Option[] } | { kind: 'drop' };
export type Score = { rawQuarters: number; wrong: number };

/** Marks are counted in quarters so no floating point enters raw scores. */
export function score(answers: (Option | null)[], key: KeyItem[]): Score {
  if (answers.length !== key.length) throw new Error('answer and key length differ');
  let rawQuarters = 0, wrong = 0;
  key.forEach((k, i) => {
    const a = answers[i];
    if (k.kind === 'drop') rawQuarters += 4;           // everyone gets +1
    else if (a === null || a === undefined) return;    // blank
    else if (k.options.includes(a)) rawQuarters += 4;
    else { rawQuarters -= 1; wrong++; }
  });
  return { rawQuarters, wrong };
}

export type Stats = { mean: number; sd: number };

/** Population statistics over present, scored candidates. */
export function stats(rawQuarters: number[]): Stats {
  if (rawQuarters.length === 0) throw new Error('no scores');
  // Integer sums, so the result does not depend on row order.
  let sum = 0n, squares = 0n;
  for (const q of rawQuarters) { const v = BigInt(q); sum += v; squares += v * v; }
  const n = BigInt(rawQuarters.length);
  const variance = Number(n * squares - sum * sum) / Number(n * n);
  return { mean: Number(sum) / Number(n) / 4, sd: Math.sqrt(variance) / 4 };
}

/** Returns hundredths of a mark, rounded half away from zero. */
export function normalise(rawQuarters: number, shift: Stats, overall: Stats): number {
  if (shift.sd === 0) throw new Error('shift standard deviation is zero: needs a human decision');
  const v = ((rawQuarters / 4 - shift.mean) / shift.sd) * overall.sd + overall.mean;
  return Math.sign(v) * Math.round(Math.abs(v) * 100 + 1e-7) || 0;
}

export type Candidate = { id: string; normalised: number; wrong: number; dob: string };

/** Merit order. The final id comparison is our addition, to make full ties deterministic. */
export function rank<T extends Candidate>(list: T[]): T[] {
  return [...list].sort((a, b) =>
    b.normalised - a.normalised || a.wrong - b.wrong
    || (a.dob < b.dob ? -1 : a.dob > b.dob ? 1 : 0)
    || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** "Why did my marks change?" */
export function explain(answers: (Option | null)[], before: KeyItem[], after: KeyItem[]) {
  return after.flatMap((k, i) => {
    const old = score([answers[i] ?? null], [before[i]!]).rawQuarters;
    const now = score([answers[i] ?? null], [k]).rawQuarters;
    return old === now ? [] : [{ question: i + 1, yourAnswer: answers[i] ?? null, before: old / 4, after: now / 4 }];
  });
}
