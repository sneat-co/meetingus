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
  consentControl,
  consentRecordingState,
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

/**
 * Where a "no" or a withdrawal not stored yet is kept across a reload or
 * the client's end. Each method may throw: the client treats a throw as
 * "nothing stored". A write is read back: one that does not stick (private
 * mode, a full quota) counts as not kept, and the person is told so.
 */
export interface IMeetingConsentStorage {
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
  /**
   * Every key stored. Each reduction has its own key (one per tab and
   * press), so a client finds the kept ones by listing. Without it nothing
   * can be found after a reload: nothing counts as kept.
   */
  keys?(): readonly string[];
}

/** `localStorage`, every call wrapped in try/catch (private mode, quota, no window). */
export function localMeetingConsentStorage(): IMeetingConsentStorage {
  const ls = (): Storage | undefined => {
    try {
      return typeof localStorage === 'undefined' ? undefined : localStorage;
    } catch {
      return undefined;
    }
  };
  return {
    get: (key) => {
      try {
        return ls()?.getItem(key) ?? null;
      } catch {
        return null;
      }
    },
    set: (key, value) => {
      try {
        ls()?.setItem(key, value);
      } catch {
        // Not kept: the retry still runs while the client lives.
      }
    },
    remove: (key) => {
      try {
        ls()?.removeItem(key);
      } catch {
        // Nothing to do.
      }
    },
    keys: () => {
      try {
        const s = ls();
        if (!s) return [];
        const out: string[] = [];
        for (let i = 0; i < s.length; i++) {
          const k = s.key(i);
          if (k !== null) out.push(k);
        }
        return out;
      } catch {
        return [];
      }
    },
  };
}

/** Who and where: the key a pending reduction is kept under. */
export interface IMeetingConsentPendingKey {
  readonly spaceID: string;
  readonly meetingID: string;
  /** The signed-in user (one device may be shared). */
  readonly userID: string;
}

/** The endpoint a kept reduction goes to. */
export type MeetingConsentPendingEndpoint = 'room_consent_answer';

/**
 * What is kept of a reduction not stored yet: the exact body, its endpoint,
 * when it was made, and where and by whom. Never a yes. It never expires: a
 * held "no" or withdrawal is resumed however old it is (`createdAt` is a
 * record and the order of sending, not a deadline). It leaves only once its
 * call's server answered `recorded` or `replayed` for this exact body, or
 * once the person dismissed the notice of a refusal for good (`refused`).
 */
export interface IMeetingConsentPendingReduction {
  readonly endpoint: MeetingConsentPendingEndpoint;
  readonly body: IMeetingConsentAnswerRequest;
  /** Epoch milliseconds. */
  readonly createdAt: number;
  /** The call it was made in and the user. */
  readonly at: IMeetingConsentPendingKey;
  /**
   * Its call refused it for good (the server's reason, or `invalid_request`
   * for a 400): never sent again. It stays, and its notice shows at every
   * open, until the person dismisses that notice.
   */
  readonly refused?: string;
}

/** Where a kept reduction goes when it was made in another call (`answerElsewhere`). */
export interface IMeetingConsentPendingLocation {
  readonly spaceID: string;
  readonly meetingID: string;
}

/**
 * Key format 2. No host ever kept an entry in an earlier format (no app
 * constructed the client before it), so nothing under another prefix is
 * read, sent or removed: an id is never guessed from an ambiguous key.
 */
const PENDING_PREFIX = 'sneat.meeting.consent.pending.2:';

/** A key component: `:`, `#` and `%` escaped, so no id reaches into the next one. */
const keyPart = (id: string): string => encodeURIComponent(id);

/**
 * The storage key prefix of a location's kept reductions. Each reduction
 * is kept under `<prefix>#<operation id>`, its own key, so one tab never
 * overwrites or removes another tab's. Every id is encoded
 * (`encodeURIComponent`): `alice#second` is `alice%23second`, never a key
 * of user `alice`.
 */
export function meetingConsentPendingKey(k: IMeetingConsentPendingKey): string {
  return `${PENDING_PREFIX}${keyPart(k.spaceID)}:${keyPart(k.meetingID)}:${keyPart(k.userID)}`;
}

/** The same user, space and meeting, exactly. */
const sameAt = (
  a: IMeetingConsentPendingKey,
  b: IMeetingConsentPendingKey,
): boolean =>
  a.userID === b.userID &&
  a.spaceID === b.spaceID &&
  a.meetingID === b.meetingID;

const isText = (v: unknown): v is string => typeof v === 'string';

let nextOp = 0;

/** A key no other tab or press uses. */
function operationId(now: number): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  const r =
    c?.randomUUID?.() ??
    `${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;
  return `${now.toString(36)}-${(++nextOp).toString(36)}-${r}`;
}

/** A kept reduction as found: its own key and exact stored text. */
interface IKeptEntry {
  readonly key: string;
  readonly value: string;
  readonly kept: IMeetingConsentPendingReduction;
}

/** The page going away (`pagehide`), and a way to hear it. */
export interface IMeetingConsentPageHide {
  /** Calls `onHide` on every `pagehide`; returns the unsubscribe. */
  subscribe(onHide: () => void): () => void;
}

/** The window's `pagehide`, or none outside a browser. */
export function windowConsentPageHide(
  win: Window | undefined = typeof window === 'undefined' ? undefined : window,
): IMeetingConsentPageHide | undefined {
  if (!win) return undefined;
  return {
    subscribe: (onHide) => {
      win.addEventListener('pagehide', onHide);
      return () => win.removeEventListener('pagehide', onHide);
    },
  };
}

const REDUCTIONS: readonly MeetingConsentWireChoice[] = [
  'no_series',
  'no_call',
  'withdraw_series',
  'withdraw_call',
];

/** How much a reduction covers: one call (1) or every call (2). */
const reach = (c: MeetingConsentWireChoice): number =>
  c === 'no_series' || c === 'withdraw_series' ? 2 : 1;

/** A request that took longer than `requestTimeoutMs`: a failure to reach the server. */
const TIMED_OUT = { timedOut: true } as const;

/** A 200 read body that is no view, no `notModified` and no reason: a failed read. */
const UNRECOGNISED = { error: 'invalid_response' } as const;

/**
 * The state with the person's own "no" or withdrawal that is not stored
 * yet laid over it: they are shown as not agreeing at once (never a yes,
 * never "Everyone here agreed"), and Start is never offered meanwhile
 * (Stop stays). Only ever a reduction: never an optimistic yes.
 */
function withPending(
  s: IMeetingConsentState | undefined,
  choice: MeetingConsentWireChoice | undefined,
): IMeetingConsentState | undefined {
  if (!s || !choice) return s;
  const seriesYes = s.mine === 'series' || s.mine === 'series-except-call';
  const mine: MeetingConsentMine =
    choice === 'withdraw_series'
      ? 'withdrawn'
      : choice === 'no_series'
        ? 'no-series'
        : seriesYes
          ? 'series-except-call'
          : choice === 'withdraw_call'
            ? 'withdrawn'
            : 'no-call';
  // A take-back-only prompt has nothing left to take back once a
  // withdrawal from every call is on its way. A pending "no" keeps it: a
  // withdrawal may still replace that "no" (it takes back a yes the "no"
  // did not).
  const request =
    s.request?.withdrawOnly && choice === 'withdraw_series'
      ? undefined
      : s.request;
  return {
    ...s,
    mine,
    request,
    canControlRecording:
      !!s.canControlRecording && consentControl(s) !== 'start',
  };
}

/** A result the person must see, and the refused entry its dismissal removes. */
interface IMeetingConsentResult {
  readonly notice: MeetingConsentNotice;
  readonly entry?: IKeptEntry;
}

/**
 * The notice while a reduction retries: a withdrawal always says recording
 * stops once saved; one the browser could not keep says to stay on the page.
 */
const retryNotice = (
  b: IMeetingConsentAnswerRequest,
  kept = true,
): MeetingConsentNotice =>
  b.choice.startsWith('withdraw_')
    ? kept
      ? 'retrying_withdrawal'
      : 'retrying_withdrawal_unkept'
    : kept
      ? 'retrying'
      : 'retrying_unkept';

/** Notices of a retry still running (`notice`): they follow what is true now. Every other notice is a result (`result`). */
const RETRYING: readonly (MeetingConsentNotice | undefined)[] = [
  'retrying',
  'retrying_withdrawal',
  'retrying_unkept',
  'retrying_withdrawal_unkept',
];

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
  /**
   * After this many failed reads in a row (default 2) the last state stays
   * on screen with `recording: 'unknown'`: the pill stays, no Start, the
   * answer and its withdrawal stay. A read that succeeds puts it back.
   */
  unknownAfterFailures?: number;
  /** The longest wait between retries of a "no" or a withdrawal (default 30 s). */
  maxRetryMs?: number;
  /**
   * The shortest wait between retries while the tab is hidden (default 60 s);
   * the next retry goes at once when it shows again.
   */
  hiddenRetryMs?: number;
  /** Reads stop while hidden and resume at once on return. Default: the document's; `null`: always visible. */
  visibility?: IMeetingAgendaVisibility | null;
  /** 0..1 for the jitter of retries (default `Math.random`). */
  random?: () => number;
  /** WebCrypto's digest (default `crypto.subtle`). */
  subtle?: MeetingConsentDigest;
  /**
   * Who and where (the storage key). Without it nothing is kept: a "no"
   * still being retried is lost with the client.
   */
  pendingKey?: IMeetingConsentPendingKey;
  /** Where a pending reduction is kept (default `localMeetingConsentStorage()`; `null`: nowhere). */
  storage?: IMeetingConsentStorage | null;
  /**
   * Sends a pending reduction once as the page hides or goes away, e.g.
   * `fetch(url, {method: 'POST', body, keepalive: true})` with the
   * location and the host's auth. Optional; its errors are ignored.
   */
  sendBeaconLike?(
    endpoint: MeetingConsentPendingEndpoint,
    body: IMeetingConsentAnswerRequest,
  ): void;
  /** `pagehide` (default the window's; `null`: none). */
  pageHide?: IMeetingConsentPageHide | null;
  /**
   * `room_consent_answer` for ANOTHER call of the host (`at`): a "no" or a
   * withdrawal this user made there that is still kept on this device.
   * `start()` sends each such entry to the call it was made in (never
   * through this call's `answer`), and retries it with the same backoff as
   * this call's while the client lives, until that call's server answers
   * `recorded` or `replayed` (then it is removed) or refuses it for good
   * (then it is kept, marked, with notice `elsewhere_refused`). Meanwhile
   * the result `elsewhere_not_saved` shows. Throws like `answer`. Without it
   * such entries wait until their own call is opened again (see the README:
   * a series withdrawal is kept under the call it was made in, as the host
   * gives no series id).
   */
  answerElsewhere?(
    at: IMeetingConsentPendingLocation,
    req: IMeetingConsentAnswerRequest,
    signal?: AbortSignal,
  ): Promise<IMeetingConsentAnswerResponse>;
  /** The device clock (default `Date.now`): a kept reduction's `createdAt`. */
  now?: () => number;
  /**
   * The longest a read, ask or answer may take (default 30 s): then its
   * signal aborts and it counts as no answer (a "no" or a withdrawal is
   * sent again). A hung request never stops the retries or the reads.
   */
  requestTimeoutMs?: number;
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
  /** `not_found`, `consent_unavailable`, `rate_limited`, `invalid_request`, `service_unavailable`, `network`, or `invalid_response` (a 200 read body of no known shape). */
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
 *   - A "no" or a withdrawal is retried with the SAME body until the server
 *     answers `recorded` or `replayed` for it (a 503 `not_persisted`, held
 *     or not, a 503, a 429, no answer, a timeout, `consent_unavailable` or
 *     an outcome this build does not know: sent again), waiting at least
 *     `Retry-After`, doubling up to `maxRetryMs`; `notice` is `retrying`
 *     meanwhile ("Not saved yet — retrying. Recording stays off."), the
 *     same words for `held` true and false. A view, held or not, never
 *     counts as stored. Reads go on between retries. Only `destroy()`, or a
 *     refusal for good (any other refusal, or a 400), stops it.
 * - `ask(scope)` sends `room_consent_request` with a fresh request id, and
 *   the same id on its retries (no answer or a 503, twice at most).
 * - A "no" or a withdrawal not stored yet is kept (`storage`, under
 *   `pendingKey`: space, meeting and user): the exact body, its endpoint and
 *   when it was made, never a yes. `start()` resumes retrying it (notice
 *   `retrying`, or `retrying_withdrawal`) however old it is: a withdrawal
 *   is never dropped silently. It is removed once stored or replayed. One
 *   refused for good is kept, marked `refused` and never sent again; its
 *   result shows (at every open) until the person dismisses it, which
 *   removes it. As the page hides or goes away, it is sent once more
 *   through `sendBeaconLike`.
 * - While the person's own "no" or withdrawal is not stored, `state` shows
 *   it at once (never their old yes, never "Everyone here agreed") and
 *   offers no Start; Stop stays.
 * - A 200 read body of no known shape is a failed read (`invalid_response`).
 * - Two lines: `notice` is what a running retry says now; `result` is the
 *   oldest failure or refusal not dismissed yet (`dismissResult()`). A
 *   result never hides the retry, and a press never dismisses a result.
 * - `destroy()` aborts everything and clears every timer; a kept reduction
 *   stays kept for the next client.
 */
export class MeetingConsentClient {
  private readonly viewSig = signal<IMeetingConsentView | undefined>(undefined);
  private readonly stateSig = signal<IMeetingConsentState | undefined>(
    undefined,
  );
  private readonly errorSig = signal<IMeetingConsentClientError | undefined>(
    undefined,
  );
  /** What a retry running now says (or nothing). */
  private readonly liveNoticeSig = signal<MeetingConsentNotice | undefined>(
    undefined,
  );
  /** Results not dismissed yet (a failure, a refusal), oldest first. */
  private readonly resultsSig = signal<readonly IMeetingConsentResult[]>([]);
  private readonly pendingSig = signal(false);
  /** The choice of the person's own reduction not stored yet (the `state` overlay). */
  private readonly pendingChoiceSig = signal<
    MeetingConsentWireChoice | undefined
  >(undefined);

  /** The viewer's latest view as the server sent it; `undefined` before the first and after a reason. */
  readonly view: Signal<IMeetingConsentView | undefined> =
    this.viewSig.asReadonly();
  /**
   * The consent component's and the status line's `state`; `undefined`
   * without a view, unless a notice, a result or a press is still to be
   * shown: a refusal that also took the view (a meeting gone, `not_found`)
   * must still say what happened, so the component gets a state with
   * nothing to answer, recording unknown, and no control.
   */
  readonly state: Signal<IMeetingConsentState | undefined> = computed(() => {
    const known = this.stateSig();
    const pending = this.pendingChoiceSig();
    if (
      known ||
      !(this.liveNoticeSig() || this.resultsSig().length || pending)
    ) {
      return withPending(known, pending);
    }
    return withPending(
      { recording: 'unknown', canControlRecording: false },
      pending,
    );
  });
  /** Why the last read or press brought no view (`not_found`, `consent_unavailable`, a transport reason). */
  readonly error: Signal<IMeetingConsentClientError | undefined> =
    this.errorSig.asReadonly();
  /**
   * What a running retry says now (`retrying`, `retrying_withdrawal`, or
   * their `_unkept` forms), or nothing: the component's `notice`. Never
   * hidden by a result.
   */
  readonly notice: Signal<MeetingConsentNotice | undefined> =
    this.liveNoticeSig.asReadonly();
  /**
   * The oldest result not dismissed yet (a failure or a refusal): the
   * component's `result`, with its dismiss control (`dismissResult()`). It
   * stays while what follows happens (the next kept entry, a press). A
   * refusal of a kept "no" or withdrawal is also kept in storage, so it
   * shows again after a reload until dismissed.
   */
  readonly result: Signal<MeetingConsentNotice | undefined> = computed(
    () => this.resultsSig()[0]?.notice,
  );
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
  private readonly now: () => number;
  private readonly visibility: IMeetingAgendaVisibility | undefined;
  private readonly storage: IMeetingConsentStorage | undefined;
  private readonly pageHide: IMeetingConsentPageHide | undefined;
  /** The reduction being retried. */
  private reduction:
    | {
        readonly body: IMeetingConsentAnswerRequest;
        /** Its kept entry (none: the client keeps nothing). */
        readonly entry: IKeptEntry | undefined;
        /** Kept entries it replaced: removed once it is stored, resumed again if it is refused. */
        readonly replaced: readonly IKeptEntry[];
      }
    | undefined;
  /** Kept reductions of this call still to resume, oldest first. */
  private queue: IKeptEntry[] = [];
  /** Wakes the retries waiting while the tab was hidden. */
  private readonly wakeRetry = new Set<() => void>();
  private elsewhereCtl: AbortController | undefined;
  /** Keys of other calls' entries whose last try did not store them. */
  private readonly elsewhereFailing = new Set<string>();
  /** Sent through `sendBeaconLike` since the page last hid. */
  private beaconSent = false;
  private unsubscribeHide: (() => void) | undefined;
  private readonly labelSets: readonly IMeetingConsentLabels[];
  private readonly hashes = new Map<string, Promise<string>>();
  private locale: string | undefined;
  private triedLocale = false;
  private sent = 0;
  private adopted = 0;
  private mapped = 0;
  private failures = 0;
  /** The state on screen is the last one with `recording: 'unknown'` (failed reads, or no view). */
  private stale = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readCtl: AbortController | undefined;
  private pressCtl: AbortController | undefined;
  private unsubscribe: (() => void) | undefined;
  private started = false;
  private destroyed = false;

  constructor(private readonly o: IMeetingConsentClientOptions) {
    this.random = o.random ?? Math.random;
    this.now = o.now ?? Date.now;
    this.storage =
      o.storage === null
        ? undefined
        : (o.storage ?? localMeetingConsentStorage());
    this.pageHide =
      o.pageHide === null ? undefined : (o.pageHide ?? windowConsentPageHide());
    this.visibility =
      o.visibility === null
        ? undefined
        : (o.visibility ?? documentAgendaVisibility());
    this.labelSets = o.labelSets ?? MEETING_CONSENT_LABEL_SETS;
    this.locale = o.locale || undefined;
  }

  /**
   * Starts reading (at once, when visible), and resumes retrying a "no" or
   * a withdrawal kept from before a reload, however old (it never expires).
   */
  start(): void {
    if (this.started || this.destroyed) return;
    this.started = true;
    this.unsubscribe = this.visibility?.subscribe(() => this.onVisibility());
    this.unsubscribeHide = this.pageHide?.subscribe(() => this.onHide());
    if (!this.hidden()) void this.poll();
    const { here, elsewhere, refused } = this.loadPending();
    if (refused.length) this.resultsSig.set([...this.resultsSig(), ...refused]);
    this.queue = here;
    this.next();
    this.sendElsewhere(elsewhere);
  }

  /** Reads now, unless a read or a press is on the wire. */
  refresh(): void {
    if (this.started && !this.hidden()) void this.poll();
  }

  /** Maps the current view again (for example once the host's names arrived). */
  async remap(): Promise<void> {
    const v = this.viewSig();
    if (!v) return;
    await this.map(v);
    // Names change nothing the server said: a state shown as unknown after
    // failed reads stays unknown until a read confirms it.
    if (this.stale) this.unknown();
  }

  /**
   * The person saw the result and closed it: the next one not dismissed yet
   * shows. A refused "no" or withdrawal it spoke of is removed from storage
   * now (only while it is still the entry written).
   */
  dismissResult(): void {
    const [first, ...rest] = this.resultsSig();
    if (!first) return;
    this.resultsSig.set(rest);
    if (first.entry?.kept.refused) this.removeEntry(first.entry);
  }

  /**
   * Sets the notice: a retry's (or none, once settled) is the live line; a
   * result joins the ones not dismissed yet, so nothing that follows (the
   * next kept entry, a press, a retry) can erase or hide it.
   */
  private say(n: MeetingConsentNotice | undefined): void {
    if (RETRYING.includes(n) || n === undefined) {
      this.liveNoticeSig.set(n);
      return;
    }
    this.addResult(n);
  }

  /** A result; one without an entry is not repeated right after itself. */
  private addResult(notice: MeetingConsentNotice, entry?: IKeptEntry): void {
    const results = this.resultsSig();
    const last = results[results.length - 1];
    if (!entry && last && !last.entry && last.notice === notice) return;
    this.resultsSig.set([...results, { notice, ...(entry ? { entry } : {}) }]);
  }

  /** A new press: its own retry notice follows (results stay until dismissed). */
  private pressed(): void {
    this.liveNoticeSig.set(undefined);
  }

  /** Sends what the consent component emitted (`answered` or `withdrawn`). See the class notes. */
  async answer(
    e: IMeetingConsentAnswer | IMeetingConsentWithdrawal,
  ): Promise<MeetingConsentClientOutcome> {
    if (this.destroyed) return 'aborted';
    const choice = meetingConsentWireChoice(e);
    if (this.pendingSig()) {
      // Only a reduction that covers more replaces one still retrying
      // (a "no" to this call, then a withdrawal from every call).
      // A withdrawal also replaces a "no" of the same reach (one resumed
      // from another tab, say): it takes back a yes the "no" did not.
      const r = this.reduction;
      const wider =
        !!r &&
        REDUCTIONS.includes(choice) &&
        (reach(choice) > reach(r.body.choice) ||
          (reach(choice) === reach(r.body.choice) &&
            choice.startsWith('withdraw_') &&
            r.body.choice.startsWith('no_')));
      if (!wider) return 'busy';
      this.pressCtl?.abort();
    }
    const view = this.viewSig();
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
        this.pressed();
        this.say('changed');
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
    this.pressed();
    const ctl = new AbortController();
    this.pressCtl = ctl;
    try {
      return yes ? await this.sendYes(body, ctl) : await this.sendNo(body, ctl);
    } finally {
      this.release(ctl);
    }
  }

  /** Resumes the next kept reduction of this call, if nothing else is on its way. */
  private next(): void {
    if (this.destroyed || this.pendingSig()) return;
    const e = this.queue.shift();
    if (e) void this.resume(e);
  }

  /**
   * Kept reductions of this user made in other calls of the host: each sent
   * to its own call through `answerElsewhere`, all at once (one that hangs
   * or fails never holds up another), and retried with this call's backoff
   * while the client lives. Removed only once stored or replayed there; a
   * refusal for good (any refusal but `consent_unavailable`, or a 400)
   * keeps it, marked, with the result `elsewhere_refused`. While any is not
   * stored, the result `elsewhere_not_saved` shows (once; it goes when none
   * is left failing).
   */
  private sendElsewhere(entries: readonly IKeptEntry[]): void {
    const send = this.o.answerElsewhere;
    if (!send || !entries.length) return;
    const ctl = new AbortController();
    this.elsewhereCtl = ctl;
    for (const e of entries) void this.retryElsewhere(e, send, ctl.signal);
  }

  private async retryElsewhere(
    e: IKeptEntry,
    send: NonNullable<IMeetingConsentClientOptions['answerElsewhere']>,
    abort: AbortSignal,
  ): Promise<void> {
    const at = { spaceID: e.kept.at.spaceID, meetingID: e.kept.at.meetingID };
    for (let attempt = 0; ; attempt++) {
      let failure: unknown;
      let refused: string | undefined;
      try {
        // Its view is that call's, not this one's: nothing of it is adopted.
        const res = await this.bounded(
          (s) => send.call(this.o, at, e.kept.body, s),
          abort,
        );
        if (abort.aborted) return;
        if (res?.outcome === 'recorded' || res?.outcome === 'replayed') {
          this.removeEntry(e);
          this.elsewhereSettled(e);
          return;
        }
        if (
          res?.outcome === 'refused' &&
          res.reason !== 'consent_unavailable'
        ) {
          refused = res.reason ?? 'refused';
        }
      } catch (x) {
        if (abort.aborted) return;
        if (transportError(x).reason === 'invalid_request') {
          refused = 'invalid_request';
        }
        failure = x;
      }
      if (refused) {
        this.elsewhereSettled(e);
        this.addResult('elsewhere_refused', this.markRefused(e, refused));
        return;
      }
      if (!this.elsewhereFailing.size) this.addResult('elsewhere_not_saved');
      this.elsewhereFailing.add(e.key);
      try {
        await this.sleepRetry(this.retryDelay(failure, attempt), abort);
      } catch {
        return;
      }
    }
  }

  /** An entry of another call is done: once none is failing, "not saved yet" is no longer true. */
  private elsewhereSettled(e: IKeptEntry): void {
    this.elsewhereFailing.delete(e.key);
    if (this.elsewhereFailing.size) return;
    const results = this.resultsSig();
    const left = results.filter((r) => r.notice !== 'elsewhere_not_saved');
    if (left.length !== results.length) this.resultsSig.set(left);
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
    this.pressed();
    const ctl = new AbortController();
    this.pressCtl = ctl;
    try {
      for (let attempt = 0; ; attempt++) {
        try {
          const res = await this.wire(
            (signal) => this.o.ask(req, signal),
            ctl,
            (r) => r.view,
          );
          if (res.outcome === 'requested') return 'requested';
          this.say(
            res.reason === 'request_open'
              ? 'ask_open'
              : res.reason === 'request_limit'
                ? 'ask_limit'
                : res.reason === 'not_allowed'
                  ? 'ask_not_allowed'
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
            this.say(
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
    this.elsewhereCtl?.abort();
    this.unsubscribe?.();
    this.unsubscribeHide?.();
    this.pendingSig.set(false);
    this.pendingChoiceSig.set(undefined);
    // A kept reduction stays kept: the next client resumes it.
  }

  /** Retries a kept reduction as if just pressed (the same body). */
  private async resume(e: IKeptEntry): Promise<MeetingConsentClientOutcome> {
    this.pendingSig.set(true);
    this.say(retryNotice(e.kept.body));
    const ctl = new AbortController();
    this.pressCtl = ctl;
    try {
      return await this.sendNo(e.kept.body, ctl, e);
    } finally {
      this.release(ctl);
    }
  }

  /** A press is over; a press that replaced it keeps `pending`. The next kept one follows. */
  private release(ctl: AbortController): void {
    if (this.pressCtl !== ctl) return;
    this.pressCtl = undefined;
    if (!this.destroyed) {
      this.pendingSig.set(false);
      this.schedule(this.cadence());
      this.next();
    }
  }

  private storageKey(): string | undefined {
    const k = this.o.pendingKey;
    return this.storage && k ? meetingConsentPendingKey(k) : undefined;
  }

  /** The entry is in storage as written (read back: a write may not stick). */
  private holds(e: IKeptEntry): boolean {
    try {
      return this.storage?.get(e.key) === e.value;
    } catch {
      return false;
    }
  }

  /**
   * The entry of a reduction (never a yes) under its own key, written now
   * if the browser can. Undefined only without a key. Whether it is kept
   * is asked again before every retry (`keep`): a first write that failed
   * sticks once storage works again.
   */
  private savePending(
    body: IMeetingConsentAnswerRequest,
  ): IKeptEntry | undefined {
    const key = this.storageKey();
    const at = this.o.pendingKey;
    if (!key || !at || !REDUCTIONS.includes(body.choice)) return undefined;
    const kept: IMeetingConsentPendingReduction = {
      endpoint: 'room_consent_answer',
      body,
      createdAt: this.now(),
      at: { spaceID: at.spaceID, meetingID: at.meetingID, userID: at.userID },
    };
    const e: IKeptEntry = {
      key: `${key}#${operationId(kept.createdAt)}`,
      value: JSON.stringify(kept),
      kept,
    };
    // Kept now if the browser can; written again before every retry.
    this.keep(e);
    return e;
  }

  /**
   * Writes the entry again if it is gone (storage cleared); true when it is
   * kept and a reload would find it (the listing works and names it).
   */
  private keep(e: IKeptEntry): boolean {
    if (!this.storage?.keys) return false;
    if (!this.holds(e)) {
      try {
        this.storage.set(e.key, e.value);
      } catch {
        return false;
      }
      if (!this.holds(e)) return false;
    }
    try {
      return this.storage.keys().includes(e.key);
    } catch {
      return false;
    }
  }

  /** Removes exactly this entry, and only while it is still the one written. */
  private removeEntry(e: {
    readonly key: string;
    readonly value: string;
  }): void {
    try {
      if (this.storage?.get(e.key) === e.value) this.storage.remove(e.key);
    } catch {
      // Nothing to do.
    }
  }

  /**
   * A kept entry this build knows how to send: its endpoint, a reduction,
   * and a stored identity. Anything else (a newer build's endpoint or
   * choice, say) is left as it is.
   */
  private known(v: unknown): v is IMeetingConsentPendingReduction {
    const k = v as Partial<IMeetingConsentPendingReduction> | null;
    const at = k?.at as Partial<IMeetingConsentPendingKey> | undefined;
    return (
      !!k &&
      k.endpoint === 'room_consent_answer' &&
      !!k.body &&
      REDUCTIONS.includes(k.body.choice) &&
      !!at &&
      isText(at.spaceID) &&
      isText(at.meetingID) &&
      // `at.userID` must equal this user's (checked by the caller).
      (k.refused === undefined || isText(k.refused))
    );
  }

  /**
   * The kept reductions of this user, oldest first: this call's to resume
   * (`here`), other calls' to send there (`elsewhere`), and those refused
   * for good, as results (`refused`). Only key format 2 is read, and only
   * an entry whose key is exactly the one its stored `at` gives, with this
   * user's id: another user's entries, and keys of any other shape, are
   * never read as theirs. Never dropped by age: a withdrawal must never be
   * dropped silently, and a "no" sent late is still safe (no answer is no
   * consent). Removed here only: unparseable text, or a kept yes, under
   * this user's own key. Without a listing (`keys()`) nothing is found.
   */
  private loadPending(): {
    here: IKeptEntry[];
    elsewhere: IKeptEntry[];
    refused: IMeetingConsentResult[];
  } {
    const here: IKeptEntry[] = [];
    const elsewhere: IKeptEntry[] = [];
    const refused: { r: IMeetingConsentResult; at: number }[] = [];
    const empty = { here, elsewhere, refused: [] };
    const mine = this.storageKey();
    const me = this.o.pendingKey;
    if (!mine || !me || !this.storage?.keys) return empty;
    let keys: readonly string[];
    try {
      keys = this.storage.keys();
    } catch {
      return empty;
    }
    for (const key of keys) {
      if (!key.startsWith(PENDING_PREFIX)) continue;
      const ours = key.startsWith(`${mine}#`);
      let value: string | null;
      try {
        value = this.storage.get(key);
      } catch {
        continue;
      }
      if (value === null) continue;
      let raw: unknown;
      try {
        raw = JSON.parse(value);
      } catch {
        raw = undefined;
      }
      const choice = (raw as { body?: { choice?: unknown } } | null)?.body
        ?.choice;
      if (!raw || typeof raw !== 'object') {
        // Could never be sent: unparseable.
        if (ours) this.removeEntry({ key, value });
        continue;
      }
      if (isText(choice) && choice.startsWith('yes_')) {
        // A yes is never kept, so never resumed.
        if (ours) this.removeEntry({ key, value });
        continue;
      }
      if (!this.known(raw)) continue;
      const kept = raw;
      if (
        kept.at.userID !== me.userID ||
        !key.startsWith(`${meetingConsentPendingKey(kept.at)}#`)
      ) {
        continue;
      }
      const e: IKeptEntry = { key, value, kept };
      const here_ = sameAt(kept.at, me);
      if (kept.refused) {
        refused.push({
          r: {
            notice: here_
              ? this.refusalNotice(kept.refused as MeetingConsentReason)
              : 'elsewhere_refused',
            entry: e,
          },
          at: kept.createdAt || 0,
        });
      } else (here_ ? here : elsewhere).push(e);
    }
    const order = (a: IKeptEntry, b: IKeptEntry) =>
      (a.kept.createdAt || 0) - (b.kept.createdAt || 0);
    return {
      here: here.sort(order),
      elsewhere: elsewhere.sort(order),
      refused: refused.sort((a, b) => a.at - b.at).map((x) => x.r),
    };
  }

  /**
   * Marks a kept entry refused for good (written only while storage still
   * holds this entry as written, or nothing under its key): never sent
   * again, its result shown until dismissed. Returns the entry as it is now.
   */
  private markRefused(e: IKeptEntry, reason: string): IKeptEntry {
    const kept: IMeetingConsentPendingReduction = {
      ...e.kept,
      refused: reason,
    };
    const marked: IKeptEntry = {
      key: e.key,
      value: JSON.stringify(kept),
      kept,
    };
    try {
      const now = this.storage?.get(e.key);
      if (now !== e.value && now !== null) return e;
      this.storage?.set(e.key, marked.value);
    } catch {
      return e;
    }
    return marked;
  }

  /** Hidden or going away: the pending reduction once more, through the host's keepalive hook. */
  private onHide(): void {
    const r = this.reduction;
    if (this.destroyed || !r || this.beaconSent || !this.o.sendBeaconLike) {
      return;
    }
    this.beaconSent = true;
    try {
      this.o.sendBeaconLike('room_consent_answer', r.body);
    } catch {
      // The retries go on.
    }
  }

  private async sendYes(
    body: IMeetingConsentAnswerRequest,
    ctl: AbortController,
  ): Promise<MeetingConsentClientOutcome> {
    try {
      const res = await this.wire(
        (signal) => this.o.answer(body, signal),
        ctl,
        (r) => r.view,
      );
      if (res.outcome !== 'refused') return res.outcome;
      this.say(this.refusalNotice(res.reason));
      return 'refused';
    } catch (e) {
      if (this.destroyed || ctl.signal.aborted) return 'aborted';
      const err = transportError(e);
      this.errorSig.set(err);
      this.say(err.reason === 'rate_limited' ? 'too_many' : 'not_saved');
      return 'failed';
    }
  }

  /**
   * A "no" or a withdrawal: kept (see `pendingKey`) and sent with the same
   * body until the server answers `recorded` or `replayed` for it, or
   * refuses it for good. `resumed`: the kept entry it was loaded from.
   */
  private async sendNo(
    body: IMeetingConsentAnswerRequest,
    ctl: AbortController,
    resumed?: IKeptEntry,
  ): Promise<MeetingConsentClientOutcome> {
    const prev = this.reduction;
    const replaced = prev
      ? [...prev.replaced, ...(prev.entry ? [prev.entry] : [])]
      : [];
    const reduction = {
      body,
      entry: resumed ?? this.savePending(body),
      replaced,
    };
    this.reduction = reduction;
    this.pendingChoiceSig.set(body.choice);
    this.beaconSent = false;
    /**
     * Kept now (written again if storage was cleared meanwhile)? Only asked
     * of a client set to keep (`pendingKey` and storage): one the host set
     * to keep nothing says what it always said.
     */
    const kept = () =>
      !this.storageKey() || (!!reduction.entry && this.keep(reduction.entry));
    /**
     * Over. A stronger press that replaced it aborts it first, so only an
     * abort can find another reduction in its place (then it is not ours).
     */
    const over = () => {
      if (this.reduction !== reduction) return;
      this.reduction = undefined;
      this.pendingChoiceSig.set(undefined);
    };
    // Stored for this exact body: it and what it replaced are done.
    const stored = (outcome: MeetingConsentClientOutcome) => {
      over();
      this.liveNoticeSig.set(undefined);
      for (const e of reduction.replaced) this.removeEntry(e);
      if (reduction.entry) this.removeEntry(reduction.entry);
      return outcome;
    };
    // Refused for good: kept, marked, with its result. What it replaced was
    // never stored either: those are resumed again.
    const refused = (
      outcome: MeetingConsentClientOutcome,
      reason: string,
      notice: MeetingConsentNotice,
    ) => {
      over();
      this.liveNoticeSig.set(undefined);
      const entry = reduction.entry
        ? this.markRefused(reduction.entry, reason)
        : undefined;
      this.addResult(notice, entry);
      this.queue.unshift(...reduction.replaced);
      return outcome;
    };
    const aborted = (): MeetingConsentClientOutcome => {
      over();
      return 'aborted';
    };
    for (let attempt = 0; ; attempt++) {
      // Not kept: said at once, while the first request is still unresolved.
      const isKept = kept();
      if (attempt > 0 || !isKept) this.say(retryNotice(body, isKept));
      let failure: unknown;
      try {
        const res = await this.wire(
          (signal) => this.o.answer(body, signal),
          ctl,
          (r) => r.view,
        );
        if (res.outcome === 'recorded' || res.outcome === 'replayed') {
          return stored(res.outcome);
        }
        // `consent_unavailable`: consent is down for now and the server
        // still takes a withdrawal once it is back: sent again, never
        // dropped (capture may be on meanwhile). An outcome this build
        // does not know is not "stored" either.
        if (res.outcome === 'refused' && res.reason !== 'consent_unavailable') {
          return refused(
            'refused',
            res.reason ?? 'refused',
            this.refusalNotice(res.reason),
          );
        }
      } catch (e) {
        if (this.destroyed || ctl.signal.aborted) return aborted();
        const err = transportError(e);
        if (err.reason === 'invalid_request') {
          this.errorSig.set(err);
          return refused('failed', 'invalid_request', 'not_saved');
        }
        // A bare 404/410 is retried too: this route answers a missing
        // meeting with a 200 `not_found` refusal (notice `gone`), so a bare
        // status is a deploy or proxy fault while the person may be in a
        // call being recorded. Only the server's refusal ends the retries.
        failure = e;
      }
      // Not stored (or not known to be): the room may record otherwise.
      this.say(retryNotice(body, kept()));
      // Reads go on meanwhile (the recording line stays current).
      this.schedule(this.cadence());
      try {
        await this.sleepRetry(this.retryDelay(failure, attempt), ctl.signal);
      } catch {
        return aborted();
      }
    }
  }

  /**
   * Waits between retries: at least `hiddenRetryMs` while the tab is hidden
   * (also when it hides during the wait), and not a moment more once it
   * shows again: then the retry goes at once.
   */
  private async sleepRetry(
    ms: number,
    ...aborts: AbortSignal[]
  ): Promise<void> {
    const started = Date.now();
    const hiddenMs = Math.max(ms, this.o.hiddenRetryMs ?? 60000);
    for (;;) {
      const hidden = this.hidden();
      const left = (hidden ? hiddenMs : ms) - (Date.now() - started);
      if (left <= 0) return;
      const wake = new AbortController();
      const onWake = () => wake.abort();
      this.wakeRetry.add(onWake);
      try {
        await this.sleep(left, wake.signal, ...aborts);
        return;
      } catch (e) {
        if (aborts.some((a) => a.aborted)) throw e;
        // Woken: shown again, the retry goes now; hidden, the wait grows.
        if (hidden && !this.hidden()) return;
      } finally {
        this.wakeRetry.delete(onWake);
      }
    }
  }

  private refusalNotice(
    reason: MeetingConsentReason | undefined,
  ): MeetingConsentNotice {
    if (reason && CHANGED.includes(reason)) return 'changed';
    if (reason === 'not_found') return 'gone';
    return reason === 'consent_unavailable' ? 'unavailable' : 'not_saved';
  }

  /**
   * One request, bounded: its own signal aborts with `abort` or after
   * `requestTimeoutMs`, and then it rejects at once (as no answer), even if
   * the transport ignores the signal.
   */
  private bounded<R>(
    send: (signal: AbortSignal) => Promise<R>,
    abort: AbortSignal,
  ): Promise<R> {
    const ctl = new AbortController();
    const stop = () => ctl.abort();
    abort.addEventListener('abort', stop, { once: true });
    if (abort.aborted) ctl.abort();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        ctl.abort();
        reject(TIMED_OUT);
      }, this.o.requestTimeoutMs ?? 30000);
    });
    // A transport that throws at once rejects here too (the timer is cleared).
    let sent: Promise<R>;
    try {
      sent = send(ctl.signal);
    } catch (e) {
      sent = Promise.reject(e);
    }
    return Promise.race([sent, timeout]).finally(() => {
      clearTimeout(timer);
      abort.removeEventListener('abort', stop);
    });
  }

  /** One request of a press; its view is adopted like a read's. */
  private async wire<R>(
    send: (signal: AbortSignal) => Promise<R>,
    ctl: AbortController,
    viewOf: (r: R) => MeetingConsentReadResponse | undefined,
  ): Promise<R> {
    // Reads go on meanwhile: a retry never starves the status line. The
    // newest answer by send order wins either way.
    const seq = ++this.sent;
    const res = await this.bounded(send, ctl.signal);
    if (this.destroyed || ctl.signal.aborted) throw new Error('aborted');
    await this.accept(viewOf(res), seq);
    return res;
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
    for (const wake of [...this.wakeRetry]) wake();
    if (this.hidden()) {
      clearTimeout(this.timer);
      this.onHide();
    } else {
      this.beaconSent = false;
      void this.poll();
    }
  }

  private schedule(delay: number): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.destroyed || !this.started || this.hidden()) {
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
    if (this.destroyed || this.readCtl) return;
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
      const body = await this.bounded(
        (signal) => this.o.read(req, signal),
        ctl.signal,
      );
      if (this.destroyed || ctl.signal.aborted) return;
      // A proxy, a newer server or a broken deploy: fail closed, never "off".
      if (
        !isMeetingConsentNotModified(body) &&
        !isMeetingConsentView(body) &&
        !isMeetingConsentReasonView(body)
      ) {
        throw UNRECOGNISED;
      }
      this.failures = 0;
      this.readCtl = undefined;
      const again = await this.accept(body, seq);
      if (again) return void this.poll();
      this.schedule(this.cadence());
    } catch (e) {
      if (this.destroyed || ctl.signal.aborted) return;
      this.failures++;
      this.errorSig.set(transportError(e));
      if (this.failures >= (this.o.unknownAfterFailures ?? 2)) {
        this.unknown();
      }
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
        const v = this.viewSig();
        if (this.stale && v) {
          this.stale = false;
          await this.map(v);
        }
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
      const wasStale = this.stale;
      this.stale = false;
      if (!wasStale && cur && body.etag && cur.etag === body.etag) {
        return false;
      }
      this.viewSig.set(body);
      await this.map(body);
      return false;
    }
    if (seq <= this.adopted || !isMeetingConsentReasonView(body)) return false;
    this.adopted = seq;
    this.errorSig.set({ reason: body.reason });
    if (body.reason === 'consent_unavailable') {
      // The disclosure source is down: the server still takes a
      // withdrawal, and capture may be on. Keep the answer (if any is
      // shown), fail closed: "Recording may be on".
      this.unknown();
    } else {
      // A stranger (not_found): nothing of theirs to show.
      this.viewSig.set(undefined);
      this.stateSig.set(undefined);
      this.stale = false;
    }
    return false;
  }

  /**
   * Fails closed: the last state stays (the answer, its withdrawal) with
   * `recording: 'unknown'`: the pill says "Recording may be on" and nobody
   * is offered Start. With nothing shown yet, a state of `unknown` alone:
   * never no pill, which would read as "not recording".
   */
  private unknown(): void {
    const s = this.stateSig();
    this.stale = true;
    this.mapped++;
    if (!s) {
      this.stateSig.set({ recording: 'unknown', canControlRecording: false });
    } else if (s.recording !== 'unknown') {
      this.stateSig.set({ ...s, recording: 'unknown' });
    }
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
      // Fails closed: a value this app does not know, or none, is `unknown`.
      recording: consentRecordingState(v.recording),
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
      // The server's own (a pending server field), else the host's.
      const textDigest =
        d.textDigest ??
        (v.disclosure?.locale === d.locale
          ? v.disclosure.textDigest
          : undefined) ??
        this.o.textDigest?.({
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

  /** Waits `ms`; rejects as soon as any of `aborts` aborts. */
  private sleep(ms: number, ...aborts: AbortSignal[]): Promise<void> {
    return new Promise((resolve, reject) => {
      const off = () =>
        aborts.forEach((a) => a.removeEventListener('abort', stop));
      const t = setTimeout(() => {
        off();
        resolve();
      }, ms);
      const stop = () => {
        clearTimeout(t);
        off();
        reject(new Error('aborted'));
      };
      if (aborts.some((a) => a.aborted)) return stop();
      aborts.forEach((a) => a.addEventListener('abort', stop, { once: true }));
    });
  }
}
