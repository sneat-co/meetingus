import type {
  DailyCameraErrorType,
  DailyFatalErrorType,
  DailyMediaDeviceInfo,
  DailyParticipant,
  DailyTrackState,
} from '@daily-co/daily-js';
import type {
  IMeetingFailure,
  IMeetingMediaDevice,
  IMeetingMediaDevices,
  IMeetingMediaParticipant,
  MeetingConnectionState,
} from '@sneat/extension-meetingus-ui';

/**
 * Pure translations from what daily-js reports to the room's own model.
 * Every Daily fact the room shows passes through here, so each mapping is
 * tested on its own (daily-room-adapter.spec.ts).
 */

/** Words the room has no label for; left out, the room's generic text shows. */
export interface IDailyRoomMessages {
  /** The browser cannot carry a Daily call. */
  readonly unsupportedBrowser?: string;
  /** Another app holds the camera or the microphone. */
  readonly deviceInUse?: string;
}

/** What the person asked for at join (or at "Check camera"). */
export interface IDailyMediaWanted {
  readonly video: boolean;
  readonly audio: boolean;
}

/**
 * Whether a track counts as on for the room's flags. `blocked` and `off`
 * are off; `loading`, `interrupted`, `sendable` and `playable` are on (the
 * person has it on; the picture may still be on its way).
 */
export function trackOn(track: DailyTrackState | undefined): boolean {
  return !!track && track.state !== 'off' && track.state !== 'blocked';
}

/** A track worth drawing now. */
export function trackShown(track: DailyTrackState | undefined): boolean {
  return (
    !!track?.persistentTrack &&
    (track.state === 'playable' || track.state === 'interrupted')
  );
}

/**
 * The stable key of a connection: the server-issued `user_id` (one device
 * slot, `{alias}-{slot}`), else Daily's `session_id` (it is the default
 * user id when a token sets none).
 */
export function participantKey(p: DailyParticipant): string {
  return p.user_id || p.session_id;
}

const SLOT_ID = /^([A-Za-z0-9_-]{32})-(\d{1,2})$/;

/** The person's alias of a device-slot user id `{alias}-{slot}`, if it is one. */
export function personAlias(userId: string): string | undefined {
  return SLOT_ID.exec(userId)?.[1];
}

/** What the host may use to name a connection. */
export interface IDailyNameRequest {
  /** The connection's key (see `IMeetingMediaParticipant.alias`). */
  readonly key: string;
  /** The person's alias when the key is a device slot `{alias}-{slot}`. */
  readonly personAlias?: string;
  /** Daily's `user_name`: only what the server put in the token. */
  readonly providerName: string;
  readonly isLocal: boolean;
}

export type DailyNameFn = (p: IDailyNameRequest) => string | undefined;

/** The adapter never sets a name itself, so `user_name` is the token's. */
export const defaultDailyName: DailyNameFn = (p) => p.providerName;

/**
 * Daily's participants (local and remote) as the room's model: local first,
 * then in the order Daily lists them, each key unique (a second connection
 * of the same `user_id`, seen for a moment while Daily displaces the first,
 * gets its session id appended).
 */
export function toParticipants(
  list: readonly DailyParticipant[],
  activeSpeakerSessionId: string | undefined,
  name: DailyNameFn,
): IMeetingMediaParticipant[] {
  const ordered = [
    ...list.filter((p) => p.local),
    ...list.filter((p) => !p.local),
  ];
  const seen = new Set<string>();
  return ordered.map((p) => {
    let key = participantKey(p);
    if (seen.has(key)) key = `${key}~${p.session_id}`;
    seen.add(key);
    const providerName = p.user_name ?? '';
    return {
      alias: key,
      displayName:
        name({
          key,
          personAlias: personAlias(p.user_id),
          providerName,
          isLocal: !!p.local,
        }) ?? '',
      isLocal: !!p.local,
      audioOn: trackOn(p.tracks?.audio),
      videoOn: trackOn(p.tracks?.video),
      isActiveSpeaker:
        !!activeSpeakerSessionId && p.session_id === activeSpeakerSessionId,
    };
  });
}

export function sameParticipants(
  a: readonly IMeetingMediaParticipant[],
  b: readonly IMeetingMediaParticipant[],
): boolean {
  return (
    a.length === b.length &&
    a.every((p, i) => {
      const q = b[i];
      return (
        p.alias === q.alias &&
        p.displayName === q.displayName &&
        p.isLocal === q.isLocal &&
        p.audioOn === q.audioOn &&
        p.videoOn === q.videoOn &&
        p.isActiveSpeaker === q.isActiveSpeaker
      );
    })
  );
}

const offline = () =>
  typeof navigator !== 'undefined' && navigator.onLine === false;

/**
 * Daily's words for a second connection of the same `user_id`
 * (`enforce_unique_user_ids`): the only `ejected` that says why.
 */
const DUPLICATE_USER = /duplicate user_id/i;

/**
 * A fatal Daily `error` as the room's state. `joined` says whether the person
 * was already in the call (then ejection or the room's end is a departure,
 * not a failure). `msg` is Daily's message (`error.msg`, else `errorMsg`).
 *
 * Qualified against real Daily (daily-js 0.94.0, 2026-11-13,
 * docs/daily-qualification.md):
 * - `ejected` "Duplicate user_id": the same person joined on another
 *   device, which wins: `displaced`.
 * - `ejected` "Meeting has ended": a server eject, a ban, the room's `exp`
 *   (with `eject_at_room_exp`, never `exp-room`) and a token's `exp` (with
 *   `eject_at_token_exp`) all arrive exactly so; the adapter cannot tell
 *   them apart, so `ended-for-you` (the room asks the host which it was).
 * - `ejected` before joining: a banned person's entry, `entry-refused`
 *   (unless it says "Duplicate user_id": `displaced` then too).
 * - `no-room` in the call: the room was deleted, which is how the server
 *   ends a call, so `ended`; at join, `room-closed`.
 * - `exp-room` arrives only at join ("This room is no longer available"):
 *   `room-closed`; in the call it is mapped to `ended` but was never seen.
 */
export function fatalState(
  type: DailyFatalErrorType | string | undefined,
  joined: boolean,
  msg?: string,
): MeetingConnectionState {
  const failed = (f: IMeetingFailure): MeetingConnectionState => ({
    status: 'failed',
    ...f,
  });
  switch (type) {
    case 'ejected':
      // Displaced even while still joining: the same slot opened elsewhere won.
      if (msg && DUPLICATE_USER.test(msg)) {
        return { status: 'left', cause: 'displaced' };
      }
      return joined
        ? { status: 'left', cause: 'ended-for-you' }
        : failed({ reason: 'entry-refused' });
    case 'exp-room':
      return joined
        ? { status: 'left', cause: 'ended' }
        : failed({ reason: 'room-closed' });
    case 'no-room':
      return joined
        ? { status: 'left', cause: 'ended' }
        : failed({ reason: 'room-closed' });
    case 'nbf-room':
      // The server admits only once the room is open: a clock apart.
      return failed({ reason: 'room-closed', retryable: true });
    // A fresh entry (room_enter) is the only cure: never the same token.
    case 'exp-token':
    case 'nbf-token':
      return failed({ reason: 'entry-expired', retryable: true });
    case 'meeting-full':
      return failed({ reason: 'room-full' });
    case 'not-allowed':
      return failed({ reason: 'entry-refused', retryable: true });
    case 'end-of-life':
      // This daily-js version is retired by Daily: an upgrade is due, not
      // the browser's fault, so no `unsupportedBrowser` words.
      return failed({ reason: 'provider-unavailable', retryable: false });
    case 'connection-error':
      return failed({ reason: offline() ? 'offline' : 'network' });
    default:
      return failed({ reason: 'other' });
  }
}

/** A failed join promise without an `error` event: a network problem. */
export function joinRejectionFailure(): IMeetingFailure {
  return { reason: offline() ? 'offline' : 'network' };
}

interface ICameraErrorLike {
  readonly type: DailyCameraErrorType | string;
  readonly blockedMedia?: readonly string[];
  readonly missingMedia?: readonly string[];
  readonly failedMedia?: readonly string[];
}

/**
 * A `camera-error` as a failure of the join (or of "Check camera"), or
 * undefined when it does not stop what was asked for (the microphone was
 * blocked while only the camera was wanted, say). The microphone comes
 * first: joining without the camera does not help when it fails.
 */
export function cameraFailure(
  error: ICameraErrorLike,
  wanted: IDailyMediaWanted,
  messages: IDailyRoomMessages = {},
): IMeetingFailure | undefined {
  const hits = (media: readonly string[] | undefined, kind: string) =>
    !media || media.length === 0 || media.includes(kind);
  const pick = (
    media: readonly string[] | undefined,
    audio: IMeetingFailure,
    video: IMeetingFailure,
  ) =>
    wanted.audio && hits(media, 'audio')
      ? audio
      : wanted.video && hits(media, 'video')
        ? video
        : undefined;
  const inUse: IMeetingFailure = {
    reason: 'other',
    message: messages.deviceInUse,
    retryable: true,
  };
  switch (error.type) {
    case 'permissions':
      return pick(
        error.blockedMedia,
        { reason: 'permission-denied-microphone' },
        { reason: 'permission-denied-camera' },
      );
    case 'not-found':
      return pick(
        error.missingMedia,
        { reason: 'no-microphone' },
        { reason: 'no-camera' },
      );
    case 'constraints':
      // A chosen device that is gone reads as missing.
      return pick(
        error.failedMedia,
        { reason: 'no-microphone' },
        { reason: 'no-camera' },
      );
    case 'cam-in-use':
      return wanted.video ? inUse : undefined;
    case 'mic-in-use':
      return wanted.audio ? inUse : undefined;
    case 'cam-mic-in-use':
      return wanted.audio || wanted.video ? inUse : undefined;
    case 'undefined-mediadevices':
      // No `navigator.mediaDevices`: the page is not served over HTTPS.
      return {
        reason: 'provider-unavailable',
        retryable: false,
        message: messages.unsupportedBrowser,
      };
    default:
      return wanted.audio || wanted.video
        ? { reason: 'other', retryable: true }
        : undefined;
  }
}

/** A local track Daily could not start, as the preview's failure. */
export function blockedTrackFailure(
  track: DailyTrackState | undefined,
  messages: IDailyRoomMessages = {},
): IMeetingFailure | undefined {
  if (track?.state !== 'blocked') return undefined;
  if (track.blocked?.byPermissions)
    return { reason: 'permission-denied-camera' };
  if (track.blocked?.byDeviceMissing) return { reason: 'no-camera' };
  if (track.blocked?.byDeviceInUse) {
    return { reason: 'other', message: messages.deviceInUse, retryable: true };
  }
  return { reason: 'other', retryable: true };
}

/** Daily's device list and current choice as the room's. */
export function toDevices(
  list: readonly DailyMediaDeviceInfo[],
  selected: {
    camera?: { deviceId?: string };
    mic?: { deviceId?: string };
    speaker?: { deviceId?: string };
  },
): IMeetingMediaDevices {
  const of = (kind: MediaDeviceKind, fallback: string) => {
    const out: IMeetingMediaDevice[] = [];
    for (const d of list) {
      if (d.kind !== kind || !d.deviceId) continue;
      if (out.some((x) => x.id === d.deviceId)) continue;
      out.push({
        id: d.deviceId,
        label: d.label || `${fallback} ${out.length + 1}`,
      });
    }
    return out;
  };
  const id = (d: { deviceId?: string } | undefined) => d?.deviceId || undefined;
  return {
    cameras: of('videoinput', 'Camera'),
    microphones: of('audioinput', 'Microphone'),
    speakers: of('audiooutput', 'Speaker'),
    selectedCameraId: id(selected.camera),
    selectedMicrophoneId: id(selected.mic),
    selectedSpeakerId: id(selected.speaker),
  };
}

/** The Daily hosts a credential may be sent to. */
export const DAILY_ROOM_HOST = /^[a-z0-9][a-z0-9-]*\.daily\.co$/;

/**
 * The room URL, when it is an `https` Daily room: the credential goes
 * nowhere else. Undefined for anything else.
 */
export function dailyRoomUrl(
  roomUrl: string | undefined,
  host: RegExp = DAILY_ROOM_HOST,
): string | undefined {
  if (!roomUrl) return undefined;
  let url: URL;
  try {
    url = new URL(roomUrl);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'https:' || !host.test(url.hostname)) return undefined;
  if (url.username || url.password || url.search || url.hash) return undefined;
  if (!/^\/[A-Za-z0-9_-]{1,128}$/.test(url.pathname)) return undefined;
  return url.href;
}

const JWT = /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g;
const URL_TAIL = /(https?:\/\/[^\s?#"'<>]+)[?#][^\s"'<>]*/gi;
const TOKEN_PARAM = /\b(token|t|access_token)=[^&\s"'<>]+/gi;

/**
 * A text safe to log: every known secret, anything shaped like a JWT, every
 * URL's query and fragment, and `token=` parameters are cut out.
 */
export function redact(text: string, secrets: readonly string[] = []): string {
  let out = text;
  for (const s of secrets) {
    if (s) out = out.split(s).join('[redacted]');
  }
  return out
    .replace(JWT, '[redacted]')
    .replace(URL_TAIL, '$1?[redacted]')
    .replace(TOKEN_PARAM, '$1=[redacted]');
}

/** What the adapter logs: a short, redacted description, never a raw object. */
export class DailyAdapterError extends Error {
  constructor(
    readonly op: string,
    readonly type: string | undefined,
    message: string,
  ) {
    super(message);
    this.name = 'DailyAdapterError';
  }
}

/** Reads only `type`, `msg`/`errorMsg`/`message` and `details.on` of a Daily error. */
export function describeDailyError(
  op: string,
  error: unknown,
  secrets: readonly string[] = [],
): DailyAdapterError {
  const e = (error ?? {}) as {
    type?: unknown;
    msg?: unknown;
    errorMsg?: unknown;
    message?: unknown;
    error?: { type?: unknown; msg?: unknown; details?: { on?: unknown } };
    details?: { on?: unknown };
  };
  const inner = e.error ?? e;
  const type =
    typeof inner.type === 'string'
      ? inner.type
      : typeof e.type === 'string'
        ? e.type
        : undefined;
  const text = [
    inner.msg,
    e.errorMsg,
    e.message,
    typeof error === 'string' ? error : undefined,
  ].find((x) => typeof x === 'string' && x) as string | undefined;
  const on =
    typeof (inner as { details?: { on?: unknown } }).details?.on === 'string'
      ? ` (on ${(inner as { details: { on: string } }).details.on})`
      : '';
  return new DailyAdapterError(
    op,
    type,
    redact(
      `${type ? `[${type}] ` : ''}${text ?? 'unknown error'}${on}`,
      secrets,
    ),
  );
}
