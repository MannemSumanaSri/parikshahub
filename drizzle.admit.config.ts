import { defineConfig } from 'drizzle-kit';
export default defineConfig({ dialect: 'postgresql', schema: './src/admit/schema.ts', out: './drizzle-admit' });
