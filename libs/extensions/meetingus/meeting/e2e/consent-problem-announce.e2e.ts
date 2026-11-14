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
