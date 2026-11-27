import { expect, test, type Page } from '@playwright/test';

// The recording-consent prompt's layout guarantee, measured in a browser.
//
// Never a "yes" without its "no", and never an answer without the
// disclosure: at every size, in each language and theme, the prompt is
// either
// - beside the video (a wide call's column, a wide invitation fitted to the
//   window): every answer, "Decide later", the reassurance and the privacy
//   link in view together and unclipped, the page unscrolled, only the text
//   scrolling (one hint when it does, none when not) with >= 3 lines above
//   the hint, side-by-side answers one size and one row, Exit and Mute in
//   view, nothing over the controls; or
// - in the page's flow (phones, short or zoomed windows): the whole text in
//   the document before the answers, nothing clipped or overlapping, no
//   answer pinned over the text, the prompt under the controls;
// and in both, no answer is in the viewport while no line of the
// disclosure is. "No" looks like "Yes" (fill, border, weight, size).
//
// Never vacuous: each state names what the element must show (the prompt
// with at least two answers and its text, the chip, the "can't be shown"
// line, or a notice alone), asserted at every size.
//
// CI runs a subset (every state in EN at 5 sizes down to 640x360, DE/RU at
// 1024x576 and 800x450, EN dark at two), each page resized through its
// sizes and back, so a prompt returns beside the video when the window
// grows again.
// MEETING_LAYOUT_FULL=1: every size x EN/DE/RU x light, dark, a toolbar.

type Size = readonly [number, number];
type Step = (p: Page) => Promise<void>;

const click = (p: Page, id: string) => p.click(`[data-testid="${id}"]`);
const join =
  (n = 5): Step =>
  async (p) => {
    await click(p, 'entry');
    await p.waitForSelector('sneat-meeting-room[data-view="call"]');
    await p.evaluate(
      (k) =>
        (window as unknown as { __setPeople: (n: number) => void }).__setPeople(
          k,
        ),
      n,
    );
    await p.waitForTimeout(200);
  };
const none: Step = async () => undefined;
const then =
  (first: Step, id: string): Step =>
  async (p) => {
    await first(p);
    await click(p, id);
    await p.waitForTimeout(150);
    await p.evaluate(() => scrollTo(0, 0));
  };

/**
 * What the consent element must show: the prompt (with at least two
 * answers and its text), the "Decide later" chip, the "can't be shown"
 * line, or a notice alone (`data-shows` absent).
 */
type Shows = 'prompt' | 'chip' | 'problem' | 'notice';

/** Every state the consent element shows something in: [name, query, steps, what it shows]. */
const STATES: readonly [string, string, Step, Shows][] = [
  ['series-prejoin', 'present=3&pnames=Maria,Daniel&cs=series', none, 'prompt'],
  ['series-in-call', 'present=3&cs=series&ag=turn', join(), 'prompt'],
  [
    'decide-later-chip',
    'present=3&cs=series&ag=turn',
    then(join(), 'consent-later'),
    'chip',
  ],
  ['single-call', 'present=3&cs=single', join(), 'prompt'],
  [
    'one-to-one-series',
    'present=1&pnames=Maria&cs=series121',
    join(2),
    'prompt',
  ],
  [
    'one-to-one-call-prejoin',
    'present=1&pnames=Maria&cs=single121',
    none,
    'prompt',
  ],
  [
    'pill-opens-change',
    'present=3&cs=recording&ag=turn',
    then(join(), 'recording'),
    'prompt',
  ],
  [
    'change-after-no',
    'present=3&cs=no&ag=turn',
    then(join(), 'consent-change'),
    'prompt',
  ],
  ['change-answer', 'present=3&cs=change&ag=turn', join(), 'prompt'],
  ['wording-mismatch', 'present=3&cs=mismatch', none, 'problem'],
  ['missing-fact', 'present=3&cs=facts', none, 'problem'],
  ['unverified', 'present=3&cs=unverified', none, 'problem'],
  // A yes refused because the request changed: the notice in the prompt's foot.
  [
    'refused-changed',
    'present=3&cs=series&ag=turn&notice=changed',
    join(),
    'prompt',
  ],
  // A withdrawal being retried, no prompt open: the notice alone
  // ("Recording stops as soon as this is saved").
  [
    'withdrawal-retrying',
    'present=3&cs=recording&ag=turn&notice=retrying_withdrawal',
    join(),
    'notice',
  ],
  // A yes in force beside a request that cannot be shown: taken back.
  [
    'yes-unverified-change',
    'present=3&cs=yesunverified&ag=turn',
    then(join(), 'consent-change'),
    'prompt',
  ],
  // Joined while recording: asked, the pill on.
  ['asked-while-recording', 'present=3&cs=askedrec&ag=turn', join(), 'prompt'],
  // A "no" being retried before anything records: "Recording stays off".
  ['no-retrying', 'present=3&cs=no&ag=turn&notice=retrying', join(), 'notice'],
];

const WIDE: Size[] = [
  [1280, 720],
  [1280, 800],
  [1366, 768],
  [1440, 900],
  [1920, 1080],
];
const SHORT: Size[] = [
  [1280, 600],
  [1152, 648],
  [1024, 576],
  [960, 540],
  [800, 450],
  [640, 360],
];
const PHONE: Size[] = [
  [390, 600],
  [390, 844],
];

interface Run {
  readonly lang: 'en' | 'de' | 'ru';
  readonly variant: '' | 'dark' | 'toolbar';
  readonly sizes: readonly Size[];
}
const back = (s: readonly Size[]) => [...s, s[0]];
const RUNS: readonly Run[] = process.env['MEETING_LAYOUT_FULL']
  ? (['en', 'de', 'ru'] as const).flatMap((lang) =>
      (['', 'dark', 'toolbar'] as const).map((variant) => ({
        lang,
        variant,
        sizes: back([...WIDE, ...SHORT, ...PHONE]),
      })),
    )
  : [
      {
        lang: 'en',
        variant: '',
        sizes: back([
          [1280, 720],
          [1024, 576],
          [960, 540],
          [800, 450],
          [640, 360],
        ]),
      },
      {
        lang: 'de',
        variant: '',
        sizes: back([
          [1024, 576],
          [800, 450],
        ]),
      },
      {
        lang: 'ru',
        variant: '',
        sizes: back([
          [1024, 576],
          [800, 450],
        ]),
      },
      {
        lang: 'en',
        variant: 'dark',
        sizes: [
          [1280, 720],
          [800, 450],
        ],
      },
    ];

/** Measured in the page: the failed assertions, by name ('' passes). */
function check(want: Shows): Record<string, string> {
  const q = <T extends Element = HTMLElement>(
    s: string,
    root: ParentNode = document,
  ) => root.querySelector<T & HTMLElement>(s);
  const R = (el: Element) => el.getBoundingClientRect();
  const px = Math.round;
  const inView = (b: DOMRect) =>
    b.height > 0 &&
    b.top >= -0.5 &&
    b.left >= -0.5 &&
    b.bottom <= innerHeight + 0.5 &&
    b.right <= innerWidth + 0.5;
  const meets = (b: DOMRect) =>
    b.bottom > 0.5 && b.top < innerHeight - 0.5 && b.height > 0;
  /** Inside every ancestor that clips (and, unless `doc`, the viewport). */
  const seen = (el: Element | null, what: string, doc = false): string => {
    if (!el) return `${what} missing`;
    const b = R(el);
    if (!doc && !inView(b))
      return `${what} out of view ${px(b.top)}..${px(b.bottom)}/${innerHeight}`;
    if (doc && b.height <= 0) return `${what} has no height`;
    for (
      let a = el.parentElement;
      a && a !== document.documentElement;
      a = a.parentElement
    ) {
      const cs = getComputedStyle(a);
      if (cs.overflowX === 'visible' && cs.overflowY === 'visible') continue;
      const c = R(a);
      if (
        b.top < c.top - 0.5 ||
        b.bottom > c.bottom + 0.5 ||
        b.left < c.left - 0.5 ||
        b.right > c.right + 0.5
      )
        return `${what} clipped by ${a.tagName.toLowerCase()}.${[...a.classList].join('.')}`;
    }
    return '';
  };
  const over = (a: DOMRect, b: DOMRect) =>
    a.left < b.right - 1 &&
    b.left < a.right - 1 &&
    a.top < b.bottom - 1 &&
    b.top < a.bottom - 1;
  const out: Record<string, string> = {};
  const call = !!q('sneat-meeting-room[data-view="call"]');
  const wide = innerWidth > 600;
  const host = q('sneat-meeting-consent');
  const flow = !!host?.hasAttribute('data-flow');
  const sec = host ? q('section', host) : null;
  // Never vacuous: the element shows what this state must show.
  const shows = host?.getAttribute('data-shows') ?? '';
  out['shows'] = !host
    ? 'no consent element'
    : host.hidden || host.hasAttribute('data-empty')
      ? 'the consent element is hidden'
      : shows !== (want === 'notice' ? '' : want)
        ? `shows "${shows}", not "${want}"`
        : '';
  const visible = (el: Element | null) =>
    !!el && R(el).height > 0 && !!el.textContent?.trim();
  if (want === 'prompt' && !sec) out['prompt'] = 'no prompt';
  if (want === 'chip' && !visible(q('[data-testid="consent-reopen"]'))) {
    out['chip'] = 'no chip';
  }
  if (want === 'problem' && !visible(q('[data-testid="consent-problem"]'))) {
    out['problem'] = 'no problem line';
  }
  if (want === 'notice') {
    const n = q('[data-testid="consent-notice"]');
    out['notice'] = visible(n) ? seen(n, 'notice') : 'no notice';
    // Wide, it lies over the video: on its own backdrop, never bare.
    if (call && wide && host && !flow) {
      out['noticeBackdrop'] =
        getComputedStyle(host).backgroundColor === 'rgba(0, 0, 0, 0)'
          ? 'a notice over the video without a backdrop'
          : '';
    }
  }
  const ctl = q('sneat-meeting-room-controls');
  // Exit and Mute in view (the room's promise above its 220 px stage
  // floor: a window under ~460 px less a toolbar cannot hold both).
  // NOTE: skipped when the stage is 221 px or less (at its floor): there
  // the room makes no such promise, so a state that squeezes the stage to
  // its floor is not checked here. Tests that must hold Exit and Mute at
  // any stage height check them on their own (see the in-call problem line).
  const stage = q('sneat-meeting-room .stage');
  if (call && (!stage || R(stage).height > 221)) {
    out['exit'] = seen(q('[data-testid="exit"]'), 'exit');
    out['mute'] = seen(q('[data-testid="mic-toggle"]'), 'mute');
  }
  if (!sec) {
    // The chip or a problem line: never over the controls.
    // The first line with words (the empty status lines are always there).
    const shown =
      host && !host.hidden && !host.hasAttribute('data-empty')
        ? ([...host.children].find((c) => c.textContent?.trim()) ?? host)
        : null;
    if (call && ctl && shown)
      out['overControls'] = over(R(shown), R(ctl))
        ? 'consent over the controls'
        : '';
    return out;
  }
  const btns = [...sec.querySelectorAll<HTMLButtonElement>('.choices button')];
  const text = q('[data-testid="consent-text"]', sec);
  if (!text) return { ...out, text: 'no text' };
  const answers = btns.filter((b) => !b.classList.contains('quiet'));
  out['answers'] =
    answers.length >= 2 ? '' : `${answers.length} answers (at least 2)`;
  out['textEmpty'] = text.textContent?.trim() ? '' : 'the text is empty';
  out['disabled'] = btns.some((b) => b.disabled) ? 'a choice is disabled' : '';
  out['order'] =
    btns.length &&
    !(text.compareDocumentPosition(btns[0]) & Node.DOCUMENT_POSITION_FOLLOWING)
      ? 'choices before the text'
      : '';
  // "No" is a "Yes": the same fill, border, weight and height.
  const look = (b: Element) => {
    const s = getComputedStyle(b),
      c = getComputedStyle(b.querySelector('.c') ?? b);
    return [
      s.backgroundColor,
      s.borderTopColor,
      s.borderTopWidth,
      s.borderTopStyle,
      c.fontWeight,
      c.fontSize,
      s.opacity,
    ].join(' ');
  };
  out['look'] = answers.every((b) => look(b) === look(answers[0]))
    ? ''
    : `answers differ: ${answers.map(look).join(' | ')}`;
  const line =
    parseFloat(
      getComputedStyle(q('li', sec) ?? q('.body', sec) ?? text).lineHeight,
    ) || 20;
  // Never an answer in view with none of the disclosure.
  const lines = () => {
    const t = R(text);
    return (Math.min(t.bottom, innerHeight) - Math.max(t.top, 0)) / line;
  };
  const noText = () =>
    btns.some((b) => meets(R(b))) && lines() < 1
      ? `an answer in view, ${lines().toFixed(1)} lines of text`
      : '';
  out['answerWithoutText'] = noText();
  const hints = [...sec.querySelectorAll('.more')].filter(
    (h) => R(h).height > 0,
  );
  const overflows = text.scrollHeight - text.clientHeight > 8;
  if (flow || !wide) {
    // The page's flow: the whole text, then the answers, nothing pinned.
    out['mode'] = wide && !flow ? 'wide but not bounded' : '';
    out['textScrolls'] = overflows ? 'the text scrolls in the flow' : '';
    out['hint'] = hints.length ? 'a hint in the flow' : '';
    out['textFirst'] =
      btns.length && R(text).bottom > R(btns[0]).top + 1
        ? 'an answer over the text'
        : '';
    const pinned = (el: Element | null): boolean =>
      !!el &&
      el !== document.body &&
      (/fixed|sticky/.test(getComputedStyle(el).position) ||
        pinned(el.parentElement));
    out['pinned'] = btns.some(pinned) ? 'an answer is pinned' : '';
    out['clipped'] = [...btns, q('.small', sec), q('h2', sec), text]
      .map((el, i) => seen(el, `part ${i}`, true))
      .filter(Boolean)
      .join('; ');
    if (call && ctl) {
      out['under'] =
        R(sec).top >= R(ctl).bottom - 1 ? '' : 'prompt not under the controls';
      out['overControls'] = over(R(sec), R(ctl))
        ? 'prompt over the controls'
        : '';
    }
    out['start'] =
      R(sec).top < innerHeight
        ? ''
        : `prompt starts below the fold (${px(R(sec).top)})`;
    return out;
  }
  // Beside the video: everything in view together, only the text scrolls.
  out['scrollY'] = scrollY ? `page scrolled ${scrollY}` : '';
  out['choices'] = btns
    .map((b) => seen(b, b.dataset['testid'] ?? 'choice'))
    .filter(Boolean)
    .join('; ');
  out['small'] = seen(q('.small', sec), 'reassurance');
  out['privacy'] = seen(
    q('[data-testid="consent-privacy"]', sec),
    'privacy link',
  );
  out['title'] = seen(q('h2', sec), 'title');
  const panelScrolls =
    sec.scrollHeight - sec.clientHeight > 2 &&
    getComputedStyle(sec).overflowY !== 'visible';
  out['hint'] = panelScrolls
    ? 'the panel scrolls too'
    : hints.length !== (overflows ? 1 : 0)
      ? `${hints.length} hints, text ${overflows ? 'scrolls' : 'fits'}`
      : '';
  if (overflows) {
    const visible = R(text).height - (hints[0] ? R(hints[0]).height : 0);
    out['lines'] =
      visible >= 3 * line - 1
        ? ''
        : `text shows ${(visible / line).toFixed(1)} lines above the hint`;
  }
  if (sec.classList.contains('compact') && answers.length) {
    const a0 = R(answers[0]);
    out['size'] = answers.every((b) => {
      const x = R(b);
      return (
        Math.abs(x.height - a0.height) < 1 &&
        Math.abs(x.width - a0.width) < 1 &&
        Math.abs(x.top - a0.top) < 1
      );
    })
      ? ''
      : 'answers differ in size or row';
  }
  if (call && ctl)
    out['overControls'] = over(R(sec), R(ctl))
      ? 'prompt over the controls'
      : '';
  return out;
}

for (const run of RUNS) {
  for (const [name, query, steps, shows] of STATES) {
    const tag = [run.lang, run.variant].filter(Boolean).join('-');
    test(`consent ${name} ${tag}: ${run.sizes.map(([w, h]) => `${w}x${h}`).join(' ')}`, async ({
      browser,
    }) => {
      const [w, h] = run.sizes[0];
      const dark = run.variant === 'dark';
      const ctx = await browser.newContext({
        viewport: { width: w, height: h },
        colorScheme: dark ? 'dark' : 'light',
      });
      const page = await ctx.newPage();
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(String(e)));
      const extra = `${dark ? '&dark=1' : ''}${run.variant === 'toolbar' ? '&toolbar=1' : ''}`;
      await page.goto(`./?${query}&lang=${run.lang}${extra}`);
      await page.waitForSelector('sneat-meeting-room .room');
      await page.waitForTimeout(150);
      await steps(page);
      const failures: string[] = [];
      for (const [sw, sh] of run.sizes) {
        await page.setViewportSize({ width: sw, height: sh });
        await page.evaluate(() => scrollTo(0, 0));
        await page.waitForTimeout(250);
        const bad = Object.entries(await page.evaluate(check, shows)).filter(
          ([, v]) => v,
        );
        // The keyboard to the first answer: the page scrolls to it, and the
        // text above it comes too.
        const after = await page.evaluate(() => {
          const b = document.querySelector<HTMLElement>(
            'sneat-meeting-consent .choices button',
          );
          const text = document.querySelector('[data-testid="consent-text"]');
          if (!b || !text) return '';
          b.focus();
          const t = text.getBoundingClientRect();
          const r = b.getBoundingClientRect();
          return r.bottom > 0 &&
            r.top < innerHeight &&
            Math.min(t.bottom, innerHeight) - Math.max(t.top, 0) < 16
            ? 'focused answer in view without its text'
            : '';
        });
        if (after) bad.push(['focus', after]);
        await page.evaluate(() =>
          (document.activeElement as HTMLElement | null)?.blur(),
        );
        for (const [k, v] of bad) failures.push(`${sw}x${sh} ${k}: ${v}`);
      }
      await ctx.close();
      expect(errors, 'page errors').toEqual([]);
      expect(failures).toEqual([]);
    });
  }
}

// The retrying notice never says "stays off" while the call records.
for (const [name, query, words] of [
  [
    'withdrawal-retrying',
    'present=3&cs=recording&ag=turn&notice=retrying_withdrawal',
    'Not saved yet — retrying. Recording stops as soon as this is saved.',
  ],
  // A withdrawal never says "stays off", even when nothing records yet.
  [
    'withdrawal-retrying-off',
    'present=3&cs=no&ag=turn&notice=retrying_withdrawal',
    'Not saved yet — retrying. Recording stops as soon as this is saved.',
  ],
  [
    'no-retrying',
    'present=3&cs=no&ag=turn&notice=retrying',
    'Not saved yet — retrying. Recording stays off.',
  ],
] as const) {
  test(`consent ${name} words`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto(`./?${query}&lang=en`);
    await page.waitForSelector('sneat-meeting-room .room');
    await join()(page);
    await expect(page.getByTestId('consent-notice')).toHaveText(words);
  });
}

// Review of #3573 (round 3): an unknown recording state is "may be on",
// red like recording, never "stopping"; and the "can't be shown" line says
// "Recording stays off." only when recording is known to be off.
const SHOTS = process.env['MEETING_CONSENT_SHOTS'];
const SHOT_SIZES = [
  ['phone', 390, 844],
  ['desktop', 1280, 800],
] as const;
const UNKNOWN_WORDS = {
  en: {
    pill: 'Recording may be on',
    line: "We can't confirm whether this call is being recorded. Assume it is.",
  },
  de: {
    pill: 'Aufnahme läuft möglicherweise',
    line: 'Wir können nicht bestätigen, ob dieses Treffen aufgenommen wird. Geh davon aus, dass es so ist.',
  },
  ru: {
    pill: 'Возможно, идёт запись',
    line: 'Мы не можем подтвердить, записывается ли эта встреча. Считайте, что записывается.',
  },
} as const;
for (const [lang, words] of Object.entries(UNKNOWN_WORDS)) {
  for (const [size, w, h] of SHOT_SIZES) {
    test(`consent unknown pill ${lang} ${size}`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: h });
      await page.goto(`./?present=3&cs=unknown&ag=turn&lang=${lang}`);
      await page.waitForSelector('sneat-meeting-room .room');
      await join()(page);
      const pill = page.getByTestId('recording');
      await expect(pill).toHaveText(words.pill);
      await expect(pill).toHaveAttribute('data-state', 'unknown');
      await expect(page.getByTestId('recording-line')).toHaveText(words.line);
      // The screen reader hears the line, never "stopping".
      await expect(page.getByTestId('live')).toContainText(words.line);
      await expect(page.locator('body')).not.toContainText(
        /stopping|Wird beendet|Останавлива/i,
      );
      // Red like recording, never the calm grey of asking or waiting.
      const bg = await pill.evaluate(
        (e) => getComputedStyle(e).backgroundColor,
      );
      expect(bg).not.toBe('rgba(0, 0, 0, 0.65)');
      expect(bg).toMatch(/^rgb\(/);
      if (SHOTS && lang === 'en') {
        await page.screenshot({
          path: `${SHOTS}/unknown-pill-${size}.png`,
        });
      }
    });
  }
}
const STAYS_OFF = 'Recording stays off.';
for (const [name, query, off] of [
  ['recording', 'present=3&cs=unverifiedrec', false],
  ['unknown', 'present=3&cs=unverifiedunknown', false],
  ['off', 'present=3&cs=unverified', true],
  ['mismatch-recording', 'present=3&cs=mismatchrec', false],
  ['mismatch-unknown', 'present=3&cs=mismatchunknown', false],
  ['mismatch-off', 'present=3&cs=mismatch', true],
] as const) {
  for (const [size, w, h] of SHOT_SIZES) {
    test(`consent problem line ${name} ${size}`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: h });
      await page.goto(`./?${query}&ag=turn&lang=en`);
      await page.waitForSelector('sneat-meeting-room .room');
      await join()(page);
      const line = page.getByTestId('consent-problem');
      await expect(line).toBeVisible();
      if (off) {
        await expect(line).toContainText(STAYS_OFF);
        await expect(page.getByTestId('recording')).toHaveCount(0);
      } else {
        await expect(line).not.toContainText(STAYS_OFF);
        await expect(page.getByTestId('recording')).toBeVisible();
        await expect(page.getByTestId('live')).not.toContainText(STAYS_OFF);
      }
      if (SHOTS) {
        await page.screenshot({ path: `${SHOTS}/problem-${name}-${size}.png` });
      }
    });
  }
}

// A "can't be shown" line during the call, whatever the call records: the
// stage stays the height it has without it (a line needs no taller stage),
// and Exit and Mute stay on the screen, at a short wide window, a phone and
// a desktop. MEETING_SHOTS=<dir> saves a screenshot of each.
const PROBLEM_SIZES: Size[] = [
  [640, 360],
  [390, 844],
  [1280, 800],
];
// English in every recording state; German and Russian (longer lines) in
// a capturing and a known-off one.
const PROBLEM_RUNS = [
  ...(['recording', 'unknown', 'off'] as const).map(
    (rec) => ['en', rec] as const,
  ),
  ...(['de', 'ru'] as const).flatMap((lang) =>
    (['unknown', 'off'] as const).map((rec) => [lang, rec] as const),
  ),
];
for (const cs of ['mismatch', 'unverified'] as const) {
  for (const [lang, rec] of PROBLEM_RUNS) {
    test(`consent problem line in the call, ${cs}, ${rec}, ${lang}: ${PROBLEM_SIZES.map(([w, h]) => `${w}x${h}`).join(' ')}`, async ({
      browser,
    }) => {
      const failures: string[] = [];
      for (const [w, h] of PROBLEM_SIZES) {
        const ctx = await browser.newContext({
          viewport: { width: w, height: h },
        });
        const errors: string[] = [];
        const open = async (query: string) => {
          const page = await ctx.newPage();
          page.on('pageerror', (e) => errors.push(String(e)));
          await page.goto(`./?${query}&lang=${lang}`);
          await page.waitForSelector('sneat-meeting-room .room');
          await page.waitForTimeout(150);
          await join()(page);
          await page.evaluate(() => scrollTo(0, 0));
          await page.waitForTimeout(250);
          return page;
        };
        const stageH = (page: Page) =>
          page.evaluate(
            () =>
              document
                .querySelector('sneat-meeting-room .stage')
                ?.getBoundingClientRect().height ?? 0,
          );
        // The same call without the line.
        const plain = await stageH(await open(`present=3&cs=none&rec=${rec}`));
        const page = await open(`present=3&cs=${cs}&rec=${rec}`);
        const shots = process.env['MEETING_SHOTS'];
        if (shots)
          await page.screenshot({
            path: `${shots}/${cs}-${rec}-${lang}-${w}x${h}.png`,
          });
        const stage = await stageH(page);
        if (stage > plain + 0.5)
          failures.push(
            `${w}x${h} stage grew ${Math.round(plain)} -> ${Math.round(stage)}`,
          );
        const bad = Object.entries(await page.evaluate(check, 'problem'))
          .filter(([, v]) => v)
          .map(([k, v]) => `${w}x${h} ${k}: ${v}`);
        failures.push(...bad);
        // Exit and Mute on the screen, whatever the stage's height.
        const off = await page.evaluate(() =>
          ['exit', 'mic-toggle']
            .map((id) => {
              const b = document
                .querySelector(`[data-testid="${id}"]`)
                ?.getBoundingClientRect();
              return !b || b.height <= 0
                ? `${id} missing`
                : b.top < 0 || b.bottom > innerHeight + 0.5
                  ? `${id} off screen ${Math.round(b.top)}..${Math.round(b.bottom)}/${innerHeight}`
                  : '';
            })
            .filter(Boolean),
        );
        failures.push(...off.map((m) => `${w}x${h} ${m}`));
        // The line itself on the screen (not only present and non-empty),
        // never under the controls.
        const line = await page.evaluate(() => {
          const el = document.querySelector('[data-testid="consent-problem"]');
          const b = el?.getBoundingClientRect();
          const c = document
            .querySelector('sneat-meeting-room-controls')
            ?.getBoundingClientRect();
          if (!b || b.height <= 0 || !el?.textContent?.trim())
            return 'problem line missing';
          if (
            b.top < -0.5 ||
            b.left < -0.5 ||
            b.bottom > innerHeight + 0.5 ||
            b.right > innerWidth + 0.5
          )
            return `problem line off screen ${Math.round(b.top)}..${Math.round(b.bottom)}/${innerHeight}`;
          if (
            c &&
            b.left < c.right - 1 &&
            c.left < b.right - 1 &&
            b.top < c.bottom - 1 &&
            c.top < b.bottom - 1
          )
            return 'problem line over the controls';
          return '';
        });
        if (line) failures.push(`${w}x${h} ${line}`);
        await ctx.close();
        expect(errors, 'page errors').toEqual([]);
      }
      expect(failures).toEqual([]);
    });
  }
}

// A light stage (CommittedMe's "Sunrise"): the host paints the stage light
// and its words dark. The in-call prompt and the "can't be shown" line keep
// readable text: on a wide call, where they sit in a panel over the stage,
// and on a phone, where they flow under the controls. Both with the panel's
// default (dark) look and with a host's light panel. WCAG AA: 4.5:1.
const LIGHT_STAGE = `
:root sneat-meeting-room {
  --sneat-meeting-room-stage: linear-gradient(130deg, #ffe1b5, #ffc1a6 32%, #f7a9c9 66%, #cfc0ff);
  --sneat-meeting-room-stage-color: #2a1240;
}`;
const LIGHT_PANEL = `
:root sneat-meeting-room {
  --sneat-meeting-room-stage-panel: rgb(255 255 251 / 0.9);
  --sneat-meeting-room-stage-panel-color: #2a1240;
}`;

/** The lowest text-to-background contrast in the consent element, and where. */
function lowestContrast(): { ratio: number; what: string } {
  const parse = (c: string): number[] | null => {
    const n = (c.match(/-?[\d.]+/g) ?? []).map(Number);
    if (c.startsWith('color(srgb')) {
      return [n[0] * 255, n[1] * 255, n[2] * 255, n[3] ?? 1];
    }
    if (c.startsWith('rgb')) return [n[0], n[1], n[2], n[3] ?? 1];
    return null;
  };
  const lum = (c: number[]) => {
    const a = c.slice(0, 3).map((v) => {
      v /= 255;
      return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * a[0] + 0.7152 * a[1] + 0.0722 * a[2];
  };
  const ratio = (a: number[], b: number[]) => {
    const x = lum(a),
      y = lum(b);
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
  };
  const over = (top: number[], under: number[]) =>
    [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3]));
  /** Every colour the text may stand on: translucent layers composed down to an opaque one, or each stop of a gradient under them. */
  const grounds = (el: Element): number[][] => {
    const layers: number[][] = [];
    for (let a: Element | null = el; a; a = a.parentElement) {
      const cs = getComputedStyle(a);
      const bg = parse(cs.backgroundColor);
      if (bg && bg[3] > 0) layers.push(bg);
      if (bg && bg[3] >= 1) break;
      if (cs.backgroundImage !== 'none') {
        const stops = (cs.backgroundImage.match(/rgba?\([^)]*\)/g) ?? [])
          .map(parse)
          .filter((x): x is number[] => !!x);
        return stops.map((s) =>
          layers.reduceRight((under, top) => over(top, under), s.slice(0, 3)),
        );
      }
    }
    const base = [255, 255, 255];
    return [layers.reduceRight((under, top) => over(top, under), base)];
  };
  let worst = { ratio: Infinity, what: 'no text' };
  const host = document.querySelector('sneat-meeting-consent');
  for (const el of host ? [...host.querySelectorAll('*')] : []) {
    const own = [...el.childNodes].some(
      (n) => n.nodeType === Node.TEXT_NODE && n.textContent?.trim(),
    );
    const b = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    if (!own || b.width <= 0 || b.height <= 0 || cs.visibility === 'hidden')
      continue;
    const ink = parse(cs.color);
    if (!ink) continue;
    // Faded text (opacity on it or an ancestor) is seen blended into its ground.
    let alpha = ink[3];
    for (let a: Element | null = el; a; a = a.parentElement)
      alpha *= Number(getComputedStyle(a).opacity);
    for (const g of grounds(el)) {
      const r = ratio(over([...ink.slice(0, 3), alpha], g), g);
      if (r < worst.ratio)
        worst = {
          ratio: r,
          what: `"${el.textContent?.trim().slice(0, 30)}" ${cs.color} on rgb(${g.map(Math.round).join(' ')})`,
        };
    }
  }
  return worst;
}

for (const [panel, css] of [
  ['default panel', LIGHT_STAGE],
  ['light panel', LIGHT_STAGE + LIGHT_PANEL],
] as const) {
  for (const [name, query] of [
    ['prompt', 'present=3&cs=series&ag=turn'],
    ['problem', 'present=3&cs=unverified'],
    ['problem while recording', 'present=3&cs=mismatch&rec=recording'],
  ] as const) {
    test(`consent ${name} on a light stage, ${panel}: text >= 4.5:1 at 390x844 and 1280x800`, async ({
      browser,
    }) => {
      const failures: string[] = [];
      for (const [w, h] of [
        [390, 844],
        [1280, 800],
      ] as const) {
        const ctx = await browser.newContext({
          viewport: { width: w, height: h },
        });
        const page = await ctx.newPage();
        await page.goto(`./?${query}&lang=en`);
        await page.addStyleTag({ content: css });
        await page.waitForSelector('sneat-meeting-room .room');
        await join()(page);
        await page.waitForTimeout(400);
        const { ratio, what } = await page.evaluate(lowestContrast);
        if (!(ratio >= 4.5))
          failures.push(`${w}x${h} ${ratio.toFixed(2)}:1 ${what}`);
        await ctx.close();
      }
      expect(failures).toEqual([]);
    });
  }
}

// Review of #3573 (round 4): words that say recording is or stays off only
// when it is known to be off; unknown always shows the pill, and whoever
// controls recording is offered Stop. MEETING_CONSENT_SHOTS=<dir> saves a
// screenshot of each at a phone and a desktop size.
const LATER_STAYS_OFF = 'Recording stays off until you answer.';
for (const [name, query, off] of [
  ['asked-waiting', 'present=3&cs=series&ag=turn', true],
  ['asked-while-recording', 'present=3&cs=askedrec&ag=turn', false],
  ['asked-unknown', 'present=3&cs=askedunknown&ag=turn', false],
] as const) {
  for (const [size, w, h] of SHOT_SIZES) {
    test(`consent decide-later note ${name} ${size}`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: h });
      await page.goto(`./?${query}&lang=en`);
      await page.waitForSelector('sneat-meeting-room .room');
      await join()(page);
      const later = page.getByTestId('consent-later');
      await expect(later).toBeVisible();
      if (off) await expect(later).toContainText(LATER_STAYS_OFF);
      else {
        await expect(later).toContainText('Not answering counts as no.');
        await expect(page.locator('sneat-meeting-room')).not.toContainText(
          /stays off/,
        );
      }
      if (SHOTS) {
        await later.scrollIntoViewIfNeeded();
        await page.screenshot({ path: `${SHOTS}/later-${name}-${size}.png` });
      }
    });
  }
}
for (const [name, query, words] of [
  [
    'unavailable-recording',
    'present=3&cs=recording&ag=turn&notice=unavailable',
    'Your answer was not saved: recording consent is not available right now.',
  ],
  [
    'unavailable-unknown',
    'present=3&cs=unknown&ag=turn&notice=unavailable',
    'Your answer was not saved: recording consent is not available right now.',
  ],
  [
    'unavailable-off',
    'present=3&cs=no&ag=turn&notice=unavailable',
    'Your answer was not saved: recording consent is not available right now. Recording stays off.',
  ],
] as const) {
  test(`consent ${name} words`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`./?${query}&lang=en`);
    await page.waitForSelector('sneat-meeting-room .room');
    await join()(page);
    await expect(page.getByTestId('consent-notice')).toHaveText(words);
    if (SHOTS) {
      await page.screenshot({ path: `${SHOTS}/notice-${name}-phone.png` });
    }
  });
}
for (const [size, w, h] of SHOT_SIZES) {
  test(`consent unknown with nothing shown yet: the pill ${size}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: w, height: h });
    await page.goto(`./?present=3&cs=unknownonly&ag=turn&lang=en`);
    await page.waitForSelector('sneat-meeting-room .room');
    await join()(page);
    const pill = page.getByTestId('recording');
    await expect(pill).toHaveText('Recording may be on');
    await expect(pill).toHaveAttribute('data-state', 'unknown');
    await expect(page.getByTestId('recording-line')).toHaveText(
      UNKNOWN_WORDS.en.line,
    );
    // Announced once: by the room's live region.
    await expect(page.locator('[aria-live]')).toHaveCount(1);
    if (SHOTS) {
      await page.screenshot({ path: `${SHOTS}/unknown-only-${size}.png` });
    }
  });

  test(`consent unknown: whoever controls recording gets Stop ${size}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: w, height: h });
    await page.goto(`./?present=3&cs=unknownhost&ag=turn&lang=en`);
    await page.waitForSelector('sneat-meeting-room .room');
    await join()(page);
    const ctl = page.getByTestId('recording-control');
    await expect(ctl).toHaveText('Stop recording');
    await expect(ctl).toBeEnabled();
    await expect(page.getByTestId('consent-change')).toBeVisible();
    await expect(page.locator('body')).not.toContainText(/Start recording/);
    if (SHOTS) {
      await ctl.scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${SHOTS}/unknown-stop-${size}.png` });
    }
  });
}
