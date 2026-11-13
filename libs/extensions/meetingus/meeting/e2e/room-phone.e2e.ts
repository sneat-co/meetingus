import { expect, test, type Page } from '@playwright/test';

// The call on a phone: it takes the whole height of the screen, the video
// grows into it, and the controls sit in the lower third, where a thumb
// reaches, with nothing to scroll to (the harness pads the room by 16 px).

const PHONES = [
  [390, 844], // iPhone 15
  [412, 915], // a large Android
  [360, 640], // a small Android
] as const;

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
      await page.goto('./?cs=none&present=2&pnames=Maria,Daniel');
      await inCall(page, people);
      const room = await box(page, 'sneat-meeting-room');
      const stage = await box(page, 'sneat-meeting-room .stage');
      const controls = await box(page, 'sneat-meeting-room-controls');
      const strip = await box(page, 'sneat-meeting-room-people');
      // Nothing to scroll to, and no empty screen under the call.
      expect(
        await page.evaluate(
          () => document.scrollingElement!.scrollHeight - innerHeight,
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
