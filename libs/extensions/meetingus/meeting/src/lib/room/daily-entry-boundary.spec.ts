import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

// Apps that never start a call must not bundle daily-js: the main entry
// (and the testing entry) never reach it, and the daily entry reaches it
// only through a dynamic import (its static imports of it are types only).
const lib = resolve(__dirname, '../../..');

const IMPORT =
  /(?:^|\n)\s*(import|export)\s+(type\s+)?(?:[^'";]*?\sfrom\s+)?['"]([^'"]+)['"]/g;

function graph(entry: string): Map<string, string[]> {
  const seen = new Map<string, string[]>();
  const visit = (file: string) => {
    if (seen.has(file)) return;
    const src = readFileSync(file, 'utf8');
    const specs: string[] = [];
    seen.set(file, specs);
    for (const m of src.matchAll(IMPORT)) {
      const typeOnly = !!m[2];
      const spec = m[3];
      specs.push(typeOnly ? `type:${spec}` : spec);
      if (spec.startsWith('.') && !typeOnly) {
        const base = join(dirname(file), spec);
        visit(existsSync(`${base}.ts`) ? `${base}.ts` : join(base, 'index.ts'));
      }
    }
    for (const m of src.matchAll(/import\(\s*['"]([^'"]+)['"]\s*\)/g)) {
      specs.push(`dynamic:${m[1]}`);
    }
  };
  visit(entry);
  return seen;
}

describe('daily-js stays out of what does not need it', () => {
  it('the main entry never imports daily-js or the daily entry', () => {
    const g = graph(join(lib, 'src/index.ts'));
    const all = [...g.values()].flat();
    expect(g.size).toBeGreaterThan(20);
    expect(
      all.filter(
        (s) => s.includes('@daily-co') || s.includes('extension-meetingus-ui/daily'),
      ),
    ).toEqual([]);
  });

  it('the testing entry never imports daily-js', () => {
    const all = [...graph(join(lib, 'testing/src/index.ts')).values()].flat();
    expect(all.filter((s) => s.includes('@daily-co'))).toEqual([]);
  });

  it('the daily entry imports daily-js for types only, and loads it with a dynamic import', () => {
    const all = [...graph(join(lib, 'daily/src/index.ts')).values()].flat();
    const daily = all.filter((s) => s.includes('@daily-co'));
    expect(daily.length).toBeGreaterThan(1);
    expect(
      daily.filter((s) => !s.startsWith('type:') && !s.startsWith('dynamic:')),
    ).toEqual([]);
    expect(daily).toContain('dynamic:@daily-co/daily-js');
  });
});
