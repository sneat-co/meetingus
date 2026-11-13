import { expect, test, type Locator, type Page } from '@playwright/test';

// Video required, slice 1, in a real browser: the real room and the real
// DailyRoomAdapter over the daily-js fake (harness/video-required.html).
// Each new state, on a phone (390 x 844) and a desktop (1440 x 900): its
// words, and that what the person must read or press is in view, unclipped
// and not covered, with no sideways scroll.
// MEETING_VR_SHOTS=<dir> also saves each state as <state>-<phone|desktop>.png.

type Step = (p: Page) => Promise<void>;

const SIZES = {
  phone: { width: 390, height: 844 },
  desktop: { width: 1440, height: 900 },
} as const;

const tid = (p: Page, id: string) => p.locator(`[data-testid="${id}"]`);
const press =
  (id: string): Step =>
  async (p) => {
    await tid(p, id).first().click();
  };
const join: Step = async (p) => {
  await press('entry')(p);
  await p.waitForSelector('sneat-meeting-room[data-state="joined"]');
};
const call =
  (name: '__loseCamera' | '__holdCamera'): Step =>
  async (p) => {
    await p.evaluate(
      (n) => (window as never as Record<string, () => void>)[n](),
      name,
    );
  };
const camera =
  (script: string): Step =>
  async (p) => {
    await p.evaluate(
      (s) => (window as never as { __camera: (s: string) => void }).__camera(s),
      script,
    );
  };
const wait =
  (ms: number): Step =>
  (p) =>
    p.waitForTimeout(ms);

const CUT_OFF =
  "Your camera is off, so you can't see, hear or talk to the group. Turn it on to come back.";
const NOTE =
  "You won't see, hear or talk to the group until your camera is on. Your microphone stays off until you unmute.";

interface IState {
  readonly name: string;
  readonly query: string;
  readonly steps: readonly Step[];
  /** Words that must be in view. */
  readonly words: readonly string[];
  /** Test ids that must be in view (and not covered). */
  readonly inView: readonly string[];
  /** Test ids that must not be there. */
  readonly absent?: readonly string[];
}

const STATES: readonly IState[] = [
  {
    name: 'invite-required',
    query: '',
    steps: [],
    words: ['This group meets with cameras on.'],
    inView: ['video-required-line', 'entry'],
  },
  {
    name: 'invite-camera-blocked',
    query: 'camera=denied',
    steps: [press('preview-toggle'), wait(300)],
    words: [
      'This group meets with cameras on.',
      "Your camera is blocked. Allow it in your browser's site settings, then check again.",
      'Join anyway',
      NOTE,
      'Check camera again',
    ],
    inView: ['video-required-detail', 'audio-only', 'button-note'],
  },
  {
    name: 'ended-camera-off',
    query: '',
    steps: [join, press('camera-toggle'), wait(200), press('exit'), wait(300)],
    words: ["You'll join with your camera off.", 'Rejoin', NOTE],
    inView: ['video-required-detail', 'entry', 'button-note'],
  },
  {
    name: 'cut-off',
    query: 'rec=1',
    steps: [join, press('camera-toggle'), wait(300)],
    words: [CUT_OFF, 'Turn camera on', 'Call time left 24:10'],
    inView: [
      'cut-off',
      'turn-camera-on',
      'settings',
      'exit',
      'clock',
      'recording',
    ],
    absent: ['mic-toggle', 'camera-toggle', 'agenda'],
  },
  {
    name: 'cut-off-fill',
    query: 'rec=1&fill=1',
    steps: [join, press('camera-toggle'), wait(300)],
    words: [CUT_OFF, 'Turn camera on', 'Call time left 24:10'],
    inView: [
      'cut-off',
      'turn-camera-on',
      'settings',
      'exit',
      'clock',
      'recording',
    ],
    absent: ['mic-toggle', 'camera-toggle', 'agenda'],
  },
  {
    name: 'cut-off-permission-lost',
    query: '',
    steps: [join, call('__loseCamera'), wait(300)],
    words: [CUT_OFF, 'Camera blocked. Allow it in your browser settings.'],
    inView: ['turn-camera-on', 'camera-hint', 'exit'],
    absent: ['mic-toggle'],
  },
  {
    name: 'cut-off-starting',
    query: '',
    steps: [
      join,
      press('camera-toggle'),
      wait(200),
      call('__holdCamera'),
      press('turn-camera-on'),
      wait(300),
    ],
    words: ['Starting your camera…'],
    inView: ['turn-camera-on', 'exit'],
    absent: ['mic-toggle'],
  },
  {
    name: 'cut-off-camera-failed',
    query: '',
    steps: [
      join,
      call('__loseCamera'),
      wait(200),
      press('turn-camera-on'),
      wait(500),
    ],
    words: [
      "We couldn't start your camera. Your camera is blocked. Allow it in your browser's site settings, then check again.",
    ],
    inView: ['camera-start-failed', 'turn-camera-on', 'settings', 'exit'],
  },
  {
    name: 'back-in-call',
    query: '',
    steps: [
      join,
      press('camera-toggle'),
      wait(200),
      press('turn-camera-on'),
      wait(500),
    ],
    words: ["You're in. Your microphone is off — unmute when you're ready."],
    inView: ['back-in-call', 'mic-toggle', 'exit'],
    absent: ['cut-off'],
  },
  {
    name: 'one-to-one-camera-off',
    query: 'kind=one-to-one&camera=denied',
    steps: [
      press('preview-toggle'),
      wait(300),
      press('audio-only'),
      wait(300),
      camera('ok'),
    ],
    words: [
      "Your camera is off — Maria Kowalska can't see you.",
      'Turn camera on',
    ],
    inView: ['one-to-one-notice', 'turn-camera-on', 'mic-toggle', 'exit'],
    absent: ['cut-off', 'video-required-line'],
  },
];

/** In the viewport, whole, and the topmost thing at its centre. */
async function expectInView(p: Page, l: Locator, what: string) {
  await expect(l, what).toBeVisible();
  const box = await l.boundingBox();
  expect(box, what).not.toBeNull();
  if (!box) return;
  const vp = p.viewportSize() ?? { width: 0, height: 0 };
  expect(box.x, `${what} left`).toBeGreaterThanOrEqual(0);
  expect(box.y, `${what} top`).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width, `${what} right`).toBeLessThanOrEqual(
    vp.width + 0.5,
  );
  expect(box.y + box.height, `${what} bottom`).toBeLessThanOrEqual(
    vp.height + 0.5,
  );
  const covered = await l.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const top = document.elementFromPoint(
      r.left + r.width / 2,
      r.top + r.height / 2,
    );
    return !!top && !el.contains(top) && !top.contains(el);
  });
  expect(covered, `${what} covered`).toBe(false);
}

for (const [size, viewport] of Object.entries(SIZES)) {
  for (const s of STATES) {
    test(`video required: ${s.name} (${size})`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await page.goto(`video-required.html?${s.query}`);
      await page.waitForSelector('sneat-meeting-room [data-testid="entry"]');
      for (const step of s.steps) await step(page);
      await page.evaluate(() => scrollTo(0, 0));
      const room = page.locator('sneat-meeting-room');
      for (const w of s.words) await expect(room).toContainText(w);
      for (const id of s.inView) {
        await expectInView(page, tid(page, id).first(), id);
      }
      for (const id of s.absent ?? []) {
        await expect(tid(page, id), `${id} absent`).toBeHidden();
      }
      const sideways = await page.evaluate(
        () => document.documentElement.scrollWidth - innerWidth,
      );
      expect(sideways, 'no sideways scroll').toBeLessThanOrEqual(0);
      const dir = process.env['MEETING_VR_SHOTS'];
      if (dir) {
        await page.screenshot({ path: `${dir}/${s.name}-${size}.png` });
      }
    });
  }
}
