import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  plugins: [react()],
  resolve: { alias: { '@': fileURLToPath(new URL('.', import.meta.url)) } },
  test: {
    environment: 'jsdom',
    include: ['app/**/*.test.tsx', 'app/**/*.test.ts', 'lib/**/*.test.ts'],
    setupFiles: ['./vitest.setup.ts'],
    css: false,
  },
});
