import { expect, test } from '@playwright/test';

// The manual Daily qualification page (harness/qualify.html) stays usable:
// it renders the real room with the real DailyRoomAdapter, and nothing of
// daily-js is fetched (no module, no Daily host) before the person presses
// Start, Join or Check camera. No credentials and no network to Daily are
// needed: nothing is pressed here.
test('qualification page renders the room and loads no daily-js before a press', async ({
  page,
}) => {
  const requests: string[] = [];
  page.on('request', (r) => requests.push(r.url()));
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto('/qualify.html?room=https://example.daily.co/room-name');
  await expect(page.locator('[data-testid="entry"]')).toBeVisible();
  await expect(page.locator('[data-testid="preview-toggle"]')).toBeVisible();
  await expect(page.locator('[data-testid="q-facts"]')).toContainText(
    'Room URL accepted',
  );
  await expect(page.locator('[data-testid="q-log"]')).toContainText(
    'adapter created (no call object yet)',
  );
  await page.fill('[data-testid="q-token"]', 'not-a-real-token');
  await expect(page.locator('[data-testid="q-facts"]')).toContainText(
    'not a JWT',
  );
  await page.waitForTimeout(500);
  const daily = requests.filter((u) => {
    const url = new URL(u);
    return (
      /(^|\.)daily\.co$/.test(url.hostname) || /daily-co/.test(url.pathname)
    );
  });
  expect(daily).toEqual([]);
  expect(await page.content()).not.toContain('not-a-real-token');
  expect(errors).toEqual([]);
});
