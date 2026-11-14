import { expect, test } from '@playwright/test';

// The recording pill over the stage is a button ("Change my answer") only
// 24 px tall. Its hit area reaches past it, so a thumb finds it: at least
// 44 px tall and 44 px wide, and nothing over the stage covers that area.

for (const [w, h, fill] of [
  [390, 844, true],
  [1280, 800, false],
] as const) {
  test(`recording pill ${w}x${h}: a 44 px touch target`, async ({
    browser,
  }) => {
    const ctx = await browser.newContext({
      viewport: { width: w, height: h },
      deviceScaleFactor: 1,
    });
    const page = await ctx.newPage();
    await page.goto(
      `./?cs=recording&present=2&pnames=Maria,Daniel${fill ? '&fill=1' : ''}`,
    );
    await page.click('[data-testid="entry"]');
    await page.waitForSelector('sneat-meeting-room[data-view="call"]');
    await page.waitForTimeout(400);
    const pill = page.locator('button[data-testid="recording"]');
    await expect(pill).toBeVisible();
    const target = await pill.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const hits = (x: number, y: number) => {
        const t = document.elementFromPoint(x, y);
        return !!t && (t === el || el.contains(t));
      };
      // Walk out from the middle, one pixel at a time, while it still hits.
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      const reach = (dx: number, dy: number) => {
        let n = 0;
        while (n < 60 && hits(cx + dx * (n + 1), cy + dy * (n + 1))) n++;
        return n;
      };
      return {
        height: reach(0, -1) + reach(0, 1) + 1,
        width: reach(-1, 0) + reach(1, 0) + 1,
        box: r.height,
      };
    });
    expect(target.box).toBeLessThan(44);
    expect(target.height).toBeGreaterThanOrEqual(44);
    expect(target.width).toBeGreaterThanOrEqual(44);
    await ctx.close();
  });
}
