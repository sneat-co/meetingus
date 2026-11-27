import { expect, test, type Page } from '@playwright/test';

// Your own tile, drawn by the Daily adapter over the in-memory daily-js
// fake: only your camera's picture is mirrored (a self-view), never your
// initials or your name; and the people strip shows the same initials as
// the stage whenever the host knows your name.

const SHOTS = process.env['MEETING_OWN_TILE_SHOTS'];

async function join(page: Page, query: string): Promise<void> {
  await page.goto(`/endings.html${query}`);
  await page.click('[data-testid="entry"]');
  await page.waitForSelector('sneat-meeting-room[data-state="joined"]');
  await page.waitForTimeout(300);
}

/** The local tile's parts, as the browser lays them out. */
const mine = (page: Page) =>
  page.evaluate(() => {
    const box = document.querySelector<HTMLElement>(
      '.sneat-daily-tile[data-local="true"]',
    );
    if (!box) throw new Error('no local tile');
    const video = box.querySelector('video') as HTMLVideoElement;
    const [placeholder, , caption] = Array.from(box.children) as HTMLElement[];
    // Mirrored when it or anything around it up to the page is flipped.
    const flipped = (el: Element | null): boolean => {
      for (let n = el; n; n = n.parentElement) {
        const t = getComputedStyle(n).transform;
        if (t !== 'none' && new DOMMatrixReadOnly(t).a < 0) return true;
      }
      return false;
    };
    return {
      initials: placeholder.textContent,
      name: caption.textContent,
      videoShown: !video.hidden,
      videoMirrored: flipped(video),
      initialsMirrored: flipped(placeholder),
      nameMirrored: flipped(caption),
    };
  });

const chip = (page: Page) =>
  page.evaluate(() => {
    const b = document.querySelector(
      'sneat-meeting-room-people li:first-child button',
    );
    return {
      initials: b?.querySelector('.initials')?.textContent ?? null,
      name: b?.querySelector('.name')?.textContent ?? null,
    };
  });

test('own tile: only the camera picture is mirrored, never the initials or the name', async ({
  page,
}) => {
  await join(page, '?me=Sam%20Hughes');
  expect(await mine(page)).toEqual({
    initials: 'SH',
    name: 'Sam Hughes (You)',
    videoShown: true,
    videoMirrored: true,
    initialsMirrored: false,
    nameMirrored: false,
  });
  if (SHOTS) await page.screenshot({ path: `${SHOTS}-camera-on.png` });
  await page.click('[data-testid="camera-toggle"]');
  await expect.poll(async () => (await mine(page)).videoShown).toBe(false);
  expect(await mine(page)).toMatchObject({
    initials: 'SH',
    initialsMirrored: false,
    nameMirrored: false,
  });
  if (SHOTS) await page.screenshot({ path: `${SHOTS}-camera-off.png` });
});

test('own tile: the people strip shows the same initials as the stage when your name is known, and none when it is not', async ({
  page,
}) => {
  // "Mary Ann Smith": one rule on both, first and last word.
  await join(page, '?me=Mary%20Ann%20Smith');
  expect(await chip(page)).toEqual({ initials: 'MS', name: 'You' });
  expect(await mine(page)).toMatchObject({
    initials: 'MS',
    name: 'Mary Ann Smith (You)',
  });
  // The host's only name for you is "You": no initials on either.
  await join(page, '');
  expect(await chip(page)).toEqual({ initials: null, name: 'You' });
  expect(await mine(page)).toMatchObject({ initials: '', name: 'You' });
  if (SHOTS) await page.screenshot({ path: `${SHOTS}-no-name.png` });
});
