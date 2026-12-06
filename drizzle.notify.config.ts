import { defineConfig } from 'drizzle-kit';
export default defineConfig({ dialect: 'postgresql', schema: './src/notify/schema.ts', out: './drizzle-notify' });
