import { expect, test, type Page } from '@playwright/test';

// The call on a phone, when the host gives the room the whole screen
// (fillScreen): it takes the whole height, the video grows into it, and the
// controls sit in the lower third, where a thumb reaches, with nothing to
// scroll to (the harness pads the room by 16 px). In landscape and with the
// window shortened (an Android keyboard that resizes the page) the controls
// stay on the screen. Without fillScreen a narrow room keeps a bounded stage.

const PHONES = [
  [390, 844], // iPhone 15
  [412, 915], // a large Android
  [360, 640], // a small Android
] as const;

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
  await page.waitForTimeout(300);
}

const box = async (page: Page, selector: string) => {
  const b = await page.locator(selector).first().boundingBox();
  if (!b) throw new Error(`${selector} is not shown`);
  return b;
};

for (const [w, h] of PHONES) {
  for (const people of [1, 6]) {
    test(`phone ${w}x${h}, ${people} in the call: full height, controls by the thumb`, async ({
      browser,
    }) => {
      const ctx = await browser.newContext({
        viewport: { width: w, height: h },
        deviceScaleFactor: 1,
      });
      const page = await ctx.newPage();
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(String(e)));
      await page.goto(FILL);
      await inCall(page, people);
      const room = await box(page, 'sneat-meeting-room');
      const stage = await box(page, 'sneat-meeting-room .stage');
      const controls = await box(page, 'sneat-meeting-room-controls');
      const strip = await box(page, 'sneat-meeting-room-people');
      // Nothing to scroll to, and no empty screen under the call.
      expect(
        await page.evaluate(
          () => document.documentElement.scrollHeight - innerHeight,
        ),
      ).toBeLessThanOrEqual(0);
      expect(h - (room.y + room.height)).toBeLessThanOrEqual(16 + 1);
      expect(h - (strip.y + strip.height)).toBeLessThanOrEqual(16 + 16 + 1);
      // The controls in the lower third, wholly on the screen.
      expect(controls.y + controls.height / 2).toBeGreaterThan((h * 2) / 3);
      expect(controls.y + controls.height).toBeLessThanOrEqual(h);
      // The video takes what is left: more than half the screen.
      expect(stage.height).toBeGreaterThan(h / 2);
      await ctx.close();
      expect(errors).toEqual([]);
    });
  }
}

test('phone: wide screens keep the 16:9 stage (no stretched call)', async ({
  browser,
}) => {
  const ctx = await browser.newContext({
    viewport: { width: 1280, height: 720 },
    deviceScaleFactor: 1,
  });
  const page = await ctx.newPage();
  await page.goto('./?cs=none&present=2&pnames=Maria,Daniel');
  await inCall(page, 3);
  const stage = await box(page, 'sneat-meeting-room .stage');
  expect(Math.abs(stage.width / stage.height - 16 / 9)).toBeLessThan(0.02);
  await ctx.close();
});

const SHORT = [
  [568, 320, 'landscape'],
  [844, 390, 'landscape, wide'],
  [390, 450, 'keyboard open (the page resized)'],
] as const;

for (const [w, h, what] of SHORT) {
  test(`phone ${w}x${h} (${what}): the controls stay on the screen, no page scroll`, async ({
    browser,
  }) => {
    const ctx = await browser.newContext({
      viewport: { width: w, height: h },
      deviceScaleFactor: 1,
    });
    const page = await ctx.newPage();
    await page.goto(FILL);
    await inCall(page, 6);
    const controls = await box(page, 'sneat-meeting-room-controls');
    const stage = await box(page, 'sneat-meeting-room .stage');
    const scroll = await page.evaluate(() => ({
      x: document.documentElement.scrollWidth - innerWidth,
      y: document.documentElement.scrollHeight - innerHeight,
    }));
    expect(scroll).toEqual({ x: 0, y: 0 });
    expect(controls.y).toBeGreaterThanOrEqual(0);
    expect(controls.y + controls.height).toBeLessThanOrEqual(h);
    expect(stage.height).toBeGreaterThanOrEqual(96);
    await ctx.close();
  });
}

test('without fillScreen a narrow room keeps a bounded stage (a sidebar, a modal, a card)', async ({
  browser,
}) => {
  // A tall desktop window with the room in a 400 px column: the room is
  // under 600 px wide, so it lays out as on a phone, but it is not the page.
  const ctx = await browser.newContext({
    viewport: { width: 1280, height: 1000 },
    deviceScaleFactor: 1,
  });
  const page = await ctx.newPage();
  await page.goto('./?cs=none&present=2&pnames=Maria,Daniel&col=400');
  await inCall(page, 3);
  const stage = await box(page, 'sneat-meeting-room .stage');
  const room = await box(page, 'sneat-meeting-room');
  // The phone stage as before: 135 % of the column, never the window.
  expect(Math.abs(stage.height - stage.width * 1.35)).toBeLessThan(2);
  expect(room.y + room.height).toBeLessThan(1000 - 200);
  expect(
    await page.evaluate(
      () =>
        document.querySelector('sneat-meeting-room .main') &&
        getComputedStyle(
          document.querySelector('sneat-meeting-room .main') as Element,
        ).minHeight,
    ),
  ).toMatch(/^(auto|0px)$/);
  await ctx.close();
});

// Settings on a phone and a short screen: the panel lies over the lower part
// of the video, as on a wide screen, so nothing under the thumb moves when
// it opens (the button just pressed stays where it was), the video keeps its
// height and the page does not scroll. The panel is on the screen, scrolls
// when its pickers do not fit, and takes the keyboard's focus.
for (const [w, h] of [
  [390, 844],
  [640, 360],
] as const) {
  for (const fill of [true, false]) {
    test(`settings at ${w}x${h}${fill ? ', fillScreen' : ''}: the controls stay put`, async ({
      browser,
    }) => {
      const ctx = await browser.newContext({
        viewport: { width: w, height: h },
        deviceScaleFactor: 1,
      });
      const page = await ctx.newPage();
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(String(e)));
      await page.goto(fill ? FILL : FILL.replace('&fill=1', ''));
      await inCall(page, 3);
      const before = await box(page, 'sneat-meeting-room-controls');
      const stage = await box(page, 'sneat-meeting-room .stage');
      const scrolled = await page.evaluate(() => scrollY);
      await page.click('[data-testid="settings"]');
      await page.waitForTimeout(450);
      const after = await box(page, 'sneat-meeting-room-controls');
      expect(Math.abs(after.y - before.y)).toBeLessThanOrEqual(2);
      expect(Math.abs(after.height - before.height)).toBeLessThanOrEqual(2);
      expect(
        Math.abs(
          (await box(page, 'sneat-meeting-room .stage')).height - stage.height,
        ),
      ).toBeLessThanOrEqual(2);
      expect(await page.evaluate(() => scrollY)).toBe(scrolled);
      // The panel: on the screen, above the row, focus inside it.
      const panel = await box(page, 'sneat-meeting-room-settings');
      expect(panel.y).toBeGreaterThanOrEqual(0);
      expect(panel.y + panel.height).toBeLessThanOrEqual(after.y + 1);
      expect(
        await page.evaluate(
          () =>
            !!document.activeElement?.closest('sneat-meeting-room-settings'),
        ),
      ).toBe(true);
      // Every picker can be reached: the panel scrolls it into view.
      for (const kind of ['camera', 'microphone', 'speaker']) {
        const select = page.locator(`[data-testid="${kind}-select"]`);
        if (!(await select.count())) continue;
        await select.scrollIntoViewIfNeeded();
        const b = await select.boundingBox();
        expect(b, kind).not.toBeNull();
        if (b) {
          expect(b.y, kind).toBeGreaterThanOrEqual(panel.y - 1);
          expect(b.y + b.height, kind).toBeLessThanOrEqual(
            panel.y + panel.height + 1,
          );
        }
      }
      // Escape closes it and gives the keyboard back to Settings.
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('settings')).toBeFocused();
      await ctx.close();
      expect(errors).toEqual([]);
    });
  }
}
