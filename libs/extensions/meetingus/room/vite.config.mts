/// <reference types='vitest' />
import angular from '@analogjs/vite-plugin-angular';
import { join } from 'node:path';
import { defineConfig } from 'vitest/config';

// Self-contained test config for @sneat/ext-meeting-room: Angular in JIT through the analog plugin,
// happy-dom, the published @sneat/* packages inlined so they share one
// Angular instance with the specs.
const dirname = import.meta.dirname;
const root = join(dirname, '../../../..');

export default defineConfig({
  root: dirname,
  cacheDir: join(root, 'node_modules/.vite/libs/extensions/meetingus/room'),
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
    name: 'ext-meeting-room',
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
      reportsDirectory: join(root, 'coverage/libs/extensions/meetingus/room'),
      provider: 'v8',
      reporter: ['text', 'json', 'json-summary', 'html', 'lcov'],
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.spec.ts', 'src/**/test-setup.ts', 'src/**/index.ts'],
      thresholds: { lines: 95, statements: 95, branches: 85, functions: 95 },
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
