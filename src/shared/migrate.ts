import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createPool } from './db.js';

const pool = createPool();
await migrate(drizzle(pool), { migrationsFolder: './drizzle' });
await pool.end();
