import { defineConfig } from 'vitest/config';

// M0 note: `esbuild: false` avoids the esbuild child process, which some sandboxed
// environments block (spawn EPERM). The default transform keeps working elsewhere.
//
// The server sources use TypeScript's `./module.js` import convention. Vite's resolver
// normally maps those specifiers to the .ts files; where it cannot, the tests can be
// executed with `npm run test:node` instead.
export default defineConfig({
  esbuild: false,
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
    exclude: ['node_modules/**', 'dist/**', '.test-dist/**'],
  },
});