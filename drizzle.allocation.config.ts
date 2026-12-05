import { defineConfig } from 'drizzle-kit';
export default defineConfig({
  dialect: 'postgresql', schema: './src/allocation/schema.ts', out: './drizzle-allocation',
});
