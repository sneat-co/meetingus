// The meeting room's layout harness: the library's sources (no build), the
// fake media adapter and the consent fixtures, served for the Playwright
// layout test (../consent-layout.e2e.ts). Started by ../playwright.config.ts.
// It also serves qualify.html, the manual Daily qualification page (real
// daily-js, ../../docs/daily-qualification.md); the layout test never opens it.
import angular from '@analogjs/vite-plugin-angular';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';

const lib = resolve(import.meta.dirname, '../..');

export default defineConfig({
  root: import.meta.dirname,
  cacheDir: resolve(lib, '../../node_modules/.vite/meeting-layout-harness'),
  resolve: {
    alias: [
      {
        find: '@sneat/ext-meeting/daily',
        replacement: resolve(lib, 'daily/src/index.ts'),
      },
      {
        find: '@sneat/ext-meeting/testing',
        replacement: resolve(lib, 'testing/src/index.ts'),
      },
      {
        find: /^@sneat\/ext-meeting$/,
        replacement: resolve(lib, 'src/lib/room/index.ts'),
      },
    ],
    dedupe: ['@angular/core', '@angular/common', 'rxjs'],
  },
  plugins: [
    angular({ tsconfig: resolve(import.meta.dirname, 'tsconfig.json') }),
  ],
  server: { host: '127.0.0.1', port: 4291, strictPort: true },
});
