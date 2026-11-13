import { Signal, computed, signal } from '@angular/core';
import {
  IMeetingConsentAnswer,
  IMeetingConsentDisclosure,
  IMeetingConsentFacts,
  IMeetingConsentLabels,
  IMeetingConsentRequest,
  IMeetingConsentState,
  IMeetingConsentWithdrawal,
  MEETING_CONSENT_LABEL_SETS,
  MeetingConsentMine,
  MeetingConsentNotice,
  consentLabelsFor,
} from './meeting-consent';
import {
  IMeetingAgendaVisibility,
  documentAgendaVisibility,
} from './meeting-agenda-client';
import {
  IMeetingConsentAnswerRequest,
  IMeetingConsentAnswerResponse,
  IMeetingConsentAskRequest,
  IMeetingConsentAskResponse,
  IMeetingConsentOccurrence,
  IMeetingConsentReadRequest,
  IMeetingConsentTransportError,
  IMeetingConsentView,
  IMeetingConsentWireDisclosure,
  IMeetingConsentWireRequest,
  MeetingConsentDigest,
  MeetingConsentReadResponse,
  MeetingConsentReason,
  MeetingConsentScope,
  MeetingConsentWireChoice,
  MeetingConsentWireMine,
  isMeetingConsentNotModified,
  isMeetingConsentReasonView,
  isMeetingConsentView,
  meetingConsentDisclosureHash,
  meetingConsentDisclosureRef,
} from './meeting-consent-wire';

export interface IMeetingConsentClientOptions {
  /** `room_consent` for the host's location. Throws an `IMeetingConsentTransportError` for a non-200. */
  read(
    req: IMeetingConsentReadRequest,
    signal?: AbortSignal,
  ): Promise<MeetingConsentReadResponse>;
  /** `room_consent_request` for the host's location. Throws like `read`. */
  ask(
    req: IMeetingConsentAskRequest,
    signal?: AbortSignal,
  ): Promise<IMeetingConsentAskResponse>;
  /** `room_consent_answer` for the host's location. Throws like `read`. */
  answer(
    req: IMeetingConsentAnswerRequest,
    signal?: AbortSignal,
  ): Promise<IMeetingConsentAnswerResponse>;
  /** A fresh request id for an ask, `[A-Za-z0-9_-]{16,64}`. */
  id(): string;
  /**
   * The display name of a contact id in the space (`request.askedBy`), or
   * undefined: then the labels' neutral `askedByUnknown` is said ("Someone
   * in this group"). Never return the id itself. Call `remap()` when the
   * names arrive later.
   */
  name?(contactId: string): string | undefined;
  /** The viewer's language (the read's and the ask's `locale`); empty: the wording's first. */
  locale?: string;
  /**
   * The label sets the app has (default `MEETING_CONSENT_LABEL_SETS`): when
   * the server has no wording in `locale` (`wording_unsupported`), the
   * client reads once more in the first of the view's `locales` a set has.
   */
  labelSets?: readonly IMeetingConsentLabels[];
  /**
   * The product's digest of the wording text in a locale, if the product
   * gives the server one (`ConsentDisclosure.TextDigests`): the hash covers
   * it. Without it the client can verify only a hash made without one.
   */
  textDigest?(d: {
    readonly wordingId: string;
    readonly locale: string;
    readonly version: number;
  }): string | undefined;
  /** Between reads while a request is open or recording is not off (default 5 s, never under 2 s). */
  intervalMs?: number;
  /** Between reads otherwise (default 15 s). */
  idleIntervalMs?: number;
  /** The longest wait after failed reads (default 60 s). */
  maxBackoffMs?: number;
  /** The longest wait between retries of a "no" or a withdrawal (default 30 s). */
  maxRetryMs?: number;
  /** Reads stop while hidden and resume at once on return. Default: the document's; `null`: always visible. */
  visibility?: IMeetingAgendaVisibility | null;
  /** 0..1 for the jitter of retries (default `Math.random`). */
  random?: () => number;
  /** WebCrypto's digest (default `crypto.subtle`). */
  subtle?: MeetingConsentDigest;
}

/**
 * How a press ended: the server's outcome, or `busy` (another one is in
 * flight: nothing was sent), `not_sent` (the request on screen changed
 * before the press, or cannot be shown: a yes is never sent then),
 * `failed` (no answer) or `aborted` (destroyed).
 */
export type MeetingConsentClientOutcome =
  | 'recorded'
  | 'replayed'
  | 'refused'
  | 'requested'
  | 'busy'
  | 'not_sent'
  | 'failed'
  | 'aborted';

/** Why there is no fresh view: a server reason or a transport failure. */
export interface IMeetingConsentClientError {
  /** `not_found`, `consent_unavailable`, `rate_limited`, `invalid_request`, `service_unavailable` or `network`. */
  readonly reason: string;
  readonly status?: number;
}

/** The server allows 60 reads a minute per user across devices: one device reads at most every 2 s. */
export const MEETING_CONSENT_MIN_INTERVAL_MS = 2000;

const REQUEST_ID = /^[A-Za-z0-9_-]{16,64}$/;

/** Refusals that mean "what you answered is not what is asked now". */
const CHANGED: readonly string[] = [
  'stale_disclosure',
  'state_changed',
  'no_request',
  'scope_not_offered',
];

const MINE: Record<MeetingConsentWireMine, MeetingConsentMine | undefined> = {
  none: undefined,
  answer_needed: 'needed',
  yes_series: 'series',
  yes_call: 'call',
  no_series: 'no-series',
  no_call: 'no-call',
  series_except_call: 'series-except-call',
  withdrawn: 'withdrawn',
};

/** The wire choice of what the consent component emitted. */
export function meetingConsentWireChoice(
  e: IMeetingConsentAnswer | IMeetingConsentWithdrawal,
): MeetingConsentWireChoice {
  if (!('answer' in e)) {
    return e.scope.kind === 'call' ? 'withdraw_call' : 'withdraw_series';
  }
  if (e.answer === 'yes') {
    return e.scope.kind === 'series' ? 'yes_series' : 'yes_call';
  }
  return e.scope.kind === 'call' ? 'no_call' : 'no_series';
}

function transportError(e: unknown): IMeetingConsentClientError {
  const t = (
    e && typeof e === 'object' ? e : {}
  ) as IMeetingConsentTransportError;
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
  const r = (e as IMeetingConsentTransportError | undefined)?.retryAfter;
  return typeof r === 'number' && r > 0 ? r * 1000 : 0;
}

const EMPTY_OCCURRENCE: IMeetingConsentOccurrence = {
  id: '',
  revision: '',
  start: '',
};

/** A disclosure the app cannot show (the server sent none in this locale). */
const NO_DISCLOSURE: IMeetingConsentDisclosure = {
  wordingId: '',
  locale: '',
  version: 0,
  hash: '',
  kind: 'group',
  facts: {} as IMeetingConsentFacts,
};

function uiDisclosure(
  d: IMeetingConsentWireDisclosure | null,
): IMeetingConsentDisclosure {
  if (!d) return NO_DISCLOSURE;
  return { ...d, facts: d.facts as unknown as IMeetingConsentFacts };
}

/**
 * The recording-consent client: a plain class (no Angular DI; it exposes
 * signals) that the host creates per room, with its own transport. The
 * server is the reference; the client derives no consent of its own.
 *
 * - Reads every `intervalMs` (5 s) while a request is open or recording is
 *   not off, every `idleIntervalMs` (15 s) otherwise, never more often than
 *   every 2 s, with the last `etag` (`notModified` changes nothing). It
 *   backs off after failures, waits out a 429's `Retry-After`, stops while
 *   the tab is hidden and reads at once on return. The newest answer wins
 *   by the order requests were sent.
 * - `state` is the consent component's view model, mapped from the view:
 *   `mine` renamed (`answer_needed` → `needed`, `yes_series` → `series`, …,
 *   `no_series` / `no_call` → `no-series` / `no-call`; `none` shows no
 *   request), `askedBy` resolved through `name` ('' when unknown: the
 *   labels' neutral words), and a request whose disclosure hash the client
 *   cannot reproduce marked `unverified` (the "can't be shown" line). With
 *   no open request but a yes in force, a `withdrawOnly` request built from
 *   the view's disclosure lets the person take the yes back.
 * - `answer(e)` sends what the component emitted: the wire `choice`, the
 *   disclosure the prompt showed (a call request's own), the view's
 *   `occurrence` and `basedOnSeq`, and the open request's `requestId`.
 *   One press at a time (`pending`); a second gets `busy`.
 *   - A yes is sent once and never resubmitted. Refused as
 *     `stale_disclosure`, `state_changed`, `no_request` or
 *     `scope_not_offered`, the fresh view is adopted and `notice` is
 *     `changed` ("Your answer was not saved. The recording request changed.
 *     Please read it again."). A yes whose request changed on screen since
 *     it was drawn, or that is `unverified`, is not sent (`not_sent`).
 *   - A "no" or a withdrawal is retried with the SAME body until it is
 *     stored (a 503 `not_persisted`, held or not, a 503, a 429 or no
 *     answer), waiting at least `Retry-After`, doubling up to `maxRetryMs`;
 *     `notice` is `retrying` meanwhile ("Not saved yet — retrying. Recording
 *     stays off."), the same words for `held` true and false. Reads go on
 *     between retries. Only `destroy()` (or a 400) stops it.
 * - `ask(scope)` sends `room_consent_request` with a fresh request id, and
 *   the same id on its retries (no answer or a 503, twice at most).
 * - `destroy()` aborts everything and clears every timer: a "no" still
 *   being retried is then lost on this device (keep the client for the
 *   room's life).
 */
export class MeetingConsentClient {
  private readonly viewSig = signal<IMeetingConsentView | undefined>(undefined);
  private readonly stateSig = signal<IMeetingConsentState | undefined>(
    undefined,
  );
  private readonly errorSig = signal<IMeetingConsentClientError | undefined>(
    undefined,
  );
  private readonly noticeSig = signal<MeetingConsentNotice | undefined>(
    undefined,
  );
  private readonly pendingSig = signal(false);

  /** The viewer's latest view as the server sent it; `undefined` before the first and after a reason. */
  readonly view: Signal<IMeetingConsentView | undefined> =
    this.viewSig.asReadonly();
  /** The consent component's and the status line's `state`; `undefined` without a view. */
  readonly state: Signal<IMeetingConsentState | undefined> =
    this.stateSig.asReadonly();
  /** Why the last read or press brought no view (`not_found`, `consent_unavailable`, a transport reason). */
  readonly error: Signal<IMeetingConsentClientError | undefined> =
    this.errorSig.asReadonly();
  /** What to tell the person about their last press: the component's `notice`. */
  readonly notice: Signal<MeetingConsentNotice | undefined> =
    this.noticeSig.asReadonly();
  /** A press is on its way or being retried: the component's `pending`. */
  readonly pending: Signal<boolean> = this.pendingSig.asReadonly();
  /** The viewer may ask for recording (the server's `canRequest`). */
  readonly canRequest: Signal<boolean> = computed(
    () => this.viewSig()?.canRequest === true,
  );
  /** The label set for the view's wording, if the app has it. */
  readonly labels: Signal<IMeetingConsentLabels | undefined> = computed(() => {
    const d =
      this.stateSig()?.request?.disclosure ??
      this.viewSig()?.disclosure ??
      undefined;
    return d ? consentLabelsFor(d, this.labelSets) : undefined;
  });

  private readonly random: () => number;
  private readonly visibility: IMeetingAgendaVisibility | undefined;
  private readonly labelSets: readonly IMeetingConsentLabels[];
  private readonly hashes = new Map<string, Promise<string>>();
  private locale: string | undefined;
  private triedLocale = false;
  private sent = 0;
  private adopted = 0;
  private mapped = 0;
  private failures = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readCtl: AbortController | undefined;
  private pressCtl: AbortController | undefined;
  /** A request of a press is on the wire (reads wait). */
  private sending = false;
  private unsubscribe: (() => void) | undefined;
  private started = false;
  private destroyed = false;

  constructor(private readonly o: IMeetingConsentClientOptions) {
    this.random = o.random ?? Math.random;
    this.visibility =
      o.visibility === null
        ? undefined
        : (o.visibility ?? documentAgendaVisibility());
    this.labelSets = o.labelSets ?? MEETING_CONSENT_LABEL_SETS;
    this.locale = o.locale || undefined;
  }

  /** Starts reading (at once, when visible). */
  start(): void {
    if (this.started || this.destroyed) return;
    this.started = true;
    this.unsubscribe = this.visibility?.subscribe(() => this.onVisibility());
    if (!this.hidden()) void this.poll();
  }

  /** Reads now, unless a read or a press is on the wire. */
  refresh(): void {
    if (this.started && !this.hidden()) void this.poll();
  }

  /** Maps the current view again (for example once the host's names arrived). */
  remap(): Promise<void> {
    const v = this.viewSig();
    return v ? this.map(v) : Promise.resolve();
  }

  /** Forgets the notice (the person closed it). A retry in progress sets it again. */
  dismissNotice(): void {
    this.noticeSig.set(undefined);
  }

  /** Sends what the consent component emitted (`answered` or `withdrawn`). See the class notes. */
  async answer(
    e: IMeetingConsentAnswer | IMeetingConsentWithdrawal,
  ): Promise<MeetingConsentClientOutcome> {
    if (this.destroyed) return 'aborted';
    if (this.pendingSig()) return 'busy';
    const view = this.viewSig();
    const choice = meetingConsentWireChoice(e);
    const yes = choice.startsWith('yes_');
    const shown = this.stateSig()?.request;
    if (yes) {
      // Never a yes to something other than what the server asks now.
      const asked = view?.request?.disclosure;
      if (
        !view ||
        !asked ||
        !shown ||
        shown.unverified ||
        shown.withdrawOnly ||
        asked.hash !== e.disclosure.hash ||
        view.request?.requestId !== e.requestId
      ) {
        this.noticeSig.set('changed');
        return 'not_sent';
      }
    }
    const requestId = view?.request?.requestId;
    const body: IMeetingConsentAnswerRequest = {
      ...(requestId ? { requestId } : {}),
      choice,
      basedOnSeq: view?.basedOnSeq ?? 0,
      disclosure: meetingConsentDisclosureRef(e.disclosure),
      occurrence: view?.occurrence ?? EMPTY_OCCURRENCE,
    };
    this.pendingSig.set(true);
    this.noticeSig.set(undefined);
    const ctl = new AbortController();
    this.pressCtl = ctl;
    try {
      return yes ? await this.sendYes(body, ctl) : await this.sendNo(body, ctl);
    } finally {
      if (this.pressCtl === ctl) this.pressCtl = undefined;
      if (!this.destroyed) {
        this.pendingSig.set(false);
        this.schedule(this.cadence());
      }
    }
  }

  /** Asks the others to agree to recording (`room_consent_request`). */
  async ask(scope: MeetingConsentScope): Promise<MeetingConsentClientOutcome> {
    if (this.destroyed) return 'aborted';
    if (this.pendingSig()) return 'busy';
    const requestID = this.o.id();
    if (!REQUEST_ID.test(requestID)) {
      throw new Error(
        'MeetingConsentClient: id() must match [A-Za-z0-9_-]{16,64}',
      );
    }
    const req: IMeetingConsentAskRequest = {
      requestID,
      scope,
      ...(this.locale ? { locale: this.locale } : {}),
    };
    this.pendingSig.set(true);
    this.noticeSig.set(undefined);
    const ctl = new AbortController();
    this.pressCtl = ctl;
    try {
      for (let attempt = 0; ; attempt++) {
        try {
          const res = await this.wire(
            () => this.o.ask(req, ctl.signal),
            ctl,
            (r) => r.view,
          );
          if (res.outcome === 'requested') return 'requested';
          this.noticeSig.set(
            res.reason === 'request_open'
              ? 'ask_open'
              : res.reason === 'request_limit'
                ? 'ask_limit'
                : 'ask_not_sent',
          );
          return 'refused';
        } catch (e) {
          if (this.destroyed || ctl.signal.aborted) return 'aborted';
          const err = transportError(e);
          const again =
            attempt < 2 &&
            (err.reason === 'network' || err.reason === 'service_unavailable');
          if (!again) {
            this.errorSig.set(err);
            this.noticeSig.set(
              err.reason === 'rate_limited' ? 'too_many' : 'ask_not_sent',
            );
            return 'failed';
          }
          await this.sleep(this.retryDelay(e, attempt), ctl.signal);
        }
      }
    } catch {
      return 'aborted';
    } finally {
      if (this.pressCtl === ctl) this.pressCtl = undefined;
      if (!this.destroyed) {
        this.pendingSig.set(false);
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
    this.pressCtl?.abort();
    this.unsubscribe?.();
    this.pendingSig.set(false);
  }

  private async sendYes(
    body: IMeetingConsentAnswerRequest,
    ctl: AbortController,
  ): Promise<MeetingConsentClientOutcome> {
    try {
      const res = await this.wire(
        () => this.o.answer(body, ctl.signal),
        ctl,
        (r) => r.view,
      );
      if (res.outcome !== 'refused') return res.outcome;
      this.noticeSig.set(this.refusalNotice(res.reason));
      return 'refused';
    } catch (e) {
      if (this.destroyed || ctl.signal.aborted) return 'aborted';
      const err = transportError(e);
      this.errorSig.set(err);
      this.noticeSig.set(
        err.reason === 'rate_limited' ? 'too_many' : 'not_saved',
      );
      return 'failed';
    }
  }

  /** A "no" or a withdrawal: the same body until it is stored. */
  private async sendNo(
    body: IMeetingConsentAnswerRequest,
    ctl: AbortController,
  ): Promise<MeetingConsentClientOutcome> {
    for (let attempt = 0; ; attempt++) {
      try {
        const res = await this.wire(
          () => this.o.answer(body, ctl.signal),
          ctl,
          (r) => r.view,
        );
        this.noticeSig.set(
          res.outcome === 'refused'
            ? this.refusalNotice(res.reason)
            : undefined,
        );
        return res.outcome;
      } catch (e) {
        if (this.destroyed || ctl.signal.aborted) return 'aborted';
        const err = transportError(e);
        if (err.reason === 'invalid_request') {
          this.errorSig.set(err);
          this.noticeSig.set('not_saved');
          return 'failed';
        }
        // Not stored (or not known to be): the room may record otherwise.
        this.noticeSig.set('retrying');
        // Reads go on meanwhile (the recording line stays current).
        this.schedule(this.cadence());
        try {
          await this.sleep(this.retryDelay(e, attempt), ctl.signal);
        } catch {
          return 'aborted';
        }
      }
    }
  }

  private refusalNotice(
    reason: MeetingConsentReason | undefined,
  ): MeetingConsentNotice {
    if (reason && CHANGED.includes(reason)) return 'changed';
    return reason === 'consent_unavailable' ? 'unavailable' : 'not_saved';
  }

  /** One request of a press; its view is adopted like a read's. */
  private async wire<R>(
    send: () => Promise<R>,
    ctl: AbortController,
    viewOf: (r: R) => MeetingConsentReadResponse | undefined,
  ): Promise<R> {
    const seq = ++this.sent;
    this.sending = true;
    clearTimeout(this.timer);
    try {
      const res = await send();
      if (this.destroyed || ctl.signal.aborted) throw new Error('aborted');
      await this.accept(viewOf(res), seq);
      return res;
    } finally {
      this.sending = false;
    }
  }

  /** At least `Retry-After`, doubling with jitter up to `maxRetryMs`. */
  private retryDelay(e: unknown, attempt: number): number {
    const max = Math.max(1000, this.o.maxRetryMs ?? 30000);
    const grown = Math.min(max, 1000 * 2 ** Math.min(attempt, 10));
    const jittered = Math.round(grown * (0.8 + 0.4 * this.random()));
    return Math.max(jittered, retryAfterMs(e));
  }

  private hidden(): boolean {
    return !!this.visibility?.hidden();
  }

  private onVisibility(): void {
    if (this.destroyed) return;
    if (this.hidden()) clearTimeout(this.timer);
    else void this.poll();
  }

  private schedule(delay: number): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.destroyed || !this.started || this.hidden() || this.sending) {
      return;
    }
    this.timer = setTimeout(() => void this.poll(), delay);
  }

  private cadence(): number {
    const v = this.viewSig();
    const busy = Math.max(
      MEETING_CONSENT_MIN_INTERVAL_MS,
      this.o.intervalMs ?? 5000,
    );
    const idle = Math.max(busy, this.o.idleIntervalMs ?? 15000);
    return v && (v.request || v.recording !== 'off') ? busy : idle;
  }

  private backoff(e: unknown): number {
    const max = this.o.maxBackoffMs ?? 60000;
    const grown = Math.min(
      max,
      this.cadence() * 2 ** Math.min(this.failures, 10),
    );
    const jittered = Math.round(grown * (0.8 + 0.4 * this.random()));
    return Math.max(jittered, retryAfterMs(e), MEETING_CONSENT_MIN_INTERVAL_MS);
  }

  private async poll(): Promise<void> {
    if (this.destroyed || this.readCtl || this.sending) return;
    clearTimeout(this.timer);
    const ctl = new AbortController();
    this.readCtl = ctl;
    const seq = ++this.sent;
    const etag = this.viewSig()?.etag;
    const req: IMeetingConsentReadRequest = {
      ...(this.locale ? { locale: this.locale } : {}),
      ...(etag ? { etag } : {}),
    };
    try {
      const body = await this.o.read(req, ctl.signal);
      if (this.destroyed || ctl.signal.aborted) return;
      this.failures = 0;
      this.readCtl = undefined;
      const again = await this.accept(body, seq);
      if (again) return void this.poll();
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

  /**
   * Adopts an answer, newest by send order; an equal etag changes nothing.
   * True when the view's locale is unsupported and another one the app has
   * should be read at once.
   */
  private async accept(
    body: MeetingConsentReadResponse | undefined,
    seq: number,
  ): Promise<boolean> {
    if (isMeetingConsentNotModified(body)) {
      if (seq > this.adopted) {
        this.adopted = seq;
        this.errorSig.set(undefined);
      }
      return false;
    }
    if (isMeetingConsentView(body)) {
      if (seq <= this.adopted) return false;
      this.adopted = seq;
      this.errorSig.set(undefined);
      if (body.reason === 'wording_unsupported' && !this.triedLocale) {
        const has = body.locales.find((l) =>
          this.labelSets.some((s) => s.locale.toLowerCase() === l),
        );
        this.triedLocale = true;
        if (has && has !== this.locale) {
          this.locale = has;
          return true;
        }
      }
      const cur = this.viewSig();
      if (cur && body.etag && cur.etag === body.etag) return false;
      this.viewSig.set(body);
      await this.map(body);
      return false;
    }
    if (seq <= this.adopted || !isMeetingConsentReasonView(body)) return false;
    this.adopted = seq;
    this.viewSig.set(undefined);
    this.stateSig.set(undefined);
    this.errorSig.set({ reason: body.reason });
    return false;
  }

  /** The view as the component's state; only the newest mapping lands. */
  private async map(v: IMeetingConsentView): Promise<void> {
    const n = ++this.mapped;
    const state = await this.toState(v);
    if (n === this.mapped && !this.destroyed && this.viewSig() === v) {
      this.stateSig.set(state);
    }
  }

  private async toState(v: IMeetingConsentView): Promise<IMeetingConsentState> {
    const mine = MINE[v.mine];
    const base: IMeetingConsentState = {
      recording: v.recording,
      canControlRecording: v.canControlRecording,
    };
    if (!mine) return base;
    if (v.request) {
      return {
        ...base,
        mine,
        request: await this.toRequest(v.request, v),
      };
    }
    // No open request: a yes in force can still be taken back.
    if (
      v.disclosure &&
      (v.mine === 'yes_series' ||
        v.mine === 'yes_call' ||
        v.mine === 'series_except_call')
    ) {
      const occ = v.occurrence ?? EMPTY_OCCURRENCE;
      return {
        ...base,
        mine,
        request: {
          scope: v.mine === 'yes_call' ? 'call' : 'series',
          askedBy: '',
          occurrenceId: occ.id,
          occurrenceStart: occ.start,
          disclosure: uiDisclosure(v.disclosure),
          withdrawOnly: true,
        },
      };
    }
    return { ...base, mine };
  }

  private async toRequest(
    r: IMeetingConsentWireRequest,
    v: IMeetingConsentView,
  ): Promise<IMeetingConsentRequest> {
    const name = this.o.name?.(r.askedBy)?.trim();
    const request: IMeetingConsentRequest = {
      requestId: r.requestId,
      scope: r.scope,
      askedBy: name && name !== r.askedBy ? name : '',
      occurrenceId: r.occurrenceId,
      occurrenceStart: r.occurrenceStart,
      disclosure: uiDisclosure(r.disclosure),
    };
    // No wording in this locale (`wording_unsupported`): nothing to show.
    if (!r.disclosure) return { ...request, unverified: true };
    return (await this.verified(r, v))
      ? request
      : { ...request, unverified: true };
  }

  /** The client reproduces the server's hash of what it would show. */
  private async verified(
    r: IMeetingConsentWireRequest,
    v: IMeetingConsentView,
  ): Promise<boolean> {
    const d = r.disclosure;
    if (!d) return false;
    const occ = v.occurrence;
    if (r.scope === 'call' && (!occ || occ.id !== r.occurrenceId)) {
      return false;
    }
    try {
      const textDigest = this.o.textDigest?.({
        wordingId: d.wordingId,
        locale: d.locale,
        version: d.version,
      });
      const input = {
        wordingId: d.wordingId,
        locale: d.locale,
        version: d.version,
        kind: d.kind,
        facts: d.facts,
        ...(textDigest ? { textDigest } : {}),
        ...(r.scope === 'call' && occ ? { occurrence: occ } : {}),
      };
      const key = JSON.stringify(input);
      let hash = this.hashes.get(key);
      if (!hash) {
        hash = meetingConsentDisclosureHash(input, this.o.subtle);
        this.hashes.set(key, hash);
      }
      return (await hash) === d.hash;
    } catch {
      return false;
    }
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
