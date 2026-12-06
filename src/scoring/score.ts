import type pg from 'pg';
import { tx } from '../shared/db.js';
import { score, type KeyItem, type Option } from '../domain/scoring.js';
import { readSheet, QUESTIONS } from './sheet-format.js';
import type { Storage } from '../shared/storage.js';

type Sheet = { shift: number; rollNo: string; sha256: string; answers: string };
const toAnswers = (s: string) => [...s].map((c) => (c === '-' ? null : (c as Option)));
const LOCK = 'SELECT pg_advisory_xact_lock_shared($1)'; // shared by scorers, exclusive for key publish

async function insertScore(c: pg.PoolClient, s: Sheet, version: number, items: KeyItem[]) {
  const r = score(toAnswers(s.answers), items);
  await c.query('INSERT INTO scores VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING',
    [s.shift, s.rollNo, version, r.rawQuarters, r.wrong, s.sha256]);
}

const latestKey = async (c: pg.Pool | pg.PoolClient, shift: number) =>
  (await c.query('SELECT version, items FROM answer_keys WHERE shift = $1 ORDER BY version DESC LIMIT 1',
    [shift])).rows[0] as { version: number; items: KeyItem[] } | undefined;

/** Keys are immutable: publishing always adds a new version. */
export async function publishKey(pool: pg.Pool, shift: number, items: KeyItem[], correlationId: string) {
  if (items.length !== QUESTIONS) throw new Error(`a key needs ${QUESTIONS} items`);
  return tx(pool, async (c) => {
    // Waits for in-flight scorers, so every sheet sees this key either now or via the event.
    await c.query('SELECT pg_advisory_xact_lock($1)', [shift]);
    const version = ((await latestKey(c, shift))?.version ?? 0) + 1;
    await c.query('INSERT INTO answer_keys (shift, version, items) VALUES ($1,$2,$3)',
      [shift, version, JSON.stringify(items)]);
    await c.query('INSERT INTO outbox (type, correlation_id, payload) VALUES ($1,$2,$3)',
      ['key.published', correlationId, JSON.stringify({ shift, version })]);
    return version;
  });
}

/** Saves what was read and scores it in one transaction. */
async function saveAnswers(c: pg.PoolClient, shift: number, rollNo: string, answers: string) {
  const { rows } = await c.query(
    `UPDATE sheets SET status = 'READ', answers = $3 WHERE shift = $1 AND roll_no = $2
     RETURNING shift, roll_no AS "rollNo", sha256, answers`, [shift, rollNo, answers]);
  const key = await latestKey(c, shift);
  if (key) await insertScore(c, rows[0], key.version, key.items);
}

/** Unreadable and corrupt sheets are recorded and acknowledged, so nothing queues behind them. */
export async function processSheet(pool: pg.Pool, storage: Storage, shift: number, rollNo: string) {
  const found = (await pool.query(
    'SELECT object_key, status FROM sheets WHERE shift = $1 AND roll_no = $2', [shift, rollNo])).rows[0];
  if (!found || found.status !== 'RECEIVED') return false;
  const reading = readSheet(await storage.get(found.object_key), shift, rollNo);
  await tx(pool, async (c) => {
    await c.query(LOCK, [shift]);
    const now = await c.query('SELECT status FROM sheets WHERE shift = $1 AND roll_no = $2 FOR UPDATE',
      [shift, rollNo]);
    if (now.rows[0].status !== 'RECEIVED') return;
    if (reading.status === 'READ') return saveAnswers(c, shift, rollNo, reading.answers);
    await c.query('UPDATE sheets SET status = $3 WHERE shift = $1 AND roll_no = $2',
      [shift, rollNo, reading.status]);
    await c.query('INSERT INTO outbox (type, correlation_id, payload) VALUES ($1,$2,$3)',
      ['sheet.flagged', `${shift}-${rollNo}`, JSON.stringify({ shift, rollNo, reason: reading.status })]);
  });
  return true;
}

/** A person enters the answers of a sheet the machine could not read, from the paper original. */
export async function resolveReview(pool: pg.Pool, shift: number, rollNo: string, answers: string) {
  if (!/^[ABCD-]{150}$/.test(answers)) return false;
  return tx(pool, async (c) => {
    await c.query(LOCK, [shift]);
    const s = await c.query(
      `SELECT 1 FROM sheets WHERE shift = $1 AND roll_no = $2 AND status IN ('REVIEW','CORRUPT') FOR UPDATE`,
      [shift, rollNo]);
    if (!s.rowCount) return false;
    await saveAnswers(c, shift, rollNo, answers);
    return true;
  });
}

/** Scores every read sheet that lacks a score for this version. Resumes after a crash. */
export async function scoreAll(
  pool: pg.Pool, shift: number, version: number, batch = 500, afterRow?: () => Promise<void>,
) {
  const key = (await pool.query('SELECT items FROM answer_keys WHERE shift = $1 AND version = $2',
    [shift, version])).rows[0] as { items: KeyItem[] } | undefined;
  if (!key) throw new Error(`no key ${version} for shift ${shift}`);
  let total = 0;
  for (;;) {
    const n = await tx(pool, async (c) => {
      const { rows } = await c.query(
        `SELECT s.shift, s.roll_no AS "rollNo", s.sha256, s.answers FROM sheets s
         WHERE s.shift = $1 AND s.status = 'READ' AND NOT EXISTS (SELECT 1 FROM scores x
           WHERE x.shift = s.shift AND x.roll_no = s.roll_no AND x.key_version = $2)
         ORDER BY s.roll_no LIMIT $3`, [shift, version, batch]);
      for (const s of rows as Sheet[]) { await insertScore(c, s, version, key.items); await afterRow?.(); }
      return rows.length;
    });
    if (n === 0) return total;
    total += n;
  }
}
