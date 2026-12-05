import { defineConfig } from 'drizzle-kit';
export default defineConfig({ dialect: 'postgresql', schema: './src/scoring/schema.ts', out: './drizzle-scoring' });
