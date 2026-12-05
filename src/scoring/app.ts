import express from 'express';
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { startUpload, putChunk, completeUpload, CHUNK_SIZE } from './upload.js';
import { publishKey, resolveReview } from './score.js';
import type { Storage } from '../shared/storage.js';

const isShift = (n: number) => [1, 2, 3].includes(n);

// TODO: authenticate hubs, reviewers and exam staff.
export function createApp(pool: pg.Pool, storage: Storage) {
  const app = express();
  const deps = { pool, storage };
  app.use(express.json());

  app.post('/uploads', async (req, res) => {
    const { shift, rollNo, sha256, size } = req.body ?? {};
    if (!isShift(shift) || !/^[\w-]{1,64}$/.test(rollNo) || !/^[0-9a-f]{64}$/.test(sha256)
      || !Number.isInteger(size) || size < 1 || size > 2_000_000)
      return res.status(400).json({ error: 'bad upload description' });
    res.json(await startUpload(deps, { shift, rollNo, sha256, size }));
  });
  app.put('/uploads/:id/chunks/:n', express.raw({ type: 'application/octet-stream', limit: CHUNK_SIZE }),
    async (req, res) => {
      const ok = Buffer.isBuffer(req.body)
        && await putChunk(deps, String(req.params.id), Number(req.params.n), req.body);
      res.sendStatus(ok ? 204 : 400);
    });
  app.post('/uploads/:id/complete', async (req, res) => {
    const status = await completeUpload(deps, req.params.id, String(req.body?.hubId ?? 'unknown'),
      req.header('x-correlation-id') ?? randomUUID());
    const code = { STORED: 201, DUPLICATE: 200, CONFLICT: 409, INCOMPLETE: 409, BAD_CHECKSUM: 422, UNKNOWN: 404 };
    res.status(code[status]).json({ status });
  });

  app.post('/keys/:shift', async (req, res) => {
    const shift = Number(req.params.shift);
    if (!isShift(shift) || !Array.isArray(req.body?.items) || req.body.items.length !== 150)
      return res.status(400).json({ error: 'shift 1-3 and 150 items required' });
    res.status(201).json({ version: await publishKey(pool, shift, req.body.items, randomUUID()) });
  });

  app.post('/reviews/:shift/:rollNo', async (req, res) => {
    const ok = await resolveReview(pool, Number(req.params.shift), req.params.rollNo,
      String(req.body?.answers ?? ''));
    res.sendStatus(ok ? 204 : 409);
  });

  // Counts for one roll-number prefix, used by staff and the scenario runner.
  app.get('/summary', async (req, res) => {
    const like = `${String(req.query.prefix ?? '').replace(/[%_\\]/g, '\\$&')}%`;
    const one = async (sql: string) => (await pool.query(sql, [like])).rows;
    res.json({
      sheets: await one('SELECT status, count(*)::int AS n FROM sheets WHERE roll_no LIKE $1 GROUP BY status'),
      scores: (await one(`SELECT count(*)::int AS n FROM scores s WHERE roll_no LIKE $1 AND key_version =
        (SELECT max(version) FROM answer_keys k WHERE k.shift = s.shift)`))[0].n,
      conflicts: (await one('SELECT count(*)::int AS n FROM conflicts WHERE roll_no LIKE $1'))[0].n,
    });
  });
  return app;
}
