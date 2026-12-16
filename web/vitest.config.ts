import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    include: ['app/**/*.test.tsx', 'app/**/*.test.ts', 'lib/**/*.test.ts'],
    setupFiles: ['./vitest.setup.ts'],
    css: false,
    // Whole-app flows take up to 4.5 s on the two CPUs a capped run gets, so the 5 s default fails them on load alone.
    testTimeout: 15_000,
  },
});
