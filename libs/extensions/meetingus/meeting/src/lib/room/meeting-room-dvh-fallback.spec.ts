// @vitest-environment node
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

// `min(var(--smr-fit), 40dvh)` inside a custom property is never dropped at
// parse time, so on Safari before 15.4 it would be an invalid length at use
// time and the stage would lose its height. The viewport stylesheet gives
// those browsers 40vh, and only those.
type Sass = {
  compile(path: string, o: { style: 'expanded' }): { css: string };
};

function compileViewport(): string {
  const devkit = createRequire(
    require.resolve('@angular-devkit/build-angular/package.json'),
  );
  const build = createRequire(devkit.resolve('@angular/build/package.json'));
  const sass = build('sass') as Sass;
  return sass.compile(
    resolve(__dirname, 'meeting-room-viewport.component.scss'),
    {
      style: 'expanded',
    },
  ).css;
}

describe('dvh fallback', () => {
  const css = compileViewport();
  const main = readMain();

  function readMain(): string {
    return readFileSync(
      resolve(__dirname, 'meeting-room.component.scss'),
      'utf8',
    );
  }

  it('overrides every 40dvh stage height with 40vh under @supports not dvh', () => {
    const dvhUses = main.match(
      /--smr-stage-h: min\(var\(--smr-fit\), 40dvh\)/g,
    );
    expect(dvhUses).toHaveLength(2);
    const at = css.indexOf('@supports not (height: 100dvh)');
    expect(at).toBeGreaterThanOrEqual(0);
    const block = css.slice(at);
    expect(
      block.match(/--smr-stage-h: min\(var\(--smr-fit\), 40vh\)/g),
    ).toHaveLength(2);
    expect(block).not.toMatch(/40dvh/);
  });

  it('adds nothing outside the @supports block', () => {
    const outside = css.slice(0, css.indexOf('@supports not (height: 100dvh)'));
    expect(outside).not.toContain('40vh');
  });
});
