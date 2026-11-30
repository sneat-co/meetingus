import nx from '@nx/eslint-plugin';
import baseConfig from '../../../../eslint.config.mjs';

const daily = {
  group: ['@daily-co/*', '@sneat/extension-meetingus-ui/daily'],
  message:
    'daily-js belongs to the @sneat/extension-meetingus-ui/daily entry only, so apps without video never bundle it.',
};

export default [
  ...nx.configs['flat/angular'],
  ...nx.configs['flat/angular-template'],
  ...baseConfig,
  {
    files: ['**/*.json'],
    rules: {
      '@nx/dependency-checks': [
        'error',
        {
          // tslib: the compiled output imports its helpers (importHelpers),
          // though the source never does. @angular/common: a peer of the
          // published package, kept unchanged by the move although no file
          // imports it today.
          ignoredDependencies: ['tslib', '@angular/common'],
          ignoredFiles: [
            '{projectRoot}/eslint.config.{js,cjs,mjs,ts,cts,mts}',
            '{projectRoot}/vite.config.{js,cjs,mjs,ts,cts,mts}',
            // Test-only; not part of the built package.
            '{projectRoot}/src/test-setup.ts',
            '{projectRoot}/src/**/*.spec.ts',
            '{projectRoot}/src/**/*.test.ts',
            '{projectRoot}/e2e/**',
          ],
        },
      ],
    },
    languageOptions: {
      parser: await import('jsonc-eslint-parser'),
    },
  },
  {
    files: ['**/*.ts'],
    rules: {
      '@angular-eslint/prefer-standalone': 'off',
      '@angular-eslint/directive-selector': [
        'error',
        { type: 'attribute', prefix: 'sneat', style: 'camelCase' },
      ],
      '@angular-eslint/component-selector': [
        'error',
        { type: 'element', prefix: 'sneat', style: 'kebab-case' },
      ],
    },
  },
  // The e2e harness hosts plain test pages, not library components.
  {
    files: ['e2e/**/*.ts'],
    rules: { '@angular-eslint/component-selector': 'off' },
  },
  // The main and testing entries never reach daily-js (specs may).
  {
    files: ['src/**/*.ts', 'testing/**/*.ts'],
    ignores: ['src/**/*.spec.ts', 'src/**/*.test.ts'],
    rules: {
      'no-restricted-imports': ['error', { patterns: [daily] }],
    },
  },
  // The daily entry imports daily-js for types only; the code is a dynamic import.
  {
    files: ['daily/**/*.ts'],
    rules: {
      '@typescript-eslint/no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@daily-co/*'],
              allowTypeImports: true,
              message:
                'Import daily-js types only; load the code with import() so it is never in the initial bundle.',
            },
          ],
        },
      ],
    },
  },
];
