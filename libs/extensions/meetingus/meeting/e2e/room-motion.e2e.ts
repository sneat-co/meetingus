import { expect, test, type BrowserContext, type Page } from '@playwright/test';

// The room changes state without a layout shift and with motion that only
// fades and slides (opacity and transform; the stage's height glides only
// where it has to change), and none at all under reduced motion.
//
// CLS is measured as a page would report it, with no recent input (the
// presses are made from script), so a shift the person did not cause shows.
// Google's "good" is 0.1 or less.

const ROOM = './?cs=none&present=2&pnames=Maria,Daniel';

async function open(
  ctx: BrowserContext,
  url: string,
): Promise<{ page: Page; errors: string[] }> {
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.addInitScript(() => {
    const w = window as unknown as { __shift: number };
    w.__shift = 0;
    new PerformanceObserver((list) => {
      for (const e of list.getEntries() as unknown as {
        value: number;
        hadRecentInput: boolean;
      }[])
        if (!e.hadRecentInput) w.__shift += e.value;
    }).observe({ type: 'layout-shift', buffered: true });
  });
  await page.goto(url);
  await page.waitForSelector('[data-testid="entry"]');
  await page.waitForTimeout(300);
  return { page, errors };
}

const shift = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as { __shift: number };
    const v = w.__shift;
    w.__shift = 0;
    return v;
  });

/** What runs now: each animation's element and the properties it changes. */
const running = (page: Page) =>
  page.evaluate(() =>
    document.getAnimations().map((a) => {
      const effect = a.effect as KeyframeEffect | null;
      const el = effect?.target as Element | null;
      const props = new Set<string>();
      for (const k of effect?.getKeyframes() ?? [])
        for (const p of Object.keys(k))
          if (!['offset', 'easing', 'composite', 'computedOffset'].includes(p))
            props.add(p);
      const css = a as unknown as {
        animationName?: string;
        transitionProperty?: string;
      };
      if (css.transitionProperty) props.add(css.transitionProperty);
      return {
        el: `${el?.tagName.toLowerCase()}.${[...(el?.classList ?? [])].join('.')}`,
        name: css.animationName ?? '',
        props: [...props],
      };
    }),
  );

/** Everything that ran in the next 150 ms. */
async function during(page: Page) {
  const seen: Awaited<ReturnType<typeof running>> = [];
  for (let i = 0; i < 6; i++) {
    seen.push(...(await running(page)));
    await page.waitForTimeout(25);
  }
  return seen;
}

const press = (page: Page, id: string) =>
  page.evaluate(
    (t) => document.querySelector<HTMLElement>(`[data-testid="${t}"]`)?.click(),
    id,
  );

for (const [w, h, fill] of [
  [640, 360, true],
  [1280, 800, false],
  [390, 844, true],
] as const) {
  test(`joining and the network ending, ${w}x${h}${fill ? ' fillScreen' : ''}: CLS under 0.1, only fades and slides`, async ({
    browser,
  }) => {
    const ctx = await browser.newContext({ viewport: { width: w, height: h } });
    const { page, errors } = await open(ctx, `${ROOM}${fill ? '&fill=1' : ''}`);
    await shift(page);
    await press(page, 'entry');
    await page.waitForSelector('sneat-meeting-room[data-view="call"]');
    const atJoin = await running(page);
    await page.waitForTimeout(800);
    const joinShift = await shift(page);
    expect(joinShift, 'CLS on join').toBeLessThan(0.1);
    // Something moves (the state is not swapped in one frame) ...
    expect(atJoin.length, 'motion on join').toBeGreaterThan(0);
    // ... and only opacity and transform, but for the stage's height (the
    // buttons' own colour and focus transitions aside).
    for (const a of atJoin.filter((x) => !x.el.startsWith('button'))) {
      const layout = a.props.filter(
        (p) => !['opacity', 'transform', 'translate'].includes(p),
      );
      if (layout.length)
        expect(a.el, `${layout} animated`).toMatch(/^div\.stage/);
    }
    await page.evaluate(() =>
      (window as unknown as { __setPeople: (n: number) => void }).__setPeople(
        3,
      ),
    );
    await page.waitForTimeout(400);
    await shift(page);
    await press(page, 'exit');
    await page.waitForSelector('sneat-meeting-room[data-view="ended"]');
    await page.waitForTimeout(800);
    expect(await shift(page), 'CLS on exit').toBeLessThan(0.1);
    await ctx.close();

    // The real Daily adapter: the network takes the call for good.
    const c2 = await browser.newContext({ viewport: { width: w, height: h } });
    const e = await open(c2, './endings.html?rejoin=2000');
    await e.page.click('[data-testid="entry"]');
    await e.page.waitForSelector('sneat-meeting-room[data-state="joined"]');
    await e.page.waitForTimeout(800);
    await shift(e.page);
    await c2.setOffline(true);
    await e.page.evaluate(() =>
      (window as unknown as { __end: (k: string) => void }).__end(
        'connectionLost',
      ),
    );
    await e.page.waitForSelector('sneat-meeting-room[data-view="ended"]', {
      timeout: 10_000,
    });
    await e.page.waitForTimeout(800);
    expect(await shift(e.page), 'CLS on the network ending').toBeLessThan(0.1);
    await c2.close();
    expect([...errors, ...e.errors]).toEqual([]);
  });
}

test('Settings and the consent prompt come and go with motion; none under reduced motion', async ({
  browser,
}) => {
  for (const reducedMotion of ['no-preference', 'reduce'] as const) {
    const ctx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      reducedMotion,
    });
    const { page, errors } = await open(
      ctx,
      './?cs=series&present=2&pnames=Maria,Daniel&fill=1',
    );
    await press(page, 'entry');
    await page.waitForSelector('sneat-meeting-room[data-view="call"]');
    const join = await running(page);
    await page.waitForTimeout(500);
    // The prompt answered "later": the stage takes the height back.
    await page.locator('[data-testid="consent-later"]').click();
    // The answer is saved, then the shape changes: what moves within 150 ms.
    const answer = await during(page);
    await page.waitForTimeout(500);
    await page.evaluate(() =>
      (window as unknown as { __setPeople: (n: number) => void }).__setPeople(
        3,
      ),
    );
    await page.waitForTimeout(300);
    await page.click('[data-testid="settings"]');
    const settingsIn = await during(page);
    await page.waitForTimeout(400);
    await page.keyboard.press('Escape');
    const settingsOut = await during(page);
    if (reducedMotion === 'reduce') {
      expect([...join, ...answer, ...settingsIn, ...settingsOut]).toEqual([]);
    } else {
      expect(join.length, 'join').toBeGreaterThan(0);
      expect(
        answer.some((a) => a.el.startsWith('div.stage')),
        'the stage glides',
      ).toBe(true);
      expect(
        settingsIn.some((a) => a.el.startsWith('sneat-meeting-room-settings')),
        'Settings rises in',
      ).toBe(true);
      expect(
        settingsOut.some((a) => a.el.startsWith('sneat-meeting-room-settings')),
        'Settings fades out',
      ).toBe(true);
    }
    await ctx.close();
    expect(errors).toEqual([]);
  }
});
