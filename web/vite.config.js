import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
const t = (port) => ({ target: `http://localhost:${port}`, rewrite: (p) => p.replace(/^\/api\/[a-z]+/, '') });
export default defineConfig({
  plugins: [react()],
  server: { proxy: { '/api/payment': t(3000), '/api/allocation': t(3001), '/api/admit': t(3002), '/api/scoring': t(3003), '/api/results': t(3004), '/api/notify': t(3005) } },
});
