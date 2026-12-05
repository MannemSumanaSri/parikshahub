import express from 'express';
import { Redis } from 'ioredis';
import { createPool } from '../shared/db.js';
import { guard } from '../shared/auth.js';
import { createApp } from './app.js';
import { reader } from './store.js';

const secret = process.env.AUTH_SECRET!;
const pool = createPool();
// Fail fast when Redis is down, so lookups fall back to the database.
const redis = new Redis(process.env.REDIS_URL!, { maxRetriesPerRequest: 1, enableOfflineQueue: false,
  commandTimeout: 200 });
redis.on('error', () => {});
const demo = process.env.DEMO_FAULTS === '1';

/** Demo clock: an offset shared by all copies through Redis. */
const now = async () =>
  Date.now() + (demo ? Number(await redis.get('clock:offset').catch(() => 0)) || 0 : 0);

const cache = { get: (k: string) => redis.get(k), set: (k: string, v: string) => redis.set(k, v, 'EX', 3600) };
const root = express();
root.use(guard(secret, [
  { method: 'POST', path: /^\/login$/, allow: 'public' },
  { method: 'GET', path: /^\/results\/\d\/([^/]+)$/, allow: ['candidate'], owner: (m) => m[1] },
]));
if (demo) root.post('/demo/clock', express.json(), async (req, res) => {
  try {
    await redis.set('clock:offset', String(Number(req.body?.offsetMs) || 0));
    res.sendStatus(204);
  } catch {
    res.status(503).json({ error: 'clock store unavailable' });
  }
});
root.use(createApp(reader(pool, cache, now), secret));
root.listen(3004);
