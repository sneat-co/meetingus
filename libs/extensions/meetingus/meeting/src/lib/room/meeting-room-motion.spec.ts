import {
  MEETING_ROOM_EASE,
  MEETING_ROOM_MOTION_MS,
  watchRoomMotion,
} from './meeting-room-motion';

/** The room's skeleton: host > .room > .main > (.stage, .consent > el). */
function room() {
  const host = document.createElement('sneat-meeting-room');
  host.innerHTML =
    '<div class="room"><div class="main"><div class="stage"></div>' +
    '<div class="consent"><sneat-meeting-consent data-shows="prompt"></sneat-meeting-consent></div>' +
    '</div></div>';
  document.body.append(host);
  const q = (s: string) => host.querySelector(s) as HTMLElement;
  return { host, main: q('.main'), stage: q('.stage'), slot: q('.consent') };
}

const rect = (x: number, y: number, w: number, h: number) =>
  ({
    left: x,
    top: y,
    width: w,
    height: h,
    right: x + w,
    bottom: y + h,
    x,
    y,
  }) as DOMRect;

/**
 * The test setup's MutationObserver never reports, so the watcher's two are
 * kept here and told of a change by hand: [0] the view, [1] the consent.
 */
let observers: ((records: readonly MutationRecord[]) => void)[] = [];
const changed = (which: 'view' | 'consent', target: Node | null = null) =>
  observers[which === 'view' ? 0 : 1]([{ target } as MutationRecord]);

describe('watchRoomMotion', () => {
  let animate: ReturnType<typeof vi.fn>;
  let reduce = false;
  beforeEach(() => {
    reduce = false;
    observers = [];
    vi.stubGlobal(
      'MutationObserver',
      class {
        constructor(cb: (records: readonly MutationRecord[]) => void) {
          observers.push(cb);
        }
        observe() {
          /* reported by hand: changed() */
        }
        disconnect() {
          /* nothing held */
        }
      },
    );
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {
          /* sizes are read when the view changes */
        }
        disconnect() {
          /* nothing held */
        }
      },
    );
    vi.stubGlobal('matchMedia', (q: string) => ({
      matches: q.includes('reduce') && reduce,
    }));
    animate = vi.fn(() => {
      const a = new EventTarget() as EventTarget & { cancel: () => void };
      a.cancel = () => a.dispatchEvent(new Event('cancel'));
      return a;
    });
    (HTMLElement.prototype as unknown as { animate: unknown }).animate =
      animate;
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    delete (HTMLElement.prototype as unknown as { animate?: unknown }).animate;
    document.body.replaceChildren();
  });

  /** Lays the column out at x (the host at 0, 0) and the stage h tall. */
  function layout(r: ReturnType<typeof room>, x: number, h: number) {
    r.host.getBoundingClientRect = () => rect(0, 0, 1280, 800);
    r.main.getBoundingClientRect = () => rect(x, 16, 400, h + 100);
    r.stage.getBoundingClientRect = () => rect(x, 16, 400, h);
  }

  it('slides the column from where it was when the view changes, by a transform only', () => {
    const r = room();
    layout(r, 16, 222);
    const stop = watchRoomMotion(r.host, () => true);
    layout(r, 153, 548);
    r.host.setAttribute('data-view', 'call');
    changed('view');
    expect(animate).toHaveBeenCalledTimes(1);
    expect(animate.mock.contexts[0]).toBe(r.main);
    expect(animate.mock.calls[0]).toEqual([
      [{ transform: 'translate(-137px, 0px)' }, { transform: 'none' }],
      { duration: MEETING_ROOM_MOTION_MS, easing: MEETING_ROOM_EASE },
    ]);
    stop();
  });

  it('glides the stage to its new height when the consent element changes shape in the call', () => {
    const r = room();
    r.host.setAttribute('data-view', 'call');
    layout(r, 16, 338);
    const stop = watchRoomMotion(r.host, () => true);
    layout(r, 16, 556);
    r.slot.firstElementChild?.setAttribute('data-shows', 'chip');
    changed('consent', r.slot.firstElementChild);
    expect(animate.mock.contexts[0]).toBe(r.stage);
    expect(animate.mock.calls[0][0]).toEqual([
      { height: '338px', flex: '0 0 338px' },
      { height: '556px', flex: '0 0 556px' },
    ]);
    stop();
  });

  it('never glides for a part inside the consent element, or with a resize', () => {
    const r = room();
    r.host.setAttribute('data-view', 'call');
    layout(r, 16, 338);
    const stop = watchRoomMotion(r.host, () => true);
    const part = document.createElement('p');
    r.slot.firstElementChild?.append(part);
    layout(r, 16, 556);
    changed('consent', part);
    // The window grew: the stage follows it at once.
    r.host.getBoundingClientRect = () => rect(0, 0, 1440, 800);
    r.stage.getBoundingClientRect = () => rect(16, 16, 400, 300);
    changed('consent', r.slot.firstElementChild);
    expect(animate).not.toHaveBeenCalled();
    stop();
  });

  it('never glides before the call, and nothing moves that did not move', () => {
    const r = room();
    r.host.setAttribute('data-view', 'invite');
    layout(r, 16, 222);
    const stop = watchRoomMotion(r.host, () => true);
    layout(r, 16, 300);
    r.slot.firstElementChild?.setAttribute('data-shows', 'chip');
    changed('consent', r.slot.firstElementChild);
    r.host.setAttribute('data-view', 'call');
    changed('view');
    expect(animate).not.toHaveBeenCalled();
    stop();
  });

  for (const [why, enabled, reduced] of [
    ['turned off ([delight] layoutTransition)', false, false],
    ['the person prefers reduced motion', true, true],
  ] as const) {
    it(`changes at once when ${why}`, () => {
      reduce = reduced;
      const r = room();
      layout(r, 16, 222);
      const stop = watchRoomMotion(r.host, () => enabled);
      layout(r, 153, 548);
      r.host.setAttribute('data-view', 'call');
      layout(r, 153, 300);
      r.slot.firstElementChild?.setAttribute('data-shows', 'chip');
      expect(animate).not.toHaveBeenCalled();
      stop();
    });
  }

  it('does nothing where the browser cannot observe sizes', () => {
    vi.stubGlobal('ResizeObserver', undefined);
    const r = room();
    const stop = watchRoomMotion(r.host, () => true);
    r.host.setAttribute('data-view', 'call');
    expect(stop).not.toThrow();
    expect(animate).not.toHaveBeenCalled();
  });
});
