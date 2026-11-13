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
    text: 'This call was opened in another window or device.',
    buttons: ['rejoin-here:Rejoin here', BACK],
    note: 'Your other connection stays connected.',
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

test('call ending: "Rejoin here" goes back through the entry and joins here', async ({
  page,
}) => {
  await page.goto('/endings.html');
  await page.click('[data-testid="entry"]');
  await page.waitForSelector('sneat-meeting-room[data-state="joined"]');
  await page.evaluate(() =>
    (window as unknown as { __end: (n: string) => void }).__end('displaced'),
  );
  await ended(page);
  await page.click('[data-kind="rejoin-here"]');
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

const roomEnters = async (p: Page) =>
  (
    await p.evaluate(
      () => (window as unknown as { __events: string[] }).__events,
    )
  ).filter((e) => e.startsWith('room_enter:'));

async function shots(p: Page, name: string) {
  if (!SHOTS) return;
  await p.setViewportSize({ width: 1280, height: 720 });
  await p.screenshot({ path: `${SHOTS}/${name}-desktop.png`, fullPage: true });
  await p.setViewportSize({ width: 390, height: 844 });
  await p.waitForTimeout(200);
  await p.screenshot({ path: `${SHOTS}/${name}-390.png`, fullPage: true });
}

test('entry: checking your other devices: says so with the busy Join, asks again by itself with a new request, and joins', async ({
  page,
}) => {
  await page.goto('/endings.html?enter=checking&retry=2');
  await page.click('[data-testid="entry"]');
  const wait = page.locator('[data-testid="entry-wait"]');
  await expect(wait).toContainText('Checking your other devices…');
  await expect(
    page.locator('[data-testid="entry"] sneat-meeting-spinner'),
  ).toBeVisible();
  await page.waitForSelector('sneat-meeting-room[data-state="joined"]');
  const asked = await roomEnters(page);
  expect(asked).toHaveLength(2);
  expect(new Set(asked).size).toBe(2);
});

test('entry: checking your other devices (for the screenshots)', async ({
  page,
}) => {
  await page.goto('/endings.html?enter=checking&retry=45');
  await page.click('[data-testid="entry"]');
  await expect(page.locator('[data-testid="entry-wait"]')).toContainText(
    'Checking your other devices…',
  );
  await shots(page, 'entry-checking-devices');
  // Cancel stops the waiting: no further request.
  await page.click('[data-testid="cancel"]');
  await page.waitForTimeout(300);
  expect(await roomEnters(page)).toHaveLength(1);
  await expect(page.locator('[data-testid="entry"]')).toBeEnabled();
});

test("entry: still checking past the device check's life: says it could not check, with Try again", async ({
  page,
}) => {
  test.setTimeout(30000);
  // The check's life shortened to 3 s; answers 1 s apart (+10 %).
  await page.goto('/endings.html?enter=checking&checks=9&retry=1&checkms=3000');
  await page.click('[data-testid="entry"]');
  await expect(page.locator('[data-testid="status"]')).toContainText(
    "We couldn't check your entry.",
    { timeout: 15000 },
  );
  // Asked at about 0, 1.1, 2.2 and 3.3 s: the answer after 3 s ends it.
  const asked = await roomEnters(page);
  expect(asked.length).toBeGreaterThanOrEqual(3);
  expect(asked.length).toBeLessThanOrEqual(4);
  expect((await shown(page)).buttons).toContain('retry:Try again');
});

for (const [query, text, name] of [
  [
    '&devices=2',
    "You're already in this call on 2 devices. Leave the call on one of them to join here.",
    'entry-too-many-devices',
  ],
  [
    '',
    "You're already in this call on your other devices. Leave the call on one of them to join here.",
    'entry-too-many-devices-no-count',
  ],
] as const) {
  test(`entry: too many devices${query ? ' (host limit 2)' : ' (no count)'}: says so, Back to session first, Try again second`, async ({
    page,
  }) => {
    await page.goto(`/endings.html?enter=too-many${query}`);
    await page.click('[data-testid="entry"]');
    await ended(page);
    expect(await shown(page)).toEqual({
      text,
      buttons: [BACK, 'retry:Try again'],
    });
    await shots(page, name);
  });
}
