import { expect, test, type Page } from '@playwright/test';

// Room UX audit F3: after this person answers No, the recording line says
// "Not recording." in a calm style, above their own answer ("You said no
// to…"), never "Waiting for
// everyone to agree." (as if recording could still start). A yes with
// others pending keeps the waiting line. Screen readers hear the line the
// screen shows, once (the room's one live region), and no "Recording" pill
// shows while nothing is captured. At a phone and a desktop, in EN, DE, RU.
// MEETING_F3_SHOTS=<dir> saves a screenshot of each.

const SIZES = [
  ['phone', 390, 844],
  ['desktop', 1280, 800],
] as const;

const SAID_NO = {
  en: 'Not recording.',
  de: 'Keine Aufnahme.',
  ru: 'Запись не идёт.',
} as const;
const MINE_NO = {
  en: "You said no to recording this group's calls.",
  de: 'Du hast die Aufnahme der Treffen dieser Gruppe abgelehnt.',
  ru: 'Вы отказались от записи встреч этой группы.',
} as const;
const WAITING = {
  en: 'Not recording. Waiting for everyone to agree.',
  de: 'Keine Aufnahme. Wir warten, bis alle zustimmen.',
  ru: 'Запись не идёт. Ждём согласия всех.',
} as const;

async function inCall(page: Page, query: string): Promise<void> {
  await page.goto(`./?present=3&${query}`);
  await page.waitForSelector('sneat-meeting-room .room');
  await page.click('[data-testid="entry"]');
  await page.waitForSelector('sneat-meeting-room[data-view="call"]');
  await page.evaluate(() =>
    (window as unknown as { __setPeople: (n: number) => void }).__setPeople(3),
  );
  await page.waitForTimeout(250);
}

const line = (page: Page) =>
  page.evaluate(() => {
    const el = document.querySelector('[data-testid="recording-line"]');
    const live = document.querySelectorAll('[aria-live]');
    return {
      text: el?.textContent?.trim() ?? '',
      mine:
        document
          .querySelector('[data-testid="recording-mine"]')
          ?.textContent?.trim() ?? '',
      calm: !!el?.classList.contains('calm'),
      weight: el ? getComputedStyle(el).fontWeight : '',
      inLive: !!el?.closest('[aria-live]'),
      lives: live.length,
      // The room's live region: one span per thing it says; the second is
      // the recording.
      spoken:
        live[0]?.querySelectorAll(':scope > span')[1]?.textContent?.trim() ??
        '',
      // How often the line's words are in the live region (once, no echo).
      echoes: el?.textContent?.trim()
        ? (live[0]?.textContent ?? '').split(el.textContent.trim()).length - 1
        : 0,
      pill: !!document.querySelector('[data-testid="recording"]'),
      page: document.body.innerText,
    };
  });

for (const lang of ['en', 'de', 'ru'] as const) {
  for (const [name, w, h] of SIZES) {
    test(`F3 ${lang} ${name}: after No, "Not recording." (calm) above the answer; a yes keeps "waiting"`, async ({
      browser,
    }) => {
      const ctx = await browser.newContext({
        viewport: { width: w, height: h },
      });
      const page = await ctx.newPage();
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(String(e)));

      // This person said no; recording is known off.
      await inCall(page, `cs=no&rec=waiting&lang=${lang}`);
      const no = await line(page);
      expect(no.text).toBe(SAID_NO[lang]);
      // Why, said once, by the answer's own line below.
      expect(no.mine).toBe(MINE_NO[lang]);
      expect(no.page).not.toContain(WAITING[lang]);
      expect(no.calm).toBe(true);
      expect(no.weight).toBe('400');
      expect(no.pill).toBe(false);
      // One live region, saying exactly the line; the line is not one.
      expect(no.inLive).toBe(false);
      expect(no.lives).toBe(1);
      expect(no.spoken).toBe(SAID_NO[lang]);
      expect(no.echoes).toBe(1);
      const shots = process.env['MEETING_F3_SHOTS'];
      if (shots)
        await page.screenshot({ path: `${shots}/said-no-${lang}-${name}.png` });

      // A yes with others pending: still waiting for everyone.
      await inCall(page, `cs=recording&rec=waiting&lang=${lang}`);
      const yes = await line(page);
      expect(yes.text).toBe(WAITING[lang]);
      expect(yes.calm).toBe(false);
      expect(yes.spoken).toBe(WAITING[lang]);
      expect(yes.pill).toBe(false);
      if (shots)
        await page.screenshot({ path: `${shots}/yes-${lang}-${name}.png` });

      // Recording despite the no (not saved yet): never an "off" line.
      await inCall(page, `cs=no&rec=recording&lang=${lang}`);
      const rec = await line(page);
      expect(rec.text).not.toBe(SAID_NO[lang]);
      expect(rec.text).not.toBe(WAITING[lang]);
      expect(rec.pill).toBe(true);
      if (shots)
        await page.screenshot({
          path: `${shots}/no-recording-${lang}-${name}.png`,
        });

      await ctx.close();
      expect(errors).toEqual([]);
    });
  }
}
