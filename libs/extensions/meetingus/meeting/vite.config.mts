/// <reference types='vitest' />
import angular from '@analogjs/vite-plugin-angular';
import { join } from 'node:path';
import { defineConfig } from 'vitest/config';

// Self-contained test config for @sneat/ext-meeting (formerly sneat-apps'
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
    name: 'ext-meeting',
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
      reportsDirectory: join(root, 'coverage/libs/extensions/meetingus/meeting'),
      provider: 'v8',
      reporter: ['text', 'json', 'json-summary', 'html', 'lcov'],
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.spec.ts', 'src/**/test-setup.ts', 'src/**/index.ts'],
      // The thresholds sneat-apps applied to this library (its workspace
      // defaults); raise them here as coverage is raised.
      thresholds: { lines: 18, statements: 19, branches: 0, functions: 9 },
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
