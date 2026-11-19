/// <reference types='vitest' />
import angular from '@analogjs/vite-plugin-angular';
import { join } from 'node:path';
import { defineConfig } from 'vitest/config';

// Self-contained test config for @sneat/extension-meetingus-ui (formerly sneat-apps'
// shared vite.config.base.ts): Angular in JIT through the analog plugin,
// happy-dom, the published @sneat/* packages inlined so they share one
// Angular instance with the specs.
const dirname = import.meta.dirname;
const root = join(dirname, '../../../..');

export default defineConfig({
  root: dirname,
  cacheDir: join(root, 'node_modules/.vite/libs/extensions/meetingus/meeting'),
  resolve: {
    tsconfigPaths: true,
    // The daily/ and testing/ entries import the main entry by its package
    // name; tsconfig paths only apply to files the spec tsconfig includes.
    alias: [
      {
        find: '@sneat/extension-meetingus-ui/daily',
        replacement: join(dirname, 'daily/src/index.ts'),
      },
      {
        find: '@sneat/extension-meetingus-ui/testing',
        replacement: join(dirname, 'testing/src/index.ts'),
      },
      {
        find: /^@sneat\/extension-meetingus-ui$/,
        replacement: join(dirname, 'src/index.ts'),
      },
    ],
    dedupe: [
      '@angular/core',
      '@angular/common',
      '@angular/common/http',
      '@angular/platform-browser',
      '@angular/router',
      'rxjs',
    ],
  },
  plugins: [angular({ jit: true, tsconfig: './tsconfig.spec.json' })],
  test: {
    name: 'extension-meetingus-ui',
    watch: false,
    globals: true,
    pool: 'threads',
    environment: 'happy-dom',
    include: ['src/**/*.spec.ts'],
    setupFiles: [join(dirname, 'src/test-setup.ts')],
    reporters: ['default'],
    printConsoleTrace: false,
    coverage: {
      enabled: true,
      reportsDirectory: join(
        root,
        'coverage/libs/extensions/meetingus/meeting',
      ),
      provider: 'v8',
      reporter: ['text', 'json', 'json-summary', 'html', 'lcov'],
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.spec.ts', 'src/**/test-setup.ts', 'src/**/index.ts'],
      // Re-measured when the video room moved in from sneat-apps (statements
      // 94.27, branches 88.29, functions 90.81, lines 96.44), each floored
      // and less one point, so coverage cannot drop unnoticed.
      thresholds: { lines: 95, statements: 93, branches: 87, functions: 89 },
    },
    server: {
      deps: {
        inline: [
          '@ionic/angular',
          '@angular/fire',
          /@angular\//,
          /@sneat\//,
          /@stencil\//,
          /tslib/,
        ],
      },
    },
  },
});
