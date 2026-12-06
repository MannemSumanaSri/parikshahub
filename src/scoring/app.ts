import express from 'express';
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { startUpload, putChunk, completeUpload, CHUNK_SIZE } from './upload.js';
import { publishKey, resolveReview } from './score.js';
import { requestNormalisation, normalisation, explanation, isKey } from './normalise.js';
import { publishResults } from './publish.js';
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
    if (!isShift(shift) || !isKey(req.body?.items))
      return res.status(400).json({ error: 'shift 1-3 and 150 valid key items required' });
    res.status(201).json({ version: await publishKey(pool, shift, req.body.items, randomUUID()) });
  });

  app.post('/reviews/:shift/:rollNo', async (req, res) => {
    const ok = await resolveReview(pool, Number(req.params.shift), req.params.rollNo,
      String(req.body?.answers ?? ''));
    res.sendStatus(ok ? 204 : 409);
  });

  app.post('/normalisations', async (_req, res) => {
    const r = await requestNormalisation(pool, randomUUID());
    res.status('version' in r ? 202 : 409).json(r);
  });
  app.post('/publications', async (req, res) => {
    const { normalisationVersion, publishAt, reason } = req.body ?? {};
    const at = new Date(publishAt);
    if (!Number.isInteger(normalisationVersion) || Number.isNaN(at.getTime())
      || typeof reason !== 'string' || !reason.trim())
      return res.status(400).json({ error: 'normalisationVersion, publishAt and reason are required' });
    const r = await publishResults(pool, normalisationVersion, at, reason, req.header('x-correlation-id') ?? randomUUID());
    res.status('revision' in r ? 202 : 409).json(r);
  });
  app.get('/normalisations/:version', async (req, res) => {
    const r = await normalisation(pool, Number(req.params.version) || 0);
    if (!r) return res.sendStatus(404);
    res.json(r);
  });
  app.get('/candidates/:shift/:rollNo/explanation', async (req, res) => {
    const [shift, from, to] = [req.params.shift, req.query.from, req.query.to].map((v) => Number(v) || 0);
    const r = await explanation(pool, shift!, req.params.rollNo, from!, to!);
    if (!r) return res.sendStatus(404);
    res.json(r);
  });

  if (process.env.DEMO_FAULTS === '1') {
    app.post('/demo/reset', async (_req, res) => {
      await pool.query(`TRUNCATE chunks, uploads, sheets, conflicts, answer_keys, scores,
                        normalisation_runs, results, publications, outbox RESTART IDENTITY`);
      res.sendStatus(204);
    });
    // Arms a one-shot crash of the sheet worker, partway through its next re-scoring.
    app.post('/demo/faults/crash-worker', async (req, res) => {
      const afterRows = Number(req.body?.afterRows);
      if (!Number.isInteger(afterRows) || afterRows < 1) return res.status(400).json({ error: 'afterRows >= 1' });
      await pool.query(`INSERT INTO faults VALUES ('crash', $1)
                        ON CONFLICT (name) DO UPDATE SET after_rows = $1`, [afterRows]);
      res.status(202).json({ armed: true });
    });
    app.get('/demo/faults', async (_req, res) => res.json((await pool.query('SELECT * FROM faults')).rows));
  }

  // Demo helper for the load test; staff only.
  app.get('/rolls', async (req, res) => {
    const like = `${String(req.query.prefix ?? '').replace(/[%_\\]/g, '\\$&')}%`;
    res.json((await pool.query(
      'SELECT shift, roll_no AS "rollNo" FROM sheets WHERE roll_no LIKE $1 LIMIT 1000', [like])).rows);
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
