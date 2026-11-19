/** The room's easing: a quick start and a soft landing. */
export const MEETING_ROOM_EASE = 'cubic-bezier(0.2, 0.8, 0.2, 1)';
/** How long the room's layout motions take. */
export const MEETING_ROOM_MOTION_MS = 240;

const reducedMotion = () =>
  typeof matchMedia === 'function' &&
  matchMedia('(prefers-reduced-motion: reduce)').matches;

interface IBox {
  /** The call's column, from the room's top-left corner. */
  readonly x: number;
  readonly y: number;
  /** The stage's height. */
  readonly h: number;
  /** The room's own size: when it changed too, the window did. */
  readonly w: number;
  readonly vh: number;
}

/**
 * The room's two layout motions, each started once the layout has changed
 * (it never waits for them):
 *
 * - The view changes (the invitation, the call, the ending): the column
 *   moves from where it was to where it is with a transform only, so the
 *   page never sees a layout shift (the call's column is narrower than the
 *   invitation's, and centred).
 * - The consent element changes shape in the call (the prompt opens, is
 *   answered, becomes the chip): the stage glides to its new height
 *   instead of jumping, and the controls ride with it.
 *
 * Nothing moves while `enabled()` is false or the person prefers reduced
 * motion: the layout changes at once, as without this. Returns the stop.
 */
export function watchRoomMotion(
  host: HTMLElement,
  enabled: () => boolean,
): () => void {
  if (
    typeof MutationObserver !== 'function' ||
    typeof ResizeObserver !== 'function'
  ) {
    return () => undefined;
  }
  const main = () => host.querySelector<HTMLElement>(':scope > .room > .main');
  const stage = () => main()?.querySelector<HTMLElement>(':scope > .stage');
  const at = (): IBox | undefined => {
    const m = main();
    if (!m) return undefined;
    const r = host.getBoundingClientRect();
    const b = m.getBoundingClientRect();
    return {
      x: b.left - r.left,
      y: b.top - r.top,
      h: stage()?.getBoundingClientRect().height ?? 0,
      w: r.width,
      vh: innerHeight,
    };
  };
  const slot = host.querySelector('.consent');
  const running = new Set<Animation>();
  let last = at();
  const play = (el: Element, frames: Keyframe[]) => {
    if (typeof el.animate !== 'function') return;
    const a = el.animate(frames, {
      duration: MEETING_ROOM_MOTION_MS,
      easing: MEETING_ROOM_EASE,
    });
    running.add(a);
    const done = () => {
      running.delete(a);
      if (!running.size) last = at();
    };
    a.addEventListener('finish', done);
    a.addEventListener('cancel', done);
    // cancel() rejects `finished` with an AbortError. Browsers mark that
    // rejection handled (Web Animations, "cancel an animation"); happy-dom
    // does not, and a test run then reports an unhandled rejection.
    a.finished?.catch(() => undefined);
  };
  const moves = () => enabled() && !reducedMotion();

  /** From where it was to where it is, by a transform. */
  const slide = (el: Element | null | undefined, dx: number, dy: number) => {
    if (el && (Math.abs(dx) > 1 || Math.abs(dy) > 1)) {
      play(el, [
        { transform: `translate(${dx}px, ${dy}px)` },
        { transform: 'none' },
      ]);
    }
  };
  const onView = () => {
    const now = at();
    if (moves() && last && now) {
      // The column (the invitation's is as wide as its card, so the stage
      // keeps its place in it and moves with it).
      slide(main(), last.x - now.x, last.y - now.y);
    }
    last = now;
  };
  const onConsent = (records: readonly MutationRecord[]) => {
    const now = at();
    const s = stage();
    // The consent element's own shape (its data-shows or hidden), not a
    // part inside it, and never with a resize: that is not animated.
    const shape = records.some((r) => r.target.parentElement === slot);
    if (
      moves() &&
      shape &&
      last &&
      now &&
      s &&
      host.getAttribute('data-view') === 'call' &&
      Math.abs(last.w - now.w) < 1 &&
      Math.abs(last.vh - now.vh) < 1 &&
      Math.abs(last.h - now.h) > 1
    ) {
      // The one motion of a layout property: the height has to change.
      const h = (px: number) => ({ height: `${px}px`, flex: `0 0 ${px}px` });
      play(s, [h(last.h), h(now.h)]);
    }
    last = now;
  };

  const views = new MutationObserver(onView);
  views.observe(host, { attributes: true, attributeFilter: ['data-view'] });
  const consent = new MutationObserver(onConsent);
  if (slot) {
    consent.observe(slot, {
      subtree: true,
      childList: true,
      attributes: true,
      // Not data-flow: it follows the window's size, and a resize is
      // never animated.
      attributeFilter: ['data-shows', 'hidden'],
    });
  }
  // Where things are when nothing moves: the start of the next motion.
  const sizes = new ResizeObserver(() => {
    if (!running.size) last = at();
  });
  sizes.observe(host);
  const m = main();
  if (m) sizes.observe(m);
  const s = stage();
  if (s) sizes.observe(s);

  return () => {
    views.disconnect();
    consent.disconnect();
    sizes.disconnect();
    for (const a of running) a.cancel();
  };
}
