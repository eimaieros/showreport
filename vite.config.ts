import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// Two pages from the same parts: the one the recorder serves, and with
// `--mode demo` the one on the web, which has a pretend evening inside.
export default defineConfig(({ mode }) => {
  const demo = mode === 'demo';
  return {
    root: resolve(import.meta.dirname, demo ? 'web/demo' : 'web'),
    publicDir: demo ? resolve(import.meta.dirname, 'web/demo/public') : false,
    base: demo ? '/showreport/' : '/',
    plugins: [react()],
    worker: { format: 'es' as const },
    build: {
      outDir: resolve(import.meta.dirname, demo ? 'dist/demo' : 'dist/web'),
      emptyOutDir: true,
      target: 'es2022',
    },
    server: { proxy: { '/live': { target: 'ws://localhost:8080', ws: true }, '/api': 'http://localhost:8080' } },
  };
});
