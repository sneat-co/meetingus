import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

// The first join is bounded (Safari check 2026-11-14, defect 2): with a
// media layer whose join() never settles (join=hang), "Joining…" adds a calm
// hint after 10 s without moving anything, and at the limit (45 s) the room
// lets go of the join and shows the timeout ending with Try again, which
// gets in once the media layer works. The page clock is driven, so the
// real limits are used. MEETING_SHOTS=<dir> saves the screenshots.

const SIZES = [
  ['phone', 390, 844, '&fill=1'],
  ['desktop', 1280, 800, ''],
] as const;

const URL = './?cs=none&present=2&pnames=Maria,Daniel&join=hang';
const SHOTS = process.env['MEETING_SHOTS'] ?? '';

const box = async (page: Page, selector: string) => {
  const b = await page.locator(selector).first().boundingBox();
  if (!b) throw new Error(`${selector} is not shown`);
  return b;
};

const shot = async (page: Page, name: string) => {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: join(SHOTS, `${name}.png`) });
};

/**
 * Waits until the room's layout motions have landed: a view change slides
 * the column to its new place (meeting-room-motion.ts), and a box measured
 * mid-slide is not where it lands. The spinner turns forever, so only
 * finite animations are awaited.
 */
const settled = (page: Page) =>
  page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((a) => a.effect?.getComputedTiming().endTime !== Infinity)
        .map((a) => a.finished.catch(() => undefined)),
    ),
  );

for (const [kind, w, h, extra] of SIZES) {
  test(`${kind} ${w}x${h}: slow hint without layout shift, timeout ending, Try again gets in`, async ({
    browser,
  }) => {
    const ctx = await browser.newContext({
      viewport: { width: w, height: h },
      deviceScaleFactor: 1,
    });
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.clock.install();
    await page.goto(URL + extra);
    await page.click('[data-testid="entry"]');
    await page.waitForSelector('sneat-meeting-room[data-state="joining"]');
    const slow = page.locator('[data-testid="joining-slow"]');
    await expect(slow).toBeAttached();
    await expect(slow).toHaveCSS('visibility', 'hidden');
    await settled(page);
    const before = {
      words: await box(page, '[data-testid="joining"] > p'),
      slow: await box(page, '[data-testid="joining-slow"]'),
      controls: await box(page, 'sneat-meeting-room-controls'),
    };
    await shot(page, `${kind}-1-joining`);

    await page.clock.runFor(10_000);
    await expect(slow).toHaveClass(/\bon\b/);
    await expect(slow).toHaveCSS('visibility', 'visible');
    await expect(slow).toHaveText(
      'Still connecting… This is taking longer than usual.',
    );
    await expect(page.locator('[data-testid="live"]')).toContainText(
      'This is taking longer than usual.',
    );
    // Nothing moved: the line was there, unseen, from the start (the
    // spinner turns, so its box is not compared; the words under it are).
    expect(await box(page, '[data-testid="joining"] > p')).toEqual(
      before.words,
    );
    expect(await box(page, '[data-testid="joining-slow"]')).toEqual(
      before.slow,
    );
    expect(await box(page, 'sneat-meeting-room-controls')).toEqual(
      before.controls,
    );
    // Fully in view, inside the stage.
    const stage = await box(page, 'sneat-meeting-room .stage');
    expect(before.slow.y + before.slow.height).toBeLessThanOrEqual(
      stage.y + stage.height,
    );
    expect(before.slow.x).toBeGreaterThanOrEqual(stage.x);
    expect(before.slow.x + before.slow.width).toBeLessThanOrEqual(
      stage.x + stage.width,
    );
    await page.waitForTimeout(500); // the fade (real time, not the page clock)
    await shot(page, `${kind}-2-still-connecting`);

    await page.clock.runFor(35_000);
    await page.waitForSelector('sneat-meeting-room[data-view="ended"]');
    await expect(page.locator('.ended .notice')).toHaveText(
      'This is taking too long.',
    );
    await expect(page.locator('sneat-meeting-room-actions button')).toHaveText([
      'Try again',
      'Back to session',
    ]);
    await settled(page);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - innerWidth,
      ),
    ).toBeLessThanOrEqual(0);
    await shot(page, `${kind}-3-timed-out`);

    await page.evaluate(() =>
      (window as unknown as { __joinWorks: () => void }).__joinWorks(),
    );
    await page.click('[data-testid="entry"]');
    await page.waitForSelector('sneat-meeting-room[data-state="joined"]');
    await shot(page, `${kind}-4-try-again-joined`);
    await ctx.close();
    expect(errors).toEqual([]);
  });
}

test('the hint fades in, and not under reduced motion', async ({ browser }) => {
  for (const reducedMotion of ['no-preference', 'reduce'] as const) {
    const ctx = await browser.newContext({ reducedMotion });
    const page = await ctx.newPage();
    await page.goto(URL);
    await page.click('[data-testid="entry"]');
    const slow = page.locator('[data-testid="joining-slow"]');
    await expect(slow).toBeAttached();
    await expect(slow).toHaveCSS(
      'transition-duration',
      reducedMotion === 'reduce' ? '0s' : '0.4s',
    );
    await ctx.close();
  }
});
