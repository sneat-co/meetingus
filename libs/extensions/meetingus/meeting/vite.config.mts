/// <reference types='vitest' />
import { defineConfig } from 'vitest/config';
import { createBaseViteConfig } from '../../vite.config.base.ts';

export default defineConfig(() =>
  createBaseViteConfig({
    dirname: import.meta.dirname,
    name: 'meeting',
  }),
);
