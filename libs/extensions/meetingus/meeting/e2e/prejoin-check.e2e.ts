import { expect, test, type Page } from '@playwright/test';
import { mkdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';

// The setup check before joining, in a real browser: the invitation, the
// press, the preview with a live level bar, "All set", and Join with what
// the switches said. Nothing moves the Join button while the check runs,
// nothing scrolls sideways, and under reduced motion nothing animates.
// Both on the library's dark stage and on a host's light one (theme=light).
// MEETING_CHECK_SHOTS=<dir> also saves a screenshot of every state (the
// light stage's under <dir>/light);
// MEETING_CHECK_CLIP=<dir> records the walk as a video (WebM).

const SHOTS = process.env['MEETING_CHECK_SHOTS'];
const CLIP = process.env['MEETING_CHECK_CLIP'];
const SIZES = [
  [390, 844],
  [1440, 900],
] as const;

const THEMES = ['dark', 'light'] as const;

const shot = async (page: Page, name: string, theme = 'dark') => {
  if (!SHOTS) return;
  const dir = theme === 'dark' ? SHOTS : join(SHOTS, theme);
  mkdirSync(dir, { recursive: true });
  await page.waitForTimeout(450);
  await page.screenshot({ path: join(dir, `${name}.png`), fullPage: true });
};
/** The picture's drawn content lies wholly inside its box (nothing cropped). */
const uncropped = (page: Page) =>
  page.evaluate(() => {
    const box = document
      .querySelector('[data-testid="preview"]')
      ?.getBoundingClientRect();
    const art = document
      .querySelector('[data-fake-preview] svg')
      ?.getBoundingClientRect();
    if (!box || !art) return 'no picture';
    const ratio = box.width / box.height;
    if (Math.abs(ratio - 16 / 9) > 0.02) return `box ${ratio.toFixed(3)}`;
    return art.top >= box.top - 0.5 && art.bottom <= box.bottom + 0.5
      ? 'whole'
      : `cropped ${art.top - box.top}`;
  });
const speak = (page: Page, ms: number) =>
  page.evaluate(
    (n) =>
      (window as unknown as { __speak: (ms: number) => Promise<void> }).__speak(
        n,
      ),
    ms,
  );
const level = (page: Page, x: number) =>
  page.evaluate(
    (n) => (window as unknown as { __level: (x: number) => void }).__level(n),
    x,
  );
const sideScroll = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
const top = async (page: Page, sel: string) =>
  (await page.locator(sel).first().boundingBox())?.y ?? NaN;

for (const theme of THEMES)
  for (const [w, h] of SIZES) {
    test(`setup check ${theme} ${w}x${h}: invitation, live level, All set, Join with the switches' choice`, async ({
      browser,
    }) => {
      const q = theme === 'light' ? '?theme=light' : '';
      const ctx = await browser.newContext({
        viewport: { width: w, height: h },
        deviceScaleFactor: 1,
      });
      const page = await ctx.newPage();
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(String(e)));
      await page.goto(`/check.html${q}`);
      const invite = page.getByTestId('check-invite');
      await expect(invite).toContainText('Check your camera and mic');
      await expect(invite).toContainText('7 in 10');
      expect(await sideScroll(page)).toBeLessThanOrEqual(0);
      await shot(page, `${w}x${h}-1-invitation`, theme);

      await page.getByTestId('preview-toggle').click();
      await expect(page.getByTestId('check-panel')).toBeVisible();
      await expect(page.locator('[data-fake-preview]')).toBeVisible();
      await expect(page.getByTestId('check-camera')).toContainText('Working');
      await page.waitForTimeout(500);
      // The whole picture (framing), and Join still on the screen.
      expect(await uncropped(page)).toBe('whole');
      const join_ = await page.getByTestId('entry').boundingBox();
      expect((join_?.y ?? h) + (join_?.height ?? 0)).toBeLessThanOrEqual(
        w > 600 ? h : h + 120,
      );
      const joinTop = await top(page, '[data-testid="entry"]');
      if (theme === 'light') {
        // Tracks take the stage's dark text colour, never a white that vanishes.
        const tints = await page.evaluate(() =>
          ['[data-testid="check-level"]', '.track'].map(
            (sel) =>
              getComputedStyle(document.querySelector(sel) as Element)
                .backgroundColor,
          ),
        );
        for (const t of tints) expect(t).not.toMatch(/255,\s*255,\s*255|1 1 1/);
      }
      // The pickers and secondary buttons recede: a faint, blurred fill, a
      // fine line, never a solid panel (on either stage).
      const quiet = await page.evaluate(() => {
        const alpha = (c: string) => {
          const m =
            c.match(/\/\s*([\d.]+)\s*\)$/) ??
            c.match(/rgba\([^,]+,[^,]+,[^,]+,\s*([\d.]+)\)/);
          return m ? Number(m[1]) : c === 'transparent' ? 0 : 1;
        };
        return Array.from(
          document.querySelectorAll<HTMLElement>(
            '[data-testid="check-panel"] select, [data-testid="check-sound"], sneat-meeting-room-check .toggle:not(.primary)',
          ),
          (el) => {
            const cs = getComputedStyle(el);
            return {
              id: el.getAttribute('data-testid'),
              alpha: alpha(cs.backgroundColor),
              blur: (
                cs.backdropFilter ||
                cs.getPropertyValue('-webkit-backdrop-filter')
              ).includes('blur'),
              height: el.getBoundingClientRect().height,
            };
          },
        );
      });
      expect(quiet.length).toBe(5);
      for (const q of quiet) {
        expect(q.alpha, `${q.id} fill`).toBeLessThanOrEqual(0.3);
        expect(q.blur, `${q.id} blur`).toBe(true);
        expect(q.height, `${q.id} touch height`).toBeGreaterThanOrEqual(44);
      }
      await shot(page, `${w}x${h}-2-check-open`, theme);

      // Speaking: the bar moves.
      const widths: number[] = [];
      const talking = speak(page, 1500);
      for (let i = 0; i < 8; i++) {
        await page.waitForTimeout(140);
        widths.push(
          await page.evaluate(
            () =>
              document
                .querySelector('[data-testid="check-level"] .fill')
                ?.getBoundingClientRect().width ?? 0,
          ),
        );
        if (i === 3) await shot(page, `${w}x${h}-3-speaking`, theme);
      }
      await talking;
      expect(Math.max(...widths)).toBeGreaterThan(20);
      expect(new Set(widths.map(Math.round)).size).toBeGreaterThan(2);
      await expect(page.getByTestId('all-set')).toHaveText(
        'All set. Your camera and mic work.',
      );
      await expect(page.getByTestId('check-mic-state')).toHaveText('Working');
      // "All set" took no room of its own: Join is where it was.
      expect(await top(page, '[data-testid="entry"]')).toBe(joinTop);
      expect(await sideScroll(page)).toBeLessThanOrEqual(0);
      await shot(page, `${w}x${h}-4-all-set`, theme);

      // Muted and camera off: said, the picture dimmed, the call starts so.
      await page.getByTestId('check-mic-switch').click();
      await page.getByTestId('check-camera-switch').click();
      await expect(page.getByTestId('check-mic-off')).toHaveText(
        'You’ll join muted.',
      );
      await expect(page.getByTestId('check-camera-off')).toHaveText(
        'You’ll join with your camera off.',
      );
      await expect(page.getByTestId('preview-off')).toBeVisible();
      await expect(page.getByTestId('all-set')).toHaveText(
        'All set. Your camera and mic work. You’ll join muted, with your camera off.',
      );
      await shot(page, `${w}x${h}-5-muted-camera-off`, theme);
      await page.getByTestId('check-mic-switch').click();
      await page.getByTestId('check-camera-switch').click();

      await page.getByTestId('check-sound').click();
      await expect(page.getByTestId('check-sound')).toHaveText('Playing…');
      await shot(page, `${w}x${h}-6-test-sound`, theme);
      await expect(page.getByTestId('check-sound-hint')).toBeVisible();

      await page.getByTestId('entry').click();
      await page.waitForSelector('sneat-meeting-room[data-view="call"]');
      await expect(page.getByTestId('mic-toggle')).toContainText('Mute');
      await shot(page, `${w}x${h}-7-joined`, theme);
      await ctx.close();
      expect(errors).toEqual([]);
    });
  }

test('setup check during the countdown, and in German and Russian on a phone', async ({
  browser,
}) => {
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 1,
  });
  const page = await ctx.newPage();
  await page.goto('/check.html?opens=5');
  await expect(page.getByTestId('entry')).toBeDisabled();
  // Nothing to join yet: the check is the primary button.
  await expect(page.getByTestId('preview-toggle')).toHaveClass(/primary/);
  await shot(page, '390x844-8-countdown-invitation');
  await page.getByTestId('preview-toggle').click();
  await level(page, 0.3);
  await expect(page.getByTestId('all-set')).toBeVisible();
  await shot(page, '390x844-8-countdown');
  for (const lang of ['de', 'ru']) {
    await page.goto(`/check.html?lang=${lang}&one=1`);
    await shot(page, `390x844-9-${lang}-invitation`);
    await page.getByTestId('preview-toggle').click();
    await level(page, 0.3);
    await expect(page.getByTestId('all-set')).not.toBeEmpty();
    expect(await sideScroll(page)).toBeLessThanOrEqual(0);
    await shot(page, `390x844-9-${lang}-all-set`);
  }
  await ctx.close();
});

test('setup check: nothing heard suggests another microphone', async ({
  browser,
}) => {
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 1,
  });
  const page = await ctx.newPage();
  await page.goto('/check.html');
  await page.getByTestId('preview-toggle').click();
  await expect(page.getByTestId('check-mic-quiet')).toBeVisible({
    timeout: 12_000,
  });
  await shot(page, '390x844-10-no-sound-yet');
  await ctx.close();
});

test('setup check under reduced motion: nothing animates', async ({
  browser,
}) => {
  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    reducedMotion: 'reduce',
  });
  const page = await ctx.newPage();
  await page.goto('/check.html');
  await page.getByTestId('preview-toggle').click();
  await level(page, 0.3);
  await expect(page.getByTestId('all-set')).toBeVisible();
  const moving = await page.evaluate(() =>
    document
      .getAnimations()
      .filter((a) => a.playState === 'running')
      .map((a) => (a as CSSAnimation).animationName ?? 'transition'),
  );
  expect(moving).toEqual([]);
  const transitions = await page
    .locator('[data-testid="check-level"] .fill')
    .evaluate((n) => getComputedStyle(n).transitionDuration);
  expect(transitions).toBe('0s');
  await ctx.close();
});

test('setup check off (setupCheck false): the plain Check camera', async ({
  page,
}) => {
  await page.goto('/check.html?check=0');
  await expect(page.getByTestId('preview-toggle')).toHaveText('Check camera');
  await expect(page.getByTestId('check-invite')).toHaveCount(0);
});

test('setup check clip: invitation, press, level, All set, Join', async ({
  browser,
}) => {
  test.skip(!CLIP, 'MEETING_CHECK_CLIP not set');
  const dir = CLIP as string;
  mkdirSync(dir, { recursive: true });
  const ctx = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 1,
    recordVideo: { dir, size: { width: 1280, height: 800 } },
  });
  const page = await ctx.newPage();
  await page.goto('/check.html');
  await page.waitForTimeout(1500);
  await page.getByTestId('preview-toggle').hover();
  await page.waitForTimeout(500);
  await page.getByTestId('preview-toggle').click();
  await page.waitForTimeout(1200);
  await speak(page, 2600);
  await page.waitForTimeout(1600);
  await page.getByTestId('entry').hover();
  await page.waitForTimeout(500);
  await page.getByTestId('entry').click();
  await page.waitForSelector('sneat-meeting-room[data-view="call"]');
  await page.waitForTimeout(1500);
  const video = page.video();
  await ctx.close();
  const path = await video?.path();
  if (path) renameSync(path, join(dir, 'prejoin-check.webm'));
});
