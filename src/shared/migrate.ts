import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createPool } from './db.js';

/** Creates each database if missing, then applies that service's migrations. */
async function setUp(url: string, folder: string) {
  const target = new URL(url);
  const name = target.pathname.slice(1);
  target.pathname = '/postgres';
  const admin = new pg.Client({ connectionString: target.toString() });
  await admin.connect();
  const found = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
  if (!found.rowCount) await admin.query(`CREATE DATABASE "${name.replace(/"/g, '')}"`);
  await admin.end();
  const pool = createPool(url);
  await migrate(drizzle(pool), { migrationsFolder: folder });
  await pool.end();
}

const base = process.env.POSTGRES_URL!; // server URL without a database name
for (const suffix of ['', '_test']) {
  await setUp(`${base}/payment${suffix}`, './drizzle');
  await setUp(`${base}/allocation${suffix}`, './drizzle-allocation');
  await setUp(`${base}/admit${suffix}`, './drizzle-admit');
  await setUp(`${base}/scoring${suffix}`, './drizzle-scoring');
  await setUp(`${base}/results${suffix}`, './drizzle-results');
  await setUp(`${base}/notify${suffix}`, './drizzle-notify');
}
