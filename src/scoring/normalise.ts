import type pg from 'pg';
import { tx } from '../shared/db.js';
import { stats, normalise, explain, type KeyItem, type Option, type Stats } from '../domain/scoring.js';

type KeyVersions = Record<string, number>;
type Row = { shift: number; rollNo: string; status: string; sha256: string; raw: number | null; wrong: number };
const CHUNK = 10_000;

export const isKey = (items: unknown): items is KeyItem[] =>
  Array.isArray(items) && items.length === 150 && items.every((k) => k?.kind === 'drop'
    || (k?.kind === 'accept' && Array.isArray(k.options) && k.options.length > 0
      && k.options.every((o: unknown) => ['A', 'B', 'C', 'D'].includes(o as string))));

const latestKeys = async (c: pg.Pool | pg.PoolClient): Promise<KeyVersions> =>
  Object.fromEntries((await c.query('SELECT shift, max(version) AS v FROM answer_keys GROUP BY shift'))
    .rows.map((r) => [String(r.shift), r.v as number]));

/** One statement, so the rows and their scores come from the same moment. */
async function load(c: pg.Pool | pg.PoolClient, keys: KeyVersions) {
  return (await c.query(
    `SELECT s.shift, s.roll_no AS "rollNo", s.status, s.sha256, x.raw_quarters AS raw, x.wrong
     FROM sheets s LEFT JOIN scores x ON x.shift = s.shift AND x.roll_no = s.roll_no
       AND x.key_version = ($1::jsonb ->> s.shift::text)::int
     ORDER BY s.shift, s.roll_no`, [JSON.stringify(keys)])).rows as Row[];
}

/** Every sheet counts towards the mean, so any unread or unscored sheet blocks the run. */
function blocker(rows: Row[]) {
  if (!rows.length) return 'there are no sheets';
  const unread = rows.filter((r) => r.status !== 'READ').length;
  if (unread) return `${unread} sheets are not read yet (waiting, review or corrupt)`;
  const unscored = rows.filter((r) => r.raw === null).length;
  return unscored ? `${unscored} sheets are not scored against the requested key` : null;
}

export async function requestNormalisation(pool: pg.Pool, correlationId: string) {
  const keys = await latestKeys(pool);
  const reason = blocker(await load(pool, keys));
  if (reason) return { reason };
  return tx(pool, async (c) => {
    const version: number = (await c.query(
      'INSERT INTO normalisation_runs (key_versions) VALUES ($1) RETURNING version',
      [JSON.stringify(keys)])).rows[0].version;
    await c.query('INSERT INTO outbox (type, correlation_id, payload) VALUES ($1,$2,$3)',
      ['normalisation.requested', correlationId, JSON.stringify({ version })]);
    return { version };
  });
}

/** All results of a version appear together or not at all. Safe to deliver twice. */
export async function runNormalisation(pool: pg.Pool, version: number) {
  return tx(pool, async (c) => {
    const run = (await c.query(
      'SELECT status, key_versions AS keys FROM normalisation_runs WHERE version = $1 FOR UPDATE',
      [version])).rows[0];
    if (!run) throw new Error(`unknown normalisation ${version}`);
    if (run.status !== 'REQUESTED') return run.status as string;
    const block = async (reason: string) => {
      await c.query(`UPDATE normalisation_runs SET status = 'BLOCKED', reason = $2 WHERE version = $1`,
        [version, reason]);
      return 'BLOCKED';
    };

    const keys = run.keys as KeyVersions;
    if (JSON.stringify(await latestKeys(c)) !== JSON.stringify(keys)) return block('a newer key exists');
    const rows = await load(c, keys);
    const reason = blocker(rows);
    if (reason) return block(reason);

    const raws = new Map<number, number[]>();
    for (const r of rows) {
      const list = raws.get(r.shift) ?? [];
      list.push(r.raw!);
      raws.set(r.shift, list);
    }
    const overall = stats(rows.map((r) => r.raw!));
    const shifts = new Map<number, Stats>([...raws].map(([s, v]) => [s, stats(v)]));
    const flat = [...shifts].find(([, s]) => s.sd === 0);
    if (flat) return block(`shift ${flat[0]} has zero standard deviation: needs a decision`);

    for (let i = 0; i < rows.length; i += CHUNK) {
      const part = rows.slice(i, i + CHUNK).map((r) => ({ shift: r.shift, roll_no: r.rollNo,
        key_version: keys[String(r.shift)], raw_quarters: r.raw, wrong: r.wrong, sheet_sha256: r.sha256,
        normalised_hundredths: normalise(r.raw!, shifts.get(r.shift)!, overall) }));
      await c.query(
        `INSERT INTO results SELECT $1::int, shift, roll_no, key_version, raw_quarters, wrong,
           normalised_hundredths, sheet_sha256
         FROM jsonb_to_recordset($2::jsonb) AS t(shift int, roll_no text, key_version int,
           raw_quarters int, wrong int, normalised_hundredths int, sheet_sha256 text)`,
        [version, JSON.stringify(part)]);
    }
    await c.query(`UPDATE normalisation_runs SET status = 'DONE', stats = $2 WHERE version = $1`,
      [version, JSON.stringify({ overall, shifts: Object.fromEntries(shifts) })]);
    await c.query('INSERT INTO outbox (type, correlation_id, payload) VALUES ($1,$2,$3)',
      ['normalisation.completed', `normalisation-${version}`, JSON.stringify({ version })]);
    return 'DONE';
  });
}

export async function normalisation(pool: pg.Pool, version: number) {
  const { rows } = await pool.query(
    `SELECT version, status, key_versions AS "keyVersions", stats, reason,
       (SELECT count(*)::int FROM results WHERE normalisation_version = $1) AS candidates
     FROM normalisation_runs WHERE version = $1`, [version]);
  return rows[0] ?? null;
}

/** Why did my marks change between two normalisation versions? */
export async function explanation(pool: pg.Pool, shift: number, rollNo: string, from: number, to: number) {
  const side = async (version: number) => (await pool.query(
    `SELECT r.key_version AS "keyVersion", r.raw_quarters AS "rawQuarters",
       r.normalised_hundredths AS hundredths, r.sheet_sha256 AS sheet, k.items,
       n.stats -> 'overall' AS overall, n.stats -> 'shifts' -> r.shift::text AS "shiftStats"
     FROM results r JOIN normalisation_runs n ON n.version = r.normalisation_version
     JOIN answer_keys k ON k.shift = r.shift AND k.version = r.key_version
     WHERE r.normalisation_version = $1 AND r.shift = $2 AND r.roll_no = $3`,
    [version, shift, rollNo])).rows[0];
  const [a, b] = [await side(from), await side(to)];
  if (!a || !b) return null;
  const sheet = (await pool.query('SELECT answers FROM sheets WHERE shift = $1 AND roll_no = $2',
    [shift, rollNo])).rows[0];
  const answers = [...(sheet.answers as string)].map((x) => (x === '-' ? null : (x as Option)));
  const view = (v: typeof a, version: number) => ({ normalisationVersion: version, keyVersion: v.keyVersion,
    raw: v.rawQuarters / 4, normalised: v.hundredths / 100, shift: v.shiftStats, overall: v.overall,
    sheetSha256: v.sheet });
  const questions = explain(answers, a.items as KeyItem[], b.items as KeyItem[]);
  const reasons: string[] = [];
  if (questions.length) reasons.push(`the revised key changed your marks on ${questions.length} question(s)`);
  else if (a.keyVersion !== b.keyVersion) reasons.push('the key was revised, but your raw marks did not change');
  if (JSON.stringify([a.shiftStats, a.overall]) !== JSON.stringify([b.shiftStats, b.overall]))
    reasons.push('normalisation was recalculated: the mean or spread of marks changed');
  return { before: view(a, from), after: view(b, to), questions, reasons };
}
