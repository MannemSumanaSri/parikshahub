import { createHash } from 'node:crypto';
import type pg from 'pg';
import { tx } from '../shared/db.js';
import type { Storage } from '../shared/storage.js';

export const CHUNK_SIZE = 64 * 1024;
export const sha256 = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
export type Meta = { shift: number; rollNo: string; sha256: string; size: number };
type Deps = { pool: pg.Pool; storage: Storage };

/** Starting again returns the same upload and the chunks already held, so a hub can resume. */
export async function startUpload({ pool }: Deps, m: Meta) {
  const stored = await pool.query(
    'SELECT 1 FROM sheets WHERE shift = $1 AND roll_no = $2 AND sha256 = $3', [m.shift, m.rollNo, m.sha256]);
  if (stored.rowCount) return { status: 'STORED' as const };
  const id = sha256(JSON.stringify([m.shift, m.rollNo, m.sha256]));
  await pool.query('INSERT INTO uploads VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING',
    [id, m.shift, m.rollNo, m.sha256, m.size]);
  const { rows } = await pool.query('SELECT n FROM chunks WHERE upload_id = $1 ORDER BY n', [id]);
  return { status: 'UPLOADING' as const, uploadId: id, chunkSize: CHUNK_SIZE,
    received: rows.map((r) => r.n as number) };
}

export async function putChunk({ pool, storage }: Deps, id: string, n: number, body: Buffer) {
  const u = (await pool.query('SELECT size FROM uploads WHERE id = $1', [id])).rows[0];
  if (!u || !Number.isInteger(n) || n < 0 || n >= Math.ceil(u.size / CHUNK_SIZE)) return false;
  if (body.length !== Math.min(CHUNK_SIZE, u.size - n * CHUNK_SIZE)) return false;
  await storage.put(`chunks/${id}/${n}`, body); // stored first, recorded second
  await pool.query('INSERT INTO chunks VALUES ($1,$2) ON CONFLICT DO NOTHING', [id, n]);
  return true;
}

export type Completion = 'STORED' | 'DUPLICATE' | 'CONFLICT' | 'INCOMPLETE' | 'BAD_CHECKSUM' | 'UNKNOWN';

export async function completeUpload(
  { pool, storage }: Deps, id: string, hubId: string, correlationId: string,
): Promise<Completion> {
  const u = (await pool.query(
    'SELECT shift, roll_no, sha256, size FROM uploads WHERE id = $1', [id])).rows[0];
  if (!u) return 'UNKNOWN';
  const held = (await pool.query('SELECT n FROM chunks WHERE upload_id = $1 ORDER BY n', [id])).rows;
  if (held.length !== Math.ceil(u.size / CHUNK_SIZE)) return 'INCOMPLETE';
  const parts: Buffer[] = [];
  for (const { n } of held) parts.push(await storage.get(`chunks/${id}/${n}`));
  const image = Buffer.concat(parts);
  if (sha256(image) !== u.sha256) {
    await pool.query('DELETE FROM chunks WHERE upload_id = $1', [id]); // the hub resends
    return 'BAD_CHECKSUM';
  }
  // The content hash is part of the key, so different images never overwrite each other.
  const key = `sheets/${u.shift}/${encodeURIComponent(u.roll_no)}/${u.sha256}`;
  await storage.put(key, image);
  return tx(pool, async (c) => {
    const added = await c.query(
      `INSERT INTO sheets (shift, roll_no, sha256, object_key, hub_id) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT DO NOTHING`, [u.shift, u.roll_no, u.sha256, key, hubId]);
    if (added.rowCount) {
      await c.query('INSERT INTO outbox (type, correlation_id, payload) VALUES ($1,$2,$3)',
        ['sheet.received', correlationId, JSON.stringify({ shift: u.shift, rollNo: u.roll_no })]);
      return 'STORED';
    }
    const first = await c.query('SELECT sha256 FROM sheets WHERE shift = $1 AND roll_no = $2',
      [u.shift, u.roll_no]);
    if (first.rows[0].sha256 === u.sha256) return 'DUPLICATE';
    await c.query('INSERT INTO conflicts VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING',
      [u.shift, u.roll_no, u.sha256, hubId]);
    return 'CONFLICT';
  });
}
