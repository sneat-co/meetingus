const baseConfig = require('../../eslint.config.js');

const { sneatLibConfig } = require('../../eslint.lib.config.js');

const daily = {
  group: ['@daily-co/*', '@sneat/ext-meeting/daily'],
  message:
    'daily-js belongs to the @sneat/ext-meeting/daily entry only, so apps without video never bundle it.',
};

module.exports = [
  ...baseConfig,
  ...sneatLibConfig(__dirname),
  {
    files: ['**/*.ts'],
    rules: {
      '@angular-eslint/prefer-standalone': 'off',
    },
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
