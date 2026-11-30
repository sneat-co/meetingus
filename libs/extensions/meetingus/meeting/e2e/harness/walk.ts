// A walk through the room without a test runner, for a manual look in any
// browser (real Safari on a Mac or an iPhone, with the fakes): `walk=` is a
// comma-separated list of steps, run in order on load, 600 ms apart.
// `click:<testid>` presses that button; `call:<fn>[:<arg>]` calls one of the
// harness's `window.__fn` helpers (a number argument is passed as a number);
// `wait:<ms>` waits longer; `view:<state>` waits for the room's data-view
// (or data-state) to be that.
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until(test: () => boolean, ms = 15_000): Promise<void> {
  for (const end = Date.now() + ms; Date.now() < end; await pause(50)) {
    if (test()) return;
  }
}

export async function walk(steps: string | null): Promise<void> {
  if (!steps) return;
  const w = window as unknown as Record<string, (...a: unknown[]) => void>;
  const room = () => document.querySelector('sneat-meeting-room');
  await until(() => !!document.querySelector('[data-testid="entry"]'));
  for (const step of steps.split(',')) {
    const [kind, arg, value] = step.split(':');
    if (kind === 'click') {
      document.querySelector<HTMLElement>(`[data-testid="${arg}"]`)?.click();
    } else if (kind === 'call') {
      const n = Number(value);
      w[`__${arg}`]?.(...(value === undefined ? [] : [isNaN(n) ? value : n]));
    } else if (kind === 'wait') {
      await pause(Number(arg));
    } else if (kind === 'view') {
      await until(
        () =>
          room()?.getAttribute('data-view') === arg ||
          room()?.getAttribute('data-state') === arg,
      );
    }
    await pause(600);
  }
}
