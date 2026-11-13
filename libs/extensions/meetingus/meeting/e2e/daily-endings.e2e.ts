import { expect, test, type Page } from '@playwright/test';

// How each ending of a call reads, in a real browser: the real room and the
// real DailyRoomAdapter over the daily-js fake, which sends exactly what
// real Daily sent (harness/endings.html). Each case checks the words, the
// buttons and what the room told the host.
// MEETING_ENDINGS_SHOTS=<dir> also saves each state at desktop and 390 px.

interface ICase {
  readonly name: string;
  /** The host's answer to "why did the call end?" (`explain=`). */
  readonly explain?: string;
  /** Daily's error in the call, after joining. */
  readonly end?: string;
  /** Daily's error at join, and how many joins get it. */
  readonly atJoin?: readonly [string, number];
  readonly text: string;
  readonly buttons: readonly string[];
  /** The line under the first button. */
  readonly note?: string;
  readonly events: readonly string[];
}

const BACK = 'back:Back to session';

const CASES: readonly ICase[] = [
  {
    name: 'displaced',
    end: 'displaced',
    text: "You're connected on another device.",
    buttons: ['use-here:Use this device instead', BACK],
    note: 'This disconnects your other device.',
    events: ['entered', 'exited:displaced'],
  },
  {
    name: 'ejected-no-answer',
    end: 'ejected',
    text: "You're no longer in the call.",
    buttons: [BACK, 'retry:Try again'],
    events: ['entered', 'exited:ended-for-you'],
  },
  {
    name: 'ejected-host-removed',
    explain: 'removed',
    end: 'ejected',
    text: 'You were removed from this call.',
    buttons: [BACK],
    events: ['entered', 'exited:removed'],
  },
  {
    name: 'ejected-host-ended',
    explain: 'ended',
    end: 'ejected',
    text: 'The call has ended.',
    buttons: [BACK],
    events: ['entered', 'exited:ended'],
  },
  {
    name: 'room-deleted',
    end: 'roomDeleted',
    text: 'The call has ended.',
    buttons: [BACK],
    events: ['entered', 'exited:ended'],
  },
  {
    name: 'room-full',
    atJoin: ['full', 1],
    text: 'This call is full.',
    buttons: ['retry:Try again', BACK],
    events: ['failed:room-full'],
  },
  {
    name: 'entry-expired',
    atJoin: ['tokenExpired', 2],
    text: 'Your entry has expired.',
    buttons: ['retry:Try again', BACK],
    events: ['failed:entry-expired'],
  },
  {
    name: 'banned-at-join',
    atJoin: ['ejected', 1],
    text: "You can't enter right now.",
    buttons: [BACK],
    events: ['failed:entry-refused'],
  },
];

const SHOTS = process.env['MEETING_ENDINGS_SHOTS'];

const ended = (p: Page) =>
  p.waitForSelector('sneat-meeting-room[data-view="ended"]');

async function shown(p: Page) {
  const text = ((await p.locator('[data-testid="status"]').textContent()) ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  const buttons = await p
    .locator('sneat-meeting-room-actions button')
    .evaluateAll((list) =>
      list.map(
        (b) => `${b.getAttribute('data-kind')}:${b.textContent?.trim()}`,
      ),
    );
  return { text, buttons };
}

for (const c of CASES) {
  test(`call ending: ${c.name}`, async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(`/endings.html${c.explain ? `?explain=${c.explain}` : ''}`);
    await page.waitForSelector('[data-testid="entry"]');
    if (c.atJoin) {
      await page.evaluate(
        ([name, times]) =>
          (
            window as unknown as {
              __nextJoin: (n: string, t: number) => void;
            }
          ).__nextJoin(name as string, times as number),
        c.atJoin,
      );
    }
    await page.click('[data-testid="entry"]');
    if (c.end) {
      await page.waitForSelector('sneat-meeting-room[data-state="joined"]');
      await page.waitForTimeout(300);
      await page.evaluate(
        (name) =>
          (window as unknown as { __end: (n: string) => void }).__end(name),
        c.end,
      );
    }
    await ended(page);
    await page.waitForTimeout(150);
    expect(await shown(page)).toEqual({ text: c.text, buttons: c.buttons });
    const note = page.locator('[data-testid="button-note"]');
    if (c.note) {
      await expect(note).toHaveText(c.note);
      // Under its button, not beside it.
      const [b, n] = await Promise.all([
        page.locator('sneat-meeting-room-actions button').first().boundingBox(),
        note.boundingBox(),
      ]);
      expect(n?.y ?? 0).toBeGreaterThanOrEqual((b?.y ?? 0) + (b?.height ?? 1));
    } else {
      await expect(note).toHaveCount(0);
    }
    expect(
      await page.evaluate(
        () => (window as unknown as { __events: string[] }).__events,
      ),
    ).toEqual(c.events);
    // The keyboard is on the notice, so it is read first.
    await expect(page.locator('.notice')).toBeFocused();
    if (SHOTS) {
      await page.screenshot({
        path: `${SHOTS}/${c.name}-desktop.png`,
        fullPage: true,
      });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForTimeout(200);
      await page.screenshot({
        path: `${SHOTS}/${c.name}-390.png`,
        fullPage: true,
      });
    }
    expect(errors).toEqual([]);
  });
}

test('call ending: "Use this device instead" goes back through the entry and joins here', async ({
  page,
}) => {
  await page.goto('/endings.html');
  await page.click('[data-testid="entry"]');
  await page.waitForSelector('sneat-meeting-room[data-state="joined"]');
  await page.evaluate(() =>
    (window as unknown as { __end: (n: string) => void }).__end('displaced'),
  );
  await ended(page);
  await page.click('[data-kind="use-here"]');
  await page.waitForSelector('sneat-meeting-room[data-state="joined"]');
});

test('call ending: the host is slow to answer: a spinner and Back meanwhile', async ({
  page,
}) => {
  await page.goto('/endings.html?explain=hang');
  await page.click('[data-testid="entry"]');
  await page.waitForSelector('sneat-meeting-room[data-state="joined"]');
  await page.evaluate(() =>
    (window as unknown as { __end: (n: string) => void }).__end('ejected'),
  );
  await ended(page);
  expect(await shown(page)).toEqual({
    text: "You're no longer in the call.",
    buttons: [BACK],
  });
  await expect(
    page.locator('[data-testid="status"] sneat-meeting-spinner'),
  ).toBeVisible();
  if (SHOTS) {
    await page.screenshot({
      path: `${SHOTS}/ejected-asking-host-desktop.png`,
      fullPage: true,
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({
      path: `${SHOTS}/ejected-asking-host-390.png`,
      fullPage: true,
    });
  }
  // The room stops waiting after MEETING_EXPLAIN_ENDING_TIMEOUT_MS (4 s).
  await expect(page.locator('[data-kind="retry"]')).toBeVisible({
    timeout: 8000,
  });
});
