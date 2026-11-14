import { expect, test, type Page } from '@playwright/test';

// The consent "can't be shown" line is announced once and only once: it is
// its own `role="status"`, and the room's live region (data-testid "live")
// leaves it out, whatever the call records. Counted over every live region
// on the page (`aria-live`, `role="status"`, `role="alert"`, `role="log"`).

const join = async (p: Page) => {
  await p.click('[data-testid="entry"]');
  await p.waitForSelector('sneat-meeting-room[data-view="call"]');
  await p.evaluate(() =>
    (window as unknown as { __setPeople: (n: number) => void }).__setPeople(5),
  );
  await p.waitForTimeout(200);
};

/** How many live regions say `text`, and which. */
const regionsSaying = (p: Page, text: string) =>
  p.evaluate((t) => {
    const sel =
      '[aria-live]:not([aria-live="off"]), [role="status"], [role="alert"], [role="log"]';
    const all = [...document.querySelectorAll<HTMLElement>(sel)];
    // A region inside another region is announced by the outer one.
    const outer = all.filter(
      (el) => !all.some((o) => o !== el && o.contains(el)),
    );
    return outer
      .filter((el) => (el.textContent ?? '').includes(t))
      .map((el) => el.dataset['testid'] ?? el.tagName.toLowerCase());
  }, text);

for (const [cs, rec] of [
  ['unverified', 'off'],
  ['unverified', 'recording'],
  ['unverified', 'unknown'],
  ['mismatch', 'off'],
  ['mismatch', 'recording'],
] as const) {
  test(`consent problem line ${cs} ${rec}: its own status, said once`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`./?present=3&cs=${cs}&rec=${rec}&ag=turn&lang=en`);
    await page.waitForSelector('sneat-meeting-room .room');
    await join(page);
    const line = page.getByTestId('consent-problem');
    await expect(line).toBeVisible();
    await expect(line).toHaveAttribute('role', 'status');
    const words = ((await line.textContent()) ?? '').trim();
    expect(words).not.toBe('');
    expect(await regionsSaying(page, words)).toEqual(['consent-problem']);
    await expect(page.getByTestId('live')).not.toContainText(words);
  });
}

// F5 (#3584 review): a live region that appears already filled is not
// announced by every screen reader (NVDA in particular; WCAG ARIA22). So
// the problem line must be in the page — rendered, in the accessibility
// tree, empty — before its words arrive. Recorded as a sequence from the
// first paint on, not read off the final DOM.
const recordStatusLines = () => {
  type Log = { text: string; rendered: boolean }[];
  const logs = new Map<Element, Log>();
  (window as unknown as { __statusLogs: () => Log[] }).__statusLogs = () => [
    ...logs.values(),
  ];
  const look = () => {
    for (const el of document.querySelectorAll('[data-status="problem"]')) {
      const text = (el.textContent ?? '').trim();
      const log = logs.get(el);
      if (!log) {
        logs.set(el, [
          { text, rendered: (el as HTMLElement).checkVisibility() },
        ]);
      } else if (log[log.length - 1].text !== text) {
        log.push({ text, rendered: (el as HTMLElement).checkVisibility() });
      }
    }
  };
  new MutationObserver(look).observe(document, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
  });
};

for (const [cs, rec] of [
  ['unverified', 'off'],
  ['unverified', 'recording'],
  ['mismatch', 'off'],
] as const) {
  test(`consent problem line ${cs} ${rec}: rendered empty first, then filled (the same element)`, async ({
    page,
  }) => {
    await page.addInitScript(recordStatusLines);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`./?present=3&cs=${cs}&rec=${rec}&ag=turn&lang=en`);
    await page.waitForSelector('sneat-meeting-room .room');
    await join(page);
    const line = page.getByTestId('consent-problem');
    await expect(line).toBeVisible();
    const words = ((await line.textContent()) ?? '').trim();
    const logs = await page.evaluate(() =>
      (
        window as unknown as {
          __statusLogs: () => { text: string; rendered: boolean }[][];
        }
      ).__statusLogs(),
    );
    // Each problem line the page ever had was empty and rendered when it
    // appeared; the one on screen then got the words.
    expect(logs.length).toBeGreaterThan(0);
    for (const log of logs) {
      expect(log[0]).toEqual({ text: '', rendered: true });
    }
    expect(
      logs.some((log) => log.some((s) => s.text === words && s.rendered)),
    ).toBe(true);
  });
}
