import { MeetingConsentKind } from './meeting-consent';

/**
 * The recording-consent endpoints' wire format, mirrored in ONE file. NOT
 * an exact mirror of the server today: it follows the goldens copied at
 * sneat-work `dd5f065`; the server has moved on since (`mineHeld`,
 * `textDigest` and more goldens), and the re-sync waits until the consent
 * storage is settled. The server is the reference: sneat-work `meetingus`
 * (`roomconsent4meetingus`, endpoints in `api4meetingus/room_consent.go`).
 * Names are the server's JSON names exactly. Instants are RFC 3339 UTC
 * strings with microseconds (`2027-01-15T09:00:00.000000Z`).
 *
 * Mirrors the backend's goldens (`roomconsent4meetingus/testdata`, copied
 * to `./testdata` and checked by `meeting-consent-wire.spec.ts`):
 * - `room_consent` answers a view, `{notModified: true}`, or
 *   `{reason: not_found | consent_unavailable}`;
 * - `room_consent_request` answers `{outcome, reason?, view}`;
 * - `room_consent_answer` answers `{outcome, reason?, recordedAs?,
 *   mismatch?, view}`.
 *
 * The location (`{product, spaceID, meetingID}`, `IMeetingConsentLocation`)
 * is the host's: it is not part of the request types here.
 *
 * This file also holds the disclosure hash (scheme
 * `meetingus.consent-disclosure.v1`). The client uses it only to notice
 * that what it would show is not what the server hashed (then it shows the
 * "can't be shown" line); it never trusts itself over the server.
 */

/** Where the consent is: the body fields every endpoint shares. */
export interface IMeetingConsentLocation {
  readonly product: string;
  readonly spaceID: string;
  readonly meetingID: string;
}

/**
 * A disclosure's facts as the server hashed them: strings, booleans and
 * integers within ±(2^53 − 1), keys `[A-Za-z0-9_]`. Which facts there are
 * is the product's (the CommittedMe wording needs `IMeetingConsentFacts`).
 */
export type MeetingConsentWireFacts = Readonly<
  Record<string, string | number | boolean>
>;

/** `DisclosureDTO`: the current disclosure in one locale. */
export interface IMeetingConsentWireDisclosure {
  readonly wordingId: string;
  readonly locale: string;
  readonly version: number;
  /** SHA-256 in lower-case hex of the canonical encoding (see `meetingConsentDisclosureHash`). */
  readonly hash: string;
  readonly kind: MeetingConsentKind;
  readonly facts: MeetingConsentWireFacts;
  /**
   * The product's digest of the wording text in this locale, when the hash
   * covers one. The client uses it to reproduce the hash. The server sends
   * it (sneat-work `47086ce`); the goldens copied here predate it.
   */
  readonly textDigest?: string;
}

/**
 * `OccurrenceDTO`: the room's call. `revision` changes on every move (a
 * call moved away and back is a new prompt); a `yes_call` echoes all three.
 */
export interface IMeetingConsentOccurrence {
  /** The meeting id. */
  readonly id: string;
  readonly revision: string;
  /** UTC, microseconds. */
  readonly start: string;
}

export type MeetingConsentScope = 'series' | 'call';

/** `RequestDTO`: the open request a viewer sees. */
export interface IMeetingConsentWireRequest {
  readonly requestId: string;
  readonly scope: MeetingConsentScope;
  /** The asker's contact id in the space; never a name (the host maps it). */
  readonly askedBy: string;
  readonly occurrenceId: string;
  readonly occurrenceStart: string;
  /**
   * The prompt's own disclosure: a call request's hash also covers the
   * call (`occurrence`), so answer with this one, not the view's.
   * `null` when the view's locale is unsupported (`wording_unsupported`).
   */
  readonly disclosure: IMeetingConsentWireDisclosure | null;
}

/** `Mine`: the viewer's own consent state for this call. */
export type MeetingConsentWireMine =
  /** No request and no answer, or the stream cannot be read. */
  | 'none'
  | 'answer_needed'
  | 'yes_series'
  | 'yes_call'
  | 'no_series'
  | 'no_call'
  | 'series_except_call'
  | 'withdrawn';

/**
 * `RecordingState`. It never tells refused from unanswered. Until F25 the
 * server produces `off` and `waiting` only.
 */
export type MeetingConsentWireRecording =
  'off' | 'waiting' | 'starting' | 'recording' | 'stopping' | 'failed';

/** Every refusal or view reason the server documents. */
export type MeetingConsentReason =
  | 'consent_unavailable'
  | 'wording_unsupported'
  | 'stale_disclosure'
  | 'state_changed'
  | 'no_request'
  | 'scope_not_offered'
  | 'not_allowed'
  | 'request_open'
  | 'request_limit'
  | 'request_conflict'
  | 'room_busy'
  | 'not_found';

/** `View`: one viewer's consent. */
export interface IMeetingConsentView {
  /** Only `wording_unsupported` comes with a view (then `disclosure` is `null`). */
  readonly reason?: 'wording_unsupported';
  /** The series prompt's disclosure in the view's locale. */
  readonly disclosure: IMeetingConsentWireDisclosure | null;
  /** The locales the wording exists in. */
  readonly locales: readonly string[];
  readonly occurrence: IMeetingConsentOccurrence | null;
  /** A series request is shown in preference to a call request. */
  readonly request: IMeetingConsentWireRequest | null;
  readonly mine: MeetingConsentWireMine;
  /** Opaque: a yes echoes it (a withdrawal it did not see always wins). */
  readonly basedOnSeq: number;
  readonly recording: MeetingConsentWireRecording;
  readonly canRequest: boolean;
  readonly canControlRecording: boolean;
  /** Send it back with the next read: `{notModified: true}` while it holds. */
  readonly etag?: string;
  /**
   * The viewer's "no" or withdrawal is held (shown in force, not yet
   * stored); the server expects the UI to ask them to confirm it. Typed
   * only: no UI asks yet (deferred; `mine` already shows the refusal). Not
   * in the goldens copied here.
   */
  readonly mineHeld?: boolean;
}

/** `room_consent` when the read carried the current `etag`. */
export interface IMeetingConsentNotModified {
  readonly notModified: true;
}

/** No view: a stranger (`not_found`) or the disclosure source is down or invalid. */
export interface IMeetingConsentReasonView {
  readonly reason: 'not_found' | 'consent_unavailable';
}

/** A view, or why there is none (the `view` of a request or answer response). */
export type MeetingConsentViewBody =
  IMeetingConsentView | IMeetingConsentReasonView;

/** Every 200 body of `room_consent`. */
export type MeetingConsentReadResponse =
  MeetingConsentViewBody | IMeetingConsentNotModified;

/** `room_consent`, beside the location. */
export interface IMeetingConsentReadRequest {
  /** The viewer's language; empty: the wording's first locale. */
  readonly locale?: string;
  readonly etag?: string;
}

/** `room_consent_request`, beside the location: ask the others to agree. */
export interface IMeetingConsentAskRequest {
  /** The idempotency key, `[A-Za-z0-9_-]{16,64}`: a retry reuses it. */
  readonly requestID: string;
  readonly scope: MeetingConsentScope;
  readonly locale?: string;
}

export type MeetingConsentAskOutcome = 'requested' | 'refused';

/** `room_consent_request` 200. */
export interface IMeetingConsentAskResponse {
  readonly outcome: MeetingConsentAskOutcome;
  /** With `refused`: `request_open`, `request_limit`, `request_conflict`, `not_allowed`, … */
  readonly reason?: MeetingConsentReason;
  readonly view: MeetingConsentViewBody;
}

/** `Choice`: what the viewer answered. */
export type MeetingConsentWireChoice =
  | 'yes_series'
  | 'yes_call'
  | 'no_series'
  | 'no_call'
  | 'withdraw_series'
  | 'withdraw_call';

/** `ConsentDisclosureRef`: the disclosure the viewer was shown, echoed unchanged. */
export interface IMeetingConsentWireDisclosureRef {
  readonly wordingId: string;
  readonly locale: string;
  readonly version: number;
  readonly hash: string;
  readonly kind: MeetingConsentKind;
}

/** `room_consent_answer`, beside the location. */
export interface IMeetingConsentAnswerRequest {
  /**
   * The open request's id (the view's `request.requestId`): a yes needs it,
   * a refusal or a withdrawal does not. The idempotency key is the whole
   * body: the same body again is `replayed`.
   */
  readonly requestId?: string;
  readonly choice: MeetingConsentWireChoice;
  readonly basedOnSeq: number;
  /** The prompt's disclosure (a call request's own, see `IMeetingConsentWireRequest`). */
  readonly disclosure: IMeetingConsentWireDisclosureRef;
  /** The view's occurrence (a `yes_call` must echo it exactly). */
  readonly occurrence: IMeetingConsentOccurrence;
}

export type MeetingConsentAnswerOutcome = 'recorded' | 'replayed' | 'refused';

/** `room_consent_answer` 200. */
export interface IMeetingConsentAnswerResponse {
  readonly outcome: MeetingConsentAnswerOutcome;
  readonly reason?: MeetingConsentReason;
  /** A wider refusal or withdrawal than asked was recorded (a call "no" without a known call). */
  readonly recordedAs?: MeetingConsentWireChoice;
  /** A refusal or withdrawal was stored against a disclosure that is not the current one. */
  readonly mismatch?: true;
  readonly view: MeetingConsentViewBody;
}

/** The error codes of a non-200 answer of any consent endpoint. */
export type MeetingConsentHttpError =
  /** 400. */
  | 'invalid_request'
  /** 429 with `Retry-After` (never for a refusal or withdrawal). */
  | 'rate_limited'
  /** 503 with `Retry-After`: a refusal or withdrawal was NOT stored; retry the same body. */
  | 'not_persisted'
  /** 503. */
  | 'service_unavailable';

/** A 503 `not_persisted` body. */
export interface IMeetingConsentNotPersisted {
  readonly error: 'not_persisted';
  /** The room blocks recording with the person meanwhile; false: nothing on the server does. */
  readonly held: boolean;
}

/**
 * What a host's transport throws for a non-200 answer: `status`, the body's
 * `error` (and `held` for `not_persisted`) and the `Retry-After` header in
 * seconds. Any thrown value without these is a network failure.
 */
export interface IMeetingConsentTransportError {
  readonly status?: number;
  readonly error?: MeetingConsentHttpError;
  readonly held?: boolean;
  readonly retryAfter?: number;
}

export function isMeetingConsentView(
  body: MeetingConsentReadResponse | undefined | null,
): body is IMeetingConsentView {
  return !!body && 'mine' in body && typeof body.mine === 'string';
}

export function isMeetingConsentNotModified(
  body: MeetingConsentReadResponse | undefined | null,
): body is IMeetingConsentNotModified {
  return !!body && 'notModified' in body && body.notModified === true;
}

/** A reason-only body: no view, and why. */
export function isMeetingConsentReasonView(
  body: MeetingConsentReadResponse | undefined | null,
): body is IMeetingConsentReasonView {
  return (
    !!body &&
    !isMeetingConsentView(body) &&
    !isMeetingConsentNotModified(body) &&
    'reason' in body &&
    typeof body.reason === 'string' &&
    !!body.reason
  );
}

/** The disclosure's identity, without the facts. */
export function meetingConsentDisclosureRef(
  d: IMeetingConsentWireDisclosureRef,
): IMeetingConsentWireDisclosureRef {
  return {
    wordingId: d.wordingId,
    locale: d.locale,
    version: d.version,
    hash: d.hash,
    kind: d.kind,
  };
}

// ---------------------------------------------------------------------------
// The disclosure hash (scheme meetingus.consent-disclosure.v1)
// ---------------------------------------------------------------------------

/** The canonical encoding's scheme name. */
export const MEETING_CONSENT_HASH_SCHEME = 'meetingus.consent-disclosure.v1';

/** What one prompt's hash covers. */
export interface IMeetingConsentHashInput {
  readonly wordingId: string;
  readonly locale: string;
  readonly version: number;
  readonly kind: MeetingConsentKind;
  readonly facts: MeetingConsentWireFacts;
  /** The product's digest of the wording text in this locale, when it gives one. */
  readonly textDigest?: string;
  /** A call prompt's call; absent for a series prompt. */
  readonly occurrence?: {
    readonly id: string;
    readonly revision: string;
    readonly start: string;
  };
}

const RFC3339 =
  /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?([Zz]|[+-]\d{2}:\d{2})$/;

/**
 * An instant as the consent wire and hash write it: UTC, RFC 3339,
 * microseconds (finer digits are cut, an offset is applied). Throws for
 * anything that is not an RFC 3339 instant.
 */
export function meetingConsentWireTime(start: string): string {
  const m = RFC3339.exec(start);
  if (!m) throw new Error(`not an RFC 3339 instant: ${start}`);
  const [, y, mo, d, h, mi, s, frac = '', zone] = m;
  let offsetMin = 0;
  if (zone !== 'Z' && zone !== 'z') {
    const sign = zone.startsWith('-') ? -1 : 1;
    offsetMin = sign * (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(4)));
  }
  const ms = Date.UTC(+y, +mo - 1, +d, +h, +mi, +s) - offsetMin * 60_000;
  if (Number.isNaN(ms)) throw new Error(`not an RFC 3339 instant: ${start}`);
  const micro = (frac + '000000').slice(0, 6);
  return `${new Date(ms).toISOString().slice(0, 19)}.${micro}Z`;
}

/** NFC strings, objects with sorted keys, arrays as they are. */
function canonicalValue(v: unknown, path: string): unknown {
  if (typeof v === 'string') return v.normalize('NFC');
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') {
    if (!Number.isSafeInteger(v)) {
      throw new Error(`${path}: not a safe integer`);
    }
    return v;
  }
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    const o = v as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(o).sort()) {
      out[k.normalize('NFC')] = canonicalValue(o[k], `${path}.${k}`);
    }
    return out;
  }
  throw new Error(`${path}: unsupported value`);
}

/**
 * The canonical encoding the hash covers: `JSON.stringify` of `{facts,
 * kind, locale, occurrence?, scheme, textDigest?, version, wordingId}` with
 * every object's keys sorted and every string NFC-normalised; the
 * occurrence's start in `meetingConsentWireTime`. Throws for a fact the
 * scheme does not allow.
 */
export function meetingConsentCanonical(d: IMeetingConsentHashInput): string {
  const o: Record<string, unknown> = {
    facts: d.facts,
    kind: d.kind,
    locale: d.locale,
    scheme: MEETING_CONSENT_HASH_SCHEME,
    version: d.version,
    wordingId: d.wordingId,
  };
  if (d.occurrence) {
    o['occurrence'] = {
      id: d.occurrence.id,
      revision: d.occurrence.revision,
      start: meetingConsentWireTime(d.occurrence.start),
    };
  }
  if (d.textDigest) o['textDigest'] = d.textDigest;
  return JSON.stringify(canonicalValue(o, 'disclosure'));
}

/** The digest functions the hash needs (WebCrypto's `crypto.subtle`). */
export type MeetingConsentDigest = Pick<SubtleCrypto, 'digest'>;

/**
 * The disclosure hash: SHA-256 (WebCrypto), lower-case hex, of
 * `meetingConsentCanonical`. Rejects where WebCrypto is missing (an
 * insecure context) or the input is not hashable.
 */
export async function meetingConsentDisclosureHash(
  d: IMeetingConsentHashInput,
  subtle: MeetingConsentDigest | null = globalThis.crypto?.subtle ?? null,
): Promise<string> {
  if (!subtle) throw new Error('WebCrypto is not available');
  const bytes = new TextEncoder().encode(meetingConsentCanonical(d));
  const sum = new Uint8Array(await subtle.digest('SHA-256', bytes));
  return Array.from(sum, (b) => b.toString(16).padStart(2, '0')).join('');
}
