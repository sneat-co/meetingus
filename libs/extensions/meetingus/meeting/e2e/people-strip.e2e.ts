import { expect, test, type Page } from '@playwright/test';

// The people strip under the call. When the chips do not all fit, a name is
// never cut in the middle by the strip's edge ("Maria Kowals"): the last chip
// that fits mostly shrinks to end at the edge and its name ends in an
// ellipsis (the full name stays in its title and accessible name), and the
// "+N" chip counts the rest. A thin sliver of the next chip may still show
// under the fade as a hint that the strip scrolls; no name text shows in it.

const FILL = './?cs=none&present=2&pnames=Maria,Daniel&fill=1';

async function inCall(page: Page, people: number): Promise<void> {
  await page.click('[data-testid="entry"]');
  await page.waitForSelector('sneat-meeting-room[data-view="call"]');
  await page.evaluate(
    (n) =>
      (window as unknown as { __setPeople: (n: number) => void }).__setPeople(
        n,
      ),
    people,
  );
  await page.waitForTimeout(400);
}

interface IChip {
  name: string;
  title: string;
  /** Px of the chip inside the strip's box. */
  shown: number;
  width: number;
  /** Px of the name text inside the strip's box. */
  nameShown: number;
  ellipsis: boolean;
}

const chips = (page: Page): Promise<IChip[]> =>
  page.evaluate(() => {
    const ul = document.querySelector('sneat-meeting-room-people ul');
    if (!ul) throw new Error('no people strip');
    const u = ul.getBoundingClientRect();
    const inside = (r: DOMRect) =>
      Math.max(0, Math.min(r.right, u.right) - Math.max(r.left, u.left));
    return Array.from(ul.querySelectorAll('li')).map((li) => {
      const button = li.querySelector('button') as HTMLElement;
      const name = li.querySelector('.name') as HTMLElement;
      const r = li.getBoundingClientRect();
      return {
        name: name.textContent ?? '',
        title: button.title,
        shown: inside(r),
        width: r.width,
        nameShown: inside(name.getBoundingClientRect()),
        ellipsis: name.scrollWidth > name.clientWidth,
      };
    });
  });

const CASES = [
  { w: 390, h: 844, people: 3, mute: true },
  { w: 390, h: 844, people: 3, mute: false },
  { w: 390, h: 844, people: 6, mute: false },
  { w: 360, h: 640, people: 3, mute: true },
  { w: 412, h: 915, people: 4, mute: true },
  { w: 640, h: 360, people: 6, mute: false },
] as const;

for (const c of CASES) {
  test(`people strip ${c.w}x${c.h}, ${c.people} people${c.mute ? ', muted' : ''}: no name cut by the edge`, async ({
    browser,
  }) => {
    const ctx = await browser.newContext({
      viewport: { width: c.w, height: c.h },
      deviceScaleFactor: 1,
    });
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(FILL);
    await inCall(page, c.people);
    if (c.mute) {
      // The own chip grows by two icons: the strip fits again.
      await page.click('[data-testid="mic-toggle"]');
      await page.click('[data-testid="camera-toggle"]');
      await page.waitForTimeout(400);
    }
    const list = await chips(page);
    for (const chip of list) {
      const whole = chip.shown >= chip.width - 1;
      // Either the whole chip, or no name text in view (at most a sliver).
      if (!whole) expect(chip.nameShown, chip.name).toBeLessThanOrEqual(0.5);
      // A shortened name keeps the full one for the pointer and readers.
      if (chip.ellipsis) expect(chip.title).toBe(chip.name);
    }
    const whole = list.filter((chip) => chip.shown >= chip.width - 1).length;
    const more = page.locator('[data-testid="people-more"]');
    if (whole < list.length) {
      await expect(more).toHaveText(`+${list.length - whole}`);
    } else {
      await expect(more).toHaveCount(0);
    }
    expect(errors).toEqual([]);
    await ctx.close();
  });
}

test('people strip: a chip shortened to fit takes its full width back when there is room', async ({
  browser,
}) => {
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 1,
  });
  const page = await ctx.newPage();
  await page.goto(FILL);
  await inCall(page, 3);
  await page.click('[data-testid="mic-toggle"]');
  await page.click('[data-testid="camera-toggle"]');
  await page.waitForTimeout(400);
  expect((await chips(page)).some((c) => c.ellipsis)).toBe(true);
  // The room widens: everyone fits, nobody is shortened.
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.waitForTimeout(400);
  const wide = await chips(page);
  expect(wide.every((c) => !c.ellipsis && c.shown >= c.width - 1)).toBe(true);
  await expect(page.locator('[data-testid="people-more"]')).toHaveCount(0);
  await ctx.close();
});
