import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

const API_PORT = Number(process.env.PORT ?? 3000);

export default defineConfig({
  root: 'web',
  plugins: [react()],
  server: {
    host: true,
    port: 5173,
    proxy: { '/api': `http://localhost:${API_PORT}` },
  },
  build: { outDir: '../dist', emptyOutDir: true },
  test: {
    root: '.',
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    // Each test starts its own in-memory Postgres (PGlite), which takes a moment to boot.
    testTimeout: 60_000,
    hookTimeout: 60_000,
    coverage: {
      include: ['server/**/*.ts'],
      exclude: ['server/index.ts', 'server/seed.ts', 'server/admin.ts', 'server/vercel.ts', 'server/db-postgres.ts'],
    },
  },
});
