import { expect, test, type Page } from '@playwright/test';

// The peek of Mute and Stop video in a real browser (jsdom cannot animate):
// a mouse hover flips the icon once to the other state's and back, and the
// button never moves or changes its words; it always comes to rest on the
// true icon, also after a press mid-flip. Over the in-memory daily-js fake.

async function join(page: Page): Promise<void> {
  await page.goto('/endings.html?me=Sam%20Hughes');
  await page.click('[data-testid="entry"]');
  await page.waitForSelector('sneat-meeting-room[data-state="joined"]');
  await page.waitForTimeout(300);
}

/** The button as laid out, its words, its true icon and whether it peeks. */
const look = (page: Page, id: string) =>
  page.evaluate((id) => {
    const b = document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    if (!b) throw new Error(`no ${id}`);
    const r = b.getBoundingClientRect();
    return {
      box: [r.x, r.y, r.width, r.height].map(Math.round),
      words: b.querySelector('.labels')?.textContent?.trim(),
      icon: b.querySelector('use')?.getAttribute('href'),
      peek: b.classList.contains('peek'),
      turned:
        getComputedStyle(b.querySelector('.flip') as Element).transform !==
        'none',
    };
  }, id);

const away = (page: Page) => page.mouse.move(2, 2);

for (const [id, on, off] of [
  ['mic-toggle', '#smr-mic', '#smr-mic-off'],
  ['camera-toggle', '#smr-cam', '#smr-cam-off'],
] as const) {
  test(`${id}: a hover peeks once and settles on the true icon, in both states, without moving`, async ({
    page,
  }) => {
    await join(page);
    for (const icon of [on, off]) {
      await away(page);
      const before = await look(page, id);
      expect(before).toMatchObject({ icon, peek: false, turned: false });
      await page.hover(`[data-testid="${id}"]`);
      await page.waitForTimeout(220);
      const mid = await look(page, id);
      expect(mid).toMatchObject({ icon, peek: true, turned: true });
      expect(mid.box).toEqual(before.box);
      expect(mid.words).toBe(before.words);
      await page.waitForTimeout(800);
      expect(await look(page, id)).toEqual(before);
      // To the other state for the next round (and a press mid-peek below).
      await away(page);
      await page.hover(`[data-testid="${id}"]`);
      await page.waitForTimeout(150);
      await page.click(`[data-testid="${id}"]`);
      await page.waitForTimeout(50);
      const pressed = await look(page, id);
      expect(pressed.icon).toBe(icon === on ? off : on);
      expect(pressed.peek).toBe(false);
      expect(pressed.box).toEqual(before.box);
    }
  });
}

test('no peek under reduced motion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await join(page);
  await away(page);
  await page.hover('[data-testid="mic-toggle"]');
  await page.waitForTimeout(150);
  expect(await look(page, 'mic-toggle')).toMatchObject({
    peek: false,
    turned: false,
  });
});
