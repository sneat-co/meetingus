// @vitest-environment node
import { readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

// Apps hold every component's styles to a budget (sneat-app: 4 kB per
// component, `anyComponentStyle`); a room over it breaks their production
// build. The library keeps each stylesheet at 3.5 kB or less, compiled by
// the same sass the Angular build uses (its output is within a few bytes of
// what the budget measures), so a change has headroom before an app fails.
// Static looks that are not layout live in styles/meeting-room-theme.css.
const LIMIT_BYTES = 3500;

type Sass = {
  compile(path: string, o: { style: 'compressed' }): { css: string };
};

function angularSass(): Sass {
  const devkit = createRequire(
    require.resolve('@angular-devkit/build-angular/package.json'),
  );
  const build = createRequire(devkit.resolve('@angular/build/package.json'));
  return build('sass') as Sass;
}

describe('room styles budget', () => {
  const sass = angularSass();
  const files = readdirSync(__dirname).filter((f) => f.endsWith('.scss'));

  it('finds the stylesheets', () => {
    expect(files).toContain('meeting-room.component.scss');
  });

  for (const file of files) {
    it(`${file} compiles to ${LIMIT_BYTES} B or less`, () => {
      const css = sass.compile(resolve(__dirname, file), {
        style: 'compressed',
      }).css;
      expect(Buffer.byteLength(css)).toBeLessThanOrEqual(LIMIT_BYTES);
    });
  }
});
