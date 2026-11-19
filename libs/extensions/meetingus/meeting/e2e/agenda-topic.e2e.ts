// A running agenda item (topic) beside the call: its title, its countdown and
// the next item, never "The session has ended", at desktop and phone widths.
// MEETING_AGENDA_SHOTS=<dir> also writes screenshots there.
import { expect, test } from '@playwright/test';

const SHOTS = process.env['MEETING_AGENDA_SHOTS'];

for (const lang of ['en', 'de', 'ru'] as const) {
  for (const [w, h] of [
    [1280, 800],
    [390, 844],
  ] as const) {
    test(`agenda topic ${lang} ${w}x${h}`, async ({ browser }) => {
      const ctx = await browser.newContext({
        viewport: { width: w, height: h },
      });
      const page = await ctx.newPage();
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(String(e)));
      await page.goto(`./?present=3&cs=series&ag=topic&lang=${lang}`);
      await page.click('[data-testid="entry"]');
      await page.waitForSelector('sneat-meeting-room[data-view="call"]');
      await page.waitForSelector('sneat-meeting-agenda[data-kind="topic"]');
      const summary = page.getByTestId('agenda-summary');
      await expect(summary).toContainText('Hiring');
      await expect(summary).toContainText('4:00');
      await expect(summary).toContainText('Any other business');
      const agenda = page.locator('sneat-meeting-agenda');
      await expect(agenda).not.toContainText(
        {
          en: 'The session has ended',
          de: 'Die Sitzung ist beendet',
          ru: 'Встреча закончилась',
        }[lang],
      );
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth,
      );
      expect(overflow, 'horizontal scroll').toBe(false);
      if (SHOTS) {
        if (w < 600) await summary.click();
        await page.waitForTimeout(200);
        await page.screenshot({
          path: `${SHOTS}/agenda-topic-${lang}-${w}.png`,
          fullPage: true,
        });
      }
      await ctx.close();
      expect(errors, 'page errors').toEqual([]);
    });
  }
}
