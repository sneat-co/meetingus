import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';

// Apps hold every component's styles to a budget (sneat-app: 4 kB per
// component, `anyComponentStyle`). A room over it breaks their production
// build, so the library checks first. The measure is a plain minification
// of the stylesheet: about 130 bytes under what the production compiler
// emits for the room (3805 here vs 3935 compiled, 2026-11-13), so the limit
// below keeps the compiled size under 4000 B.
const MINIFIED_LIMIT = 3850;

function minified(file: string): number {
  return readFileSync(resolve(__dirname, file), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\s+/g, ' ')
    .replace(/\s*([{}:;,>])\s*/g, '$1')
    .replace(/;}/g, '}')
    .replace(/([^0-9])0\.(\d)/g, '$1.$2')
    .trim().length;
}

describe('room styles budget', () => {
  const files = readdirSync(__dirname).filter((f) => f.endsWith('.scss'));

  it('finds the stylesheets', () => {
    expect(files).toContain('meeting-room.component.scss');
  });

  for (const file of files) {
    it(`${file} stays within an app's 4 kB component budget`, () => {
      expect(minified(file)).toBeLessThanOrEqual(MINIFIED_LIMIT);
    });
  }
});
