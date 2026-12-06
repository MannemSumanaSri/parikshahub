import type pg from 'pg';

export type Channel = 'sms' | 'whatsapp';
export type Vendor = {
  /** 'rejected' means certainly not accepted. 'unknown' means it may have been. */
  send(channel: Channel, id: string, to: string, text: string): Promise<'accepted' | 'rejected' | 'unknown'>;
  delivered(channel: Channel, ids: string[]): Promise<string[]>;
};
export type Published = { revision: number; publishAt: string; rows: { shift: number; rollNo: string }[] };
type Msg = { revision: number; shift: number; rollNo: string; channel: Channel };

export const idOf = (m: Msg) => `${m.revision}:${m.shift}:${m.rollNo}:${m.channel}`;
const COLUMNS = 'revision, shift, roll_no AS "rollNo", channel';
const MATCH = 'revision = $1 AND shift = $2 AND roll_no = $3 AND channel = $4';
const key = (m: Msg) => [m.revision, m.shift, m.rollNo, m.channel];

/** A change of centre uses revision -releaseNo, so it never collides with a result revision. */
export type Moved = { releaseNo: number; moves: { applicantId: string; shift: number }[] };

/** One message per moved candidate and release, sent at once. Safe to repeat. */
export async function queueMoves(pool: pg.Pool, p: Moved) {
  await queueResults(pool, { revision: -p.releaseNo, publishAt: new Date().toISOString(),
    rows: p.moves.map((m) => ({ shift: m.shift, rollNo: m.applicantId })) });
}

const wording = (revision: number) => revision < 0
  ? `Your exam centre has changed. Download your new ParikshaHub admit card (release ${-revision}); the old one is no longer valid.`
  : `Your ParikshaHub result (revision ${revision}) is published.`;

/** Safe to repeat. Nothing is due before the announced time. */
export async function queueResults(pool: pg.Pool, p: Published) {
  await pool.query(
    `INSERT INTO messages (revision, shift, roll_no, channel, send_after)
     SELECT $1::int, shift, "rollNo", 'sms', $2::timestamptz
     FROM jsonb_to_recordset($3::jsonb) AS t(shift int, "rollNo" text) ON CONFLICT DO NOTHING`,
    [p.revision, p.publishAt, JSON.stringify(p.rows)]);
}

/** Seconds to wait for this copy's turn. All copies share one slot per second and channel. */
export async function reserveSlot(pool: pg.Pool, channel: Channel) {
  const { rows } = await pool.query(
    `INSERT INTO limiter VALUES ($1, now() + interval '1 second')
     ON CONFLICT (channel) DO UPDATE SET next_free = greatest(limiter.next_free, now()) + interval '1 second'
     RETURNING extract(epoch FROM next_free - now())::float8 - 1 AS wait`, [channel]);
  return Math.max(0, rows[0].wait as number);
}

/**
 * Marks messages SENT *before* calling the vendor, so a crash or timeout can never cause
 * a second send on the same channel. A message lost that way is found by confirm().
 */
export async function sendDue(pool: pg.Pool, vendor: Vendor, channel: Channel, limit: number) {
  const { rows } = await pool.query(
    `UPDATE messages SET status = 'SENT', sent_at = now() WHERE (revision, shift, roll_no, channel) IN (
       SELECT revision, shift, roll_no, channel FROM messages
       WHERE channel = $1 AND status = 'PENDING' AND send_after <= now()
       ORDER BY send_after, roll_no LIMIT $2 FOR UPDATE SKIP LOCKED)
     RETURNING ${COLUMNS}`, [channel, limit]);
  let rejected = 0;
  await Promise.all((rows as Msg[]).map(async (m) => {
    const outcome = await vendor.send(channel, idOf(m), m.rollNo,
      wording(m.revision)).catch(() => 'unknown' as const);
    if (outcome !== 'rejected') return;
    rejected++; // back-pressure: the vendor refused it, so it waits and is sent later
    await pool.query(
      `UPDATE messages SET status = 'PENDING', sent_at = NULL, send_after = now() + interval '2 seconds'
       WHERE ${MATCH} AND status = 'SENT'`, key(m));
  }));
  return { claimed: rows.length, rejected };
}

/**
 * Asks the vendor what arrived. An SMS unconfirmed after its window falls back to WhatsApp;
 * a WhatsApp message unconfirmed after its window is left for a person.
 */
export async function confirm(
  pool: pg.Pool, vendor: Vendor, channel: Channel, windowSeconds: number, limit = 500,
) {
  const { rows } = await pool.query(
    `SELECT ${COLUMNS}, sent_at <= now() - make_interval(secs => $2) AS expired FROM messages
     WHERE channel = $1 AND status IN ('SENT','UNREACHED')
     ORDER BY checked_at NULLS FIRST LIMIT $3`, [channel, windowSeconds, limit]);
  if (!rows.length) return;
  // If this call fails nothing changes: no answer is not the same as "not delivered".
  const arrived = new Set(await vendor.delivered(channel, (rows as Msg[]).map(idOf)));
  for (const m of rows as (Msg & { expired: boolean })[]) {
    if (arrived.has(idOf(m))) {
      await pool.query(`UPDATE messages SET status = 'DELIVERED', checked_at = now() WHERE ${MATCH}`, key(m));
    } else if (m.expired && channel === 'sms') {
      // One statement, so the failure and its replacement cannot be separated by a crash.
      await pool.query(
        `WITH failed AS (UPDATE messages SET status = 'FAILED', checked_at = now()
           WHERE ${MATCH} AND status = 'SENT' RETURNING revision, shift, roll_no)
         INSERT INTO messages (revision, shift, roll_no, channel, send_after)
         SELECT revision, shift, roll_no, 'whatsapp', now() FROM failed ON CONFLICT DO NOTHING`, key(m));
    } else {
      await pool.query(
        `UPDATE messages SET status = $5, checked_at = now() WHERE ${MATCH} AND status IN ('SENT','UNREACHED')`,
        [...key(m), m.expired ? 'UNREACHED' : 'SENT']);
    }
  }
}

export async function report(pool: pg.Pool, prefix: string) {
  const like = `${prefix.replace(/[%_\\]/g, '\\$&')}%`;
  const counts = await pool.query(
    `SELECT channel, status, count(*)::int AS n FROM messages WHERE roll_no LIKE $1
     GROUP BY channel, status ORDER BY channel, status`, [like]);
  const people = await pool.query(
    `SELECT count(*)::int AS candidates, count(*) FILTER (WHERE reached)::int AS reached FROM (
       SELECT bool_or(status = 'DELIVERED') AS reached FROM messages WHERE roll_no LIKE $1
       GROUP BY revision, shift, roll_no) p`, [like]);
  return { ...people.rows[0], counts: counts.rows } as {
    candidates: number; reached: number; counts: { channel: string; status: string; n: number }[] };
}
