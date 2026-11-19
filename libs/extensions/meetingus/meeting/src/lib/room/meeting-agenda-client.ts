import { Signal, computed, signal } from '@angular/core';
import {
  IMeetingAgendaIntent,
  IMeetingAgendaPending,
  meetingClockOffset,
} from './meeting-agenda-timeline';
import {
  IMeetingAgendaAdjustRequest,
  IMeetingAgendaAdjustResponse,
  IMeetingAgendaAllowed,
  IMeetingAgendaReadRequest,
  IMeetingAgendaTimeline,
  IMeetingAgendaTransportError,
  IMeetingAgendaView,
  MEETING_AGENDA_NOTHING_ALLOWED,
  MeetingAgendaAdjustOutcome,
  MeetingAgendaReadResponse,
  MeetingAgendaStaleBecause,
  isMeetingAgendaNotModified,
  isMeetingAgendaReasonView,
  isMeetingAgendaView,
} from './meeting-agenda-wire';

/** Whether the page is on screen, and a way to hear when that changes. */
export interface IMeetingAgendaVisibility {
  hidden(): boolean;
  /** Calls `onChange` on every change; returns the unsubscribe. */
  subscribe(onChange: () => void): () => void;
}

/** The document's visibility (`visibilitychange`), or none outside a browser. */
export function documentAgendaVisibility(
  doc: Document | undefined = typeof document === 'undefined'
    ? undefined
    : document,
): IMeetingAgendaVisibility | undefined {
  if (!doc) return undefined;
  return {
    hidden: () => doc.visibilityState === 'hidden',
    subscribe: (onChange) => {
      doc.addEventListener('visibilitychange', onChange);
      return () => doc.removeEventListener('visibilitychange', onChange);
    },
  };
}

export interface IMeetingAgendaClientOptions {
  /** `room_agenda` for the host's location. Throws an `IMeetingAgendaTransportError` for a non-200. */
  read(
    req: IMeetingAgendaReadRequest,
    signal?: AbortSignal,
  ): Promise<MeetingAgendaReadResponse>;
  /** `room_agenda_adjust` for the host's location. Throws like `read`. */
  adjust(
    req: IMeetingAgendaAdjustRequest,
    signal?: AbortSignal,
  ): Promise<IMeetingAgendaAdjustResponse>;
  /** A fresh request id, `[A-Za-z0-9_-]{16,64}`. */
  id(): string;
  /** Between reads while the agenda runs or a vote is open (default 5 s, never under 2 s). */
  intervalMs?: number;
  /** Between reads before the start and after the agenda (default 15 s). */
  idleIntervalMs?: number;
  /** The longest wait after failures (default 60 s). */
  maxBackoffMs?: number;
  /** Reads stop while hidden and resume at once on return. Default: the document's; `null`: always visible. */
  visibility?: IMeetingAgendaVisibility | null;
  /** The device clock (default `Date.now`). */
  now?: () => number;
  /** 0..1 for the jitter of retries (default `Math.random`). */
  random?: () => number;
}

/** The action in flight, with the request id it was sent with. */
export interface IMeetingAgendaClientPending extends IMeetingAgendaPending {
  readonly requestID: string;
}

/**
 * How an adjustment ended: the server's outcome, or `busy` (another one is
 * in flight: nothing was sent), `failed` (no answer: see `error`) or
 * `aborted` (destroyed).
 */
export type MeetingAgendaClientOutcome =
  MeetingAgendaAdjustOutcome | 'busy' | 'failed' | 'aborted';

export interface IMeetingAgendaClientResult extends IMeetingAgendaPending {
  readonly outcome: MeetingAgendaClientOutcome;
  readonly reason?: string;
  /** Why a `stale` answer was stale (its view is already adopted). */
  readonly staleBecause?: MeetingAgendaStaleBecause;
  /** Seconds, for an `adjustment_limit` cooldown (or a `retry` that stayed refused). */
  readonly retryAfter?: number;
}

/** Why there is no fresh view: a server reason (`not_found`, …) or a transport failure. */
export interface IMeetingAgendaClientError {
  /** `not_found`, `schedule_unavailable`, `plan_unavailable`, `rate_limited`, `invalid_request`, `service_unavailable` or `network`. */
  readonly reason: string;
  readonly class?: string;
  readonly status?: number;
}

/** The server allows 60 reads a minute per user across devices: one device reads at most every 2 s. */
export const MEETING_AGENDA_MIN_INTERVAL_MS = 2000;

const REQUEST_ID = /^[A-Za-z0-9_-]{16,64}$/;

function transportError(e: unknown): IMeetingAgendaClientError {
  const t = (
    e && typeof e === 'object' ? e : {}
  ) as IMeetingAgendaTransportError;
  const status = typeof t.status === 'number' ? t.status : undefined;
  const reason =
    t.error ??
    (status === 429
      ? 'rate_limited'
      : status === 400
        ? 'invalid_request'
        : status
          ? 'service_unavailable'
          : 'network');
  return { reason, ...(status ? { status } : {}) };
}

function retryAfterMs(e: unknown): number {
  const r = (e as IMeetingAgendaTransportError | undefined)?.retryAfter;
  return typeof r === 'number' && r > 0 ? r * 1000 : 0;
}

/**
 * The agenda's polling client: a plain class (no Angular DI; it exposes
 * signals) that the host creates per room, with its own transport.
 *
 * - Reads every `intervalMs` (5 s) while the agenda runs or a vote is open,
 *   every `idleIntervalMs` (15 s) before the start and after the agenda,
 *   never more often than every 2 s, and stops once the session is closed.
 *   It sends the last `etag`; `notModified` and an equal `etag` leave `view`
 *   untouched (no re-render), and still refresh `offsetMs`.
 * - Backs off after failures (doubling, with jitter, up to `maxBackoffMs`),
 *   and never retries before a 429's `Retry-After`.
 * - Stops reading while the page is hidden; reads at once on return.
 * - The newest answer wins by the order requests were SENT (not by
 *   `timelineVersion`): a late answer to an older read is dropped, and any
 *   newer view whose `etag` differs is adopted.
 * - Adjustments are serialised: while one is in flight (`pending`), another
 *   is refused with `busy` and nothing is sent, and reads wait. The view of
 *   every answer is adopted. `stale` is never resubmitted (the person decides
 *   again on the fresh view) and `result().staleBecause` says why; a `retry`
 *   refusal is sent once more after its `retryAfter`, with the SAME request
 *   id; `adjustment_limit` (a cooldown with `retryAfter`, or a spent budget)
 *   is never retried: `result().retryAfter` is for the host's words.
 * - `unavailable` is true while the plan source is down (decision 16): the
 *   latest body was `plan_unavailable` (no view; `error` says so) or a view
 *   with `planUnavailable` (kept in `view`, nothing allowed). Pass it to the
 *   agenda's `unavailable`.
 * - `offsetMs` is the server clock offset from the round trip's midpoint.
 * - `destroy()` aborts everything and clears every timer. It never touches
 *   the legacy `TimerService`.
 */
export class MeetingAgendaClient {
  private readonly viewSig = signal<IMeetingAgendaView | undefined>(undefined);
  private readonly pendingSig = signal<IMeetingAgendaClientPending | undefined>(
    undefined,
  );
  private readonly errorSig = signal<IMeetingAgendaClientError | undefined>(
    undefined,
  );
  private readonly offsetSig = signal(0);
  private readonly resultSig = signal<IMeetingAgendaClientResult | undefined>(
    undefined,
  );

  /** The viewer's latest view; `undefined` before the first one and after a reason. */
  readonly view: Signal<IMeetingAgendaView | undefined> =
    this.viewSig.asReadonly();
  readonly timeline: Signal<IMeetingAgendaTimeline | undefined> = computed(
    () => this.viewSig()?.timeline,
  );
  /** Nothing is allowed without a view. */
  readonly allowed: Signal<IMeetingAgendaAllowed> = computed(
    () => this.viewSig()?.allowed ?? MEETING_AGENDA_NOTHING_ALLOWED,
  );
  /** The adjustment in flight: pass it to the agenda's `pending`. */
  readonly pending: Signal<IMeetingAgendaClientPending | undefined> =
    this.pendingSig.asReadonly();
  /** Why the last read or adjustment brought no view; cleared by the next view. */
  readonly error: Signal<IMeetingAgendaClientError | undefined> =
    this.errorSig.asReadonly();
  /** Add to the device clock to read the server's: the agenda's `clockOffsetMs`. */
  readonly offsetMs: Signal<number> = this.offsetSig.asReadonly();
  /** The last adjustment's outcome (for a host that words a refusal). */
  readonly result: Signal<IMeetingAgendaClientResult | undefined> =
    this.resultSig.asReadonly();
  /** The plan source is down: the agenda says so and offers no action (see the class notes). */
  readonly unavailable: Signal<boolean> = computed(
    () =>
      this.viewSig()?.planUnavailable === true ||
      this.errorSig()?.reason === 'plan_unavailable',
  );

  private readonly now: () => number;
  private readonly random: () => number;
  private readonly visibility: IMeetingAgendaVisibility | undefined;
  private sent = 0;
  private adopted = 0;
  private failures = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readCtl: AbortController | undefined;
  private adjustCtl: AbortController | undefined;
  private unsubscribe: (() => void) | undefined;
  private started = false;
  private destroyed = false;

  constructor(private readonly o: IMeetingAgendaClientOptions) {
    this.now = o.now ?? Date.now;
    this.random = o.random ?? Math.random;
    this.visibility =
      o.visibility === null
        ? undefined
        : (o.visibility ?? documentAgendaVisibility());
  }

  /** Starts reading (at once, when visible). */
  start(): void {
    if (this.started || this.destroyed) return;
    this.started = true;
    this.unsubscribe = this.visibility?.subscribe(() => this.onVisibility());
    if (!this.hidden()) void this.poll();
  }

  /** Reads now, unless a read or an adjustment is in flight. */
  refresh(): void {
    if (this.started && !this.hidden()) void this.poll();
  }

  /** Sends one adjustment (see the class notes). */
  async adjust(
    intent: IMeetingAgendaIntent,
  ): Promise<MeetingAgendaClientOutcome> {
    if (this.destroyed) return 'aborted';
    if (this.pendingSig()) return 'busy';
    const requestID = this.o.id();
    if (!REQUEST_ID.test(requestID)) {
      throw new Error(
        'MeetingAgendaClient: id() must match [A-Za-z0-9_-]{16,64}',
      );
    }
    const req: IMeetingAgendaAdjustRequest = { ...intent, requestID };
    const what: IMeetingAgendaPending = {
      kind: intent.kind,
      ...(intent.vote ? { vote: intent.vote } : {}),
    };
    this.pendingSig.set({ ...what, requestID });
    clearTimeout(this.timer);
    const ctl = new AbortController();
    this.adjustCtl = ctl;
    try {
      let res = await this.send(req, ctl);
      if (res.outcome === 'refused' && res.reason === 'retry') {
        await this.sleep(Math.max(1, res.retryAfter ?? 1) * 1000, ctl.signal);
        res = await this.send(req, ctl);
      }
      this.resultSig.set({
        ...what,
        outcome: res.outcome,
        ...(res.reason ? { reason: res.reason } : {}),
        ...(res.outcome === 'stale' && res.staleBecause
          ? { staleBecause: res.staleBecause }
          : {}),
        ...(res.outcome === 'refused' && res.retryAfter
          ? { retryAfter: res.retryAfter }
          : {}),
      });
      return res.outcome;
    } catch (e) {
      if (this.destroyed || ctl.signal.aborted) return 'aborted';
      const err = transportError(e);
      this.errorSig.set(err);
      this.resultSig.set({ ...what, outcome: 'failed', reason: err.reason });
      return 'failed';
    } finally {
      if (this.adjustCtl === ctl) this.adjustCtl = undefined;
      if (!this.destroyed) {
        this.pendingSig.set(undefined);
        this.schedule(this.cadence());
      }
    }
  }

  /** Aborts every request and clears every timer; the client is spent. */
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    clearTimeout(this.timer);
    this.readCtl?.abort();
    this.adjustCtl?.abort();
    this.unsubscribe?.();
    this.pendingSig.set(undefined);
  }

  private hidden(): boolean {
    return !!this.visibility?.hidden();
  }

  private onVisibility(): void {
    if (this.destroyed) return;
    if (this.hidden()) clearTimeout(this.timer);
    else void this.poll();
  }

  private schedule(delay: number | undefined): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (
      delay === undefined ||
      this.destroyed ||
      !this.started ||
      this.hidden() ||
      this.pendingSig()
    ) {
      return;
    }
    this.timer = setTimeout(() => void this.poll(), delay);
  }

  /** The wait before the next read, or `undefined` once the session is closed. */
  private cadence(): number | undefined {
    const tl = this.viewSig()?.timeline;
    const busy = Math.max(
      MEETING_AGENDA_MIN_INTERVAL_MS,
      this.o.intervalMs ?? 5000,
    );
    const idle = Math.max(busy, this.o.idleIntervalMs ?? 15000);
    if (!tl) return idle;
    if (tl.phase === 'closed') return undefined;
    const voting = tl.earlyEnds.some((e) => e.outcome === 'pending');
    return tl.phase === 'structured' || tl.phase === 'waiting' || voting
      ? busy
      : idle;
  }

  private backoff(e: unknown): number {
    const base =
      this.cadence() ??
      Math.max(MEETING_AGENDA_MIN_INTERVAL_MS, this.o.idleIntervalMs ?? 15000);
    const max = this.o.maxBackoffMs ?? 60000;
    const grown = Math.min(max, base * 2 ** Math.min(this.failures, 10));
    const jittered = Math.round(grown * (0.8 + 0.4 * this.random()));
    return Math.max(jittered, retryAfterMs(e), MEETING_AGENDA_MIN_INTERVAL_MS);
  }

  private async poll(): Promise<void> {
    if (this.destroyed || this.readCtl || this.pendingSig()) return;
    clearTimeout(this.timer);
    const ctl = new AbortController();
    this.readCtl = ctl;
    const seq = ++this.sent;
    const sentAt = this.now();
    const etag = this.viewSig()?.etag;
    try {
      const body = await this.o.read(etag ? { etag } : {}, ctl.signal);
      if (this.destroyed || ctl.signal.aborted) return;
      this.failures = 0;
      this.accept(body, seq, sentAt);
      this.readCtl = undefined;
      this.schedule(this.cadence());
    } catch (e) {
      if (this.destroyed || ctl.signal.aborted) return;
      this.failures++;
      this.errorSig.set(transportError(e));
      this.readCtl = undefined;
      this.schedule(this.backoff(e));
    } finally {
      if (this.readCtl === ctl) this.readCtl = undefined;
    }
  }

  private async send(
    req: IMeetingAgendaAdjustRequest,
    ctl: AbortController,
  ): Promise<IMeetingAgendaAdjustResponse> {
    const seq = ++this.sent;
    const sentAt = this.now();
    const res = await this.o.adjust(req, ctl.signal);
    if (this.destroyed || ctl.signal.aborted) throw new Error('aborted');
    this.accept(res.view, seq, sentAt);
    return res;
  }

  /** Adopts an answer: newest by send order; an equal etag changes nothing but the clock. */
  private accept(
    body: MeetingAgendaReadResponse | undefined,
    seq: number,
    sentAt: number,
  ): void {
    const receivedAt = this.now();
    if (isMeetingAgendaNotModified(body)) {
      this.offsetSig.set(meetingClockOffset(body, receivedAt, sentAt));
      if (seq > this.adopted) {
        this.adopted = seq;
        this.errorSig.set(undefined);
      }
      return;
    }
    if (isMeetingAgendaView(body)) {
      this.offsetSig.set(meetingClockOffset(body.timeline, receivedAt, sentAt));
      if (seq <= this.adopted) return;
      this.adopted = seq;
      this.errorSig.set(undefined);
      if (this.viewSig()?.etag !== body.etag) this.viewSig.set(body);
      return;
    }
    if (seq <= this.adopted || !isMeetingAgendaReasonView(body)) return;
    this.adopted = seq;
    this.viewSig.set(undefined);
    this.errorSig.set({ reason: body.reason, class: body.class });
  }

  private sleep(ms: number, abort: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => {
        abort.removeEventListener('abort', stop);
        resolve();
      }, ms);
      const stop = () => {
        clearTimeout(t);
        reject(new Error('aborted'));
      };
      abort.addEventListener('abort', stop, { once: true });
    });
  }
}
