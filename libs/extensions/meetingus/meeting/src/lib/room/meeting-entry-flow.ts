import { signal } from '@angular/core';
import { MeetingEntryError } from './meeting-media-adapter';
import type { IMeetingRoomEntry } from './meeting-room.component';
import { formatMeetingTime, IMeetingTimeFormat } from './meeting-room-view';

/**
 * Turns the server's room entry outcomes (`room_enter`) into what the room
 * shows, so a host writes no state machine of its own: a pure reducer
 * (`entryFlow`) and a small driver (`MeetingEntryFlow`) whose `request` is
 * the room's `[requestEntry]`. Every outcome that asks for another try
 * (`checking_devices`, `rate_limited`, `room_busy`, `in_progress`,
 * `already_issued`) waits and asks again by itself while Join stays busy
 * and the room's Cancel stops it: never before the server's `retryAfter`
 * (up to 20 % later, so many people do not ask at once), else a default
 * wait with ±20 % jitter, at least 1 s. The tries are bounded
 * (`maxAttempts`, `maxWaitMs`, and `maxDeviceCheckMs` from the first
 * `checking_devices`); past any of them the flow ends calmly as a service
 * refusal the room offers to try again.
 *
 * Entering never disconnects another connection of the person: the server
 * admits on a free device slot, says `checking_devices` while a device that
 * just left still looks connected, or refuses `too_many_devices`.
 */

/** The `room_enter` response body (`api4meetingus.RoomEnterResponse`). */
export interface IMeetingRoomEnterResponse {
  readonly outcome: 'admitted' | 'refused' | 'in_progress' | 'already_issued';
  readonly attempt?: string;
  readonly admission?: string;
  readonly reason?: string;
  readonly class?: 'policy' | 'service' | 'retry';
  /** Only in an `admitted` body; handed to the adapter and never kept. */
  readonly token?: string;
  readonly roomURL?: string;
  readonly tokenExpiresAt?: string;
  readonly opensAt?: string;
  readonly startsAt?: string;
  readonly closesAt?: string;
  /** Whole seconds, for a retry-class refusal (also the `Retry-After` header). */
  readonly retryAfter?: number;
  /**
   * With `too_many_devices`: how many devices the person may be in the call
   * on. Not sent by the server yet; when it is, it wins over the host's
   * `maxDevices`.
   */
  readonly maxDevices?: number;
}

/** A response as the reducer sees it: never the token. */
export type MeetingEntryOutcome = Omit<IMeetingRoomEnterResponse, 'token'>;

export type MeetingEntryWaitReason =
  | 'checking_devices'
  /** The room's shared request budget is spent for the moment. */
  | 'rate_limited'
  /** The room is at its entry cap. */
  | 'room_busy'
  /** The same request is still being processed: ask again with the same id. */
  | 'in_progress'
  /** That request was answered already: ask again with a new id. */
  | 'already_issued';

export type MeetingEntryFlowState =
  | { readonly step: 'idle' }
  | {
      readonly step: 'requesting';
      readonly since: number;
      readonly tries: number;
      /** Ask with a new request id (the previous one is spent). */
      readonly fresh: boolean;
      /** When the server first said `checking_devices` for this press. */
      readonly checkingSince?: number;
    }
  | {
      readonly step: 'waiting';
      readonly reason: MeetingEntryWaitReason;
      readonly retryAt: number;
      readonly since: number;
      readonly tries: number;
      readonly checkingSince?: number;
    }
  | { readonly step: 'opens-later'; readonly opensAt?: string }
  | { readonly step: 'admitted' }
  | {
      readonly step: 'refused';
      /**
       * `too-many-devices`: every device slot is in use; `expired`: the
       * entry lapsed on the way (the room asks again once); `service`: the
       * server could not decide; `policy`: a definite no, in the host's words.
       */
      readonly kind: 'too-many-devices' | 'expired' | 'service' | 'policy';
      readonly reason: string;
      /** `too-many-devices`: the person's device limit, when the server said. */
      readonly maxDevices?: number;
    }
  | { readonly step: 'cancelled' };

export type MeetingEntryFlowEvent =
  | { readonly type: 'press'; readonly at: number }
  | {
      readonly type: 'response';
      readonly at: number;
      readonly response: MeetingEntryOutcome;
      /**
       * 0..1 for the jitter of a wait: +0..20 % on the server's
       * `retryAfter`, ±20 % on a default wait; 0.5 when left out.
       */
      readonly random?: number;
    }
  /** The call itself failed (network, HTTP 5xx). */
  | { readonly type: 'failed'; readonly at: number }
  /** A wait is over: ask again. */
  | { readonly type: 'due'; readonly at: number }
  | { readonly type: 'cancel' };

export interface IMeetingEntryFlowLimits {
  /**
   * Longest the flow keeps trying before it says it could not check.
   * Default 180 s: above the server's device check bound (up to 140 s plus
   * one readback interval at the 120 s credential cap).
   */
  readonly maxWaitMs?: number;
  /** Most requests one press makes. Default 40. */
  readonly maxAttempts?: number;
  /**
   * Longest the flow keeps asking after the server first said
   * `checking_devices`. Default 90 s: the server's device check lives that
   * long (it decides about 45-50 s in); a later answer means a new check.
   */
  readonly maxDeviceCheckMs?: number;
}

/** Defaults of `IMeetingEntryFlowLimits`. */
export const MEETING_ENTRY_MAX_WAIT_MS = 180000;
export const MEETING_ENTRY_MAX_ATTEMPTS = 40;
export const MEETING_ENTRY_MAX_DEVICE_CHECK_MS = 90000;

const EXPIRED = ['admission_expired', 'decision_expired', 'token_too_short'];
/** Base wait when the server names none, per reason. */
const BASE_MS: Record<MeetingEntryWaitReason, number> = {
  checking_devices: 2000,
  rate_limited: 2000,
  room_busy: 5000,
  in_progress: 1000,
  already_issued: 1000,
};

/** The next state of the entry for one event. Pure. */
export function entryFlow(
  state: MeetingEntryFlowState,
  event: MeetingEntryFlowEvent,
  limits: IMeetingEntryFlowLimits = {},
): MeetingEntryFlowState {
  const maxWait = limits.maxWaitMs ?? MEETING_ENTRY_MAX_WAIT_MS;
  const maxAttempts = limits.maxAttempts ?? MEETING_ENTRY_MAX_ATTEMPTS;
  const maxCheckMs =
    limits.maxDeviceCheckMs ?? MEETING_ENTRY_MAX_DEVICE_CHECK_MS;
  switch (event.type) {
    case 'press':
      return { step: 'requesting', since: event.at, tries: 1, fresh: true };
    case 'cancel':
      return state.step === 'requesting' || state.step === 'waiting'
        ? { step: 'cancelled' }
        : state;
    case 'failed':
      return state.step === 'requesting'
        ? { step: 'refused', kind: 'service', reason: 'network' }
        : state;
    case 'due':
      return state.step === 'waiting'
        ? {
            step: 'requesting',
            since: state.since,
            tries: state.tries + 1,
            fresh: state.reason !== 'in_progress',
            ...(state.checkingSince === undefined
              ? {}
              : { checkingSince: state.checkingSince }),
          }
        : state;
    default:
      break;
  }
  if (state.step !== 'requesting') return state;
  const r = event.response;
  const reason = r.reason ?? '';
  const wait = (
    why: MeetingEntryWaitReason,
    deviceCheck = false,
  ): MeetingEntryFlowState => {
    const told = r.retryAfter !== undefined && r.retryAfter > 0;
    const random = Math.min(1, Math.max(0, event.random ?? 0.5));
    // Never before the server said: asking early only costs another check.
    const ms = told
      ? Math.max(1000, Math.ceil((r.retryAfter ?? 0) * (1000 + 200 * random)))
      : Math.max(1000, Math.round(BASE_MS[why] * (0.8 + 0.4 * random)));
    const checkingSince = deviceCheck
      ? (state.checkingSince ?? event.at)
      : state.checkingSince;
    return state.tries >= maxAttempts ||
      event.at + ms - state.since > maxWait ||
      (deviceCheck && event.at - (checkingSince ?? event.at) > maxCheckMs)
      ? { step: 'refused', kind: 'service', reason: 'gave_up' }
      : {
          step: 'waiting',
          reason: why,
          retryAt: event.at + ms,
          since: state.since,
          tries: state.tries,
          ...(checkingSince === undefined ? {} : { checkingSince }),
        };
  };
  switch (r.outcome) {
    case 'admitted':
      return { step: 'admitted' };
    case 'in_progress':
      return wait('in_progress');
    case 'already_issued':
      // That request was answered already; the credential is not sent
      // twice. Ask again with a new id, bounded like every other wait.
      return wait('already_issued');
    default:
      break;
  }
  if (reason === 'rate_limited' || reason === 'room_busy') return wait(reason);
  if (reason === 'checking_devices') return wait('checking_devices', true);
  // A retry-class reason this version does not know waits the same way,
  // without starting the device check's clock.
  if (r.class === 'retry') return wait('checking_devices');
  if (reason === 'opens_later')
    return { step: 'opens-later', opensAt: r.opensAt };
  if (reason === 'too_many_devices') {
    return {
      step: 'refused',
      kind: 'too-many-devices',
      reason,
      ...(r.maxDevices && r.maxDevices > 0 ? { maxDevices: r.maxDevices } : {}),
    };
  }
  if (EXPIRED.includes(reason))
    return { step: 'refused', kind: 'expired', reason };
  return {
    step: 'refused',
    kind: r.class === 'policy' ? 'policy' : 'service',
    reason: reason || 'unknown',
  };
}

/** Every word of the entry outcomes; a COMPLETE set per language. */
export interface IMeetingEntryLabels {
  lang: string;
  /** Under the busy Join while the room checks the person's other devices. */
  checkingDevices: string;
  /** Under the busy Join while the room's shared request budget refills. */
  manyJoining: string;
  /** Under the busy Join while the room is at its entry cap. */
  roomBusy: string;
  /** "retrying in 4 s" (not announced; it ticks). */
  retryingIn: (seconds: number) => string;
  /**
   * "You're already in this call on 2 devices. Leave the call on one of them
   * to join here." Without a count: "…on your other devices…".
   */
  tooManyDevices: (maxDevices?: number) => string;
  /** The server could not decide. The room's "Try again" button follows it. */
  serviceRefused: string;
  /** "This session opens at 18:55." */
  opensAt: (time: string) => string;
  ended: string;
  moved: string;
  cancelled: string;
  notFound: string;
  /** A policy refusal the host has no words for. */
  cannotJoin: string;
}

export const MEETING_ENTRY_LABELS_EN: IMeetingEntryLabels = {
  lang: 'en',
  checkingDevices: 'Checking your other devices…',
  manyJoining: 'Lots of people are joining…',
  roomBusy: 'The room is busy right now. Trying again…',
  retryingIn: (n) => `retrying in ${n} s`,
  tooManyDevices: (n) =>
    n === 1
      ? "You're already in this call on another device. Leave the call there to join here."
      : `You're already in this call on ${n && n > 1 ? `${n} devices` : 'your other devices'}. Leave the call on one of them to join here.`,
  serviceRefused: "We couldn't check your entry.",
  opensAt: (t) => `This session opens at ${t}.`,
  ended: 'This session has ended.',
  moved: 'This session has moved. Check its new time.',
  cancelled: 'This session was cancelled.',
  notFound: "You're not on the list for this session.",
  cannotJoin: "You can't join this session. See its details.",
};

export const MEETING_ENTRY_LABELS_DE: IMeetingEntryLabels = {
  lang: 'de',
  checkingDevices: 'Deine anderen Geräte werden geprüft…',
  manyJoining: 'Gerade treten viele bei…',
  roomBusy: 'Der Raum ist gerade ausgelastet. Neuer Versuch…',
  retryingIn: (n) => `neuer Versuch in ${n} s`,
  tooManyDevices: (n) =>
    n === 1
      ? 'Du bist schon auf einem anderen Gerät in diesem Anruf. Verlasse ihn dort, um hier beizutreten.'
      : `Du bist schon auf ${n && n > 1 ? `${n} Geräten` : 'deinen anderen Geräten'} in diesem Anruf. Verlasse ihn auf einem davon, um hier beizutreten.`,
  serviceRefused: 'Wir konnten deinen Zugang nicht prüfen.',
  opensAt: (t) => `Diese Sitzung öffnet um ${t}.`,
  ended: 'Diese Sitzung ist beendet.',
  moved: 'Diese Sitzung wurde verschoben. Sieh dir die neue Zeit an.',
  cancelled: 'Diese Sitzung wurde abgesagt.',
  notFound: 'Du stehst nicht auf der Liste dieser Sitzung.',
  cannotJoin:
    'Du kannst dieser Sitzung nicht beitreten. Sieh dir die Details an.',
};

export const MEETING_ENTRY_LABELS_RU: IMeetingEntryLabels = {
  lang: 'ru',
  checkingDevices: 'Проверяем ваши другие устройства…',
  manyJoining: 'Сейчас входит много людей…',
  roomBusy: 'Комната сейчас заполнена. Пробуем снова…',
  retryingIn: (n) => `повтор через ${n} с`,
  tooManyDevices: (n) =>
    n === 1
      ? 'Вы уже в этом звонке на другом устройстве. Выйдите из звонка там, чтобы войти здесь.'
      : `Вы уже в этом звонке на ${n && n > 1 ? `${n} устройствах` : 'других своих устройствах'}. Выйдите из звонка на одном из них, чтобы войти здесь.`,
  serviceRefused: 'Не удалось проверить ваш вход.',
  opensAt: (t) => `Встреча откроется в ${t}.`,
  ended: 'Встреча закончилась.',
  moved: 'Встречу перенесли. Посмотрите новое время.',
  cancelled: 'Встречу отменили.',
  notFound: 'Вас нет в списке участников этой встречи.',
  cannotJoin: 'Вы не можете войти на эту встречу. Посмотрите подробности.',
};

/** The words for a refusal: the host's own for its policy reasons, else the set's. */
export function entryRefusalText(
  state: Extract<MeetingEntryFlowState, { step: 'refused' }>,
  l: IMeetingEntryLabels,
  opts: {
    maxDevices?: number;
    policyText?: (reason: string) => string | undefined;
  } = {},
): string {
  switch (state.kind) {
    case 'too-many-devices':
      // The server's count first, then the host's own limit.
      return l.tooManyDevices(state.maxDevices ?? opts.maxDevices);
    case 'service':
    case 'expired':
      return l.serviceRefused;
    default: {
      const own = opts.policyText?.(state.reason);
      if (own) return own;
      switch (state.reason) {
        case 'ended':
          return l.ended;
        case 'moved':
          return l.moved;
        case 'cancelled':
          return l.cancelled;
        case 'not_found':
        case 'role_refused':
          return l.notFound;
        default:
          return l.cannotJoin;
      }
    }
  }
}

/** The line under the busy Join while the flow waits, or '' (not announced). */
export function entryWaitText(
  state: MeetingEntryFlowState,
  now: number,
  l: IMeetingEntryLabels,
): { reason: string; countdown: string } {
  if (
    state.step !== 'waiting' ||
    state.reason === 'in_progress' ||
    state.reason === 'already_issued'
  ) {
    return { reason: '', countdown: '' };
  }
  if (state.reason === 'room_busy') {
    // "Trying again…" already says it; no second clock.
    return { reason: l.roomBusy, countdown: '' };
  }
  const seconds = Math.max(1, Math.ceil((state.retryAt - now) / 1000));
  return {
    reason: state.reason === 'rate_limited' ? l.manyJoining : l.checkingDevices,
    countdown: l.retryingIn(seconds),
  };
}

export interface IMeetingEntryFlowOptions extends IMeetingEntryFlowLimits {
  /** Calls `room_enter` once. Map an HTTP 429 to `{ outcome: 'refused', reason: 'rate_limited', class: 'retry', retryAfter }`. */
  readonly send: (
    body: { requestID: string; role: 'participant' },
    signal: AbortSignal,
  ) => Promise<IMeetingRoomEnterResponse>;
  readonly labels: IMeetingEntryLabels;
  /** Plain sentences for the product's own policy reasons (`not_booked`…). */
  readonly policyText?: (reason: string) => string | undefined;
  /** The person's device limit, for "in this call on 2 devices" (the server's count wins). */
  readonly maxDevices?: number;
  readonly time?: IMeetingTimeFormat;
  readonly clock?: () => number;
  /** 16..64 URL-safe characters; default: random. */
  readonly newRequestId?: () => string;
  /** 0..1, for the jitter of the waits; default `Math.random`. */
  readonly random?: () => number;
}

function randomRequestId(): string {
  const bytes = new Uint8Array(18);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Error('aborted'));
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('aborted'));
    };
    const timer = setTimeout(
      () => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      },
      Math.max(0, ms),
    );
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Drives one person's entry: give `request` to the room as
 * `[requestEntry]`, `opensAt()` as `[opensAt]` (merged with your own), and
 * `entryTimeoutMs` as `[entryTimeoutMs]` (the waits may take longer than the
 * room's 20 s default). Show `state()` under the busy Join with
 * `<sneat-meeting-entry-wait>`. The credential goes straight to the room and
 * is never part of `state()`.
 */
export class MeetingEntryFlow {
  readonly state = signal<MeetingEntryFlowState>({ step: 'idle' });
  /** Set when the server said the room opens later. */
  readonly opensAt = signal<string | undefined>(undefined);
  readonly entryTimeoutMs: number;

  constructor(private readonly options: IMeetingEntryFlowOptions) {
    this.entryTimeoutMs =
      (options.maxWaitMs ?? MEETING_ENTRY_MAX_WAIT_MS) + 30000;
  }

  private now(): number {
    return this.options.clock?.() ?? Date.now();
  }

  private dispatch(event: MeetingEntryFlowEvent): MeetingEntryFlowState {
    const next = entryFlow(this.state(), event, this.options);
    this.state.set(next);
    return next;
  }

  /** The room's `[requestEntry]`. */
  readonly request = async (
    signal: AbortSignal,
  ): Promise<IMeetingRoomEntry> => {
    const o = this.options;
    const newId = o.newRequestId ?? randomRequestId;
    let requestID = newId();
    this.dispatch({ type: 'press', at: this.now() });
    const onAbort = () => this.dispatch({ type: 'cancel' });
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      for (;;) {
        let response: IMeetingRoomEnterResponse;
        try {
          response = await o.send({ requestID, role: 'participant' }, signal);
        } catch (e) {
          if (!signal.aborted)
            this.dispatch({ type: 'failed', at: this.now() });
          throw e;
        }
        if (signal.aborted) throw new Error('aborted');
        const { token, ...outcome } = response;
        const state = this.dispatch({
          type: 'response',
          at: this.now(),
          response: outcome,
          random: (o.random ?? Math.random)(),
        });
        switch (state.step) {
          case 'admitted':
            if (!token) {
              this.state.set({
                step: 'refused',
                kind: 'service',
                reason: 'no_token',
              });
              throw new MeetingEntryError(
                'authority-unavailable',
                o.labels.serviceRefused,
                true,
              );
            }
            this.opensAt.set(undefined);
            // When it arrived (the server minted it a round trip earlier),
            // for the age the adapter logs with a refused join.
            return {
              credential: token,
              roomUrl: response.roomURL,
              issuedAt: this.now(),
            };
          case 'waiting':
            await sleep(state.retryAt - this.now(), signal);
            if (
              this.dispatch({ type: 'due', at: this.now() }).step ===
              'requesting'
            ) {
              if (state.reason !== 'in_progress') requestID = newId();
            }
            continue;
          case 'opens-later': {
            this.opensAt.set(state.opensAt);
            const time = state.opensAt
              ? formatMeetingTime(state.opensAt, o.time)
              : '';
            throw new MeetingEntryError(
              'other',
              time ? o.labels.opensAt(time) : o.labels.serviceRefused,
              true,
            );
          }
          case 'refused':
            throw this.refusal(state);
          default:
            throw new Error('aborted');
        }
      }
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
  };

  private refusal(
    state: Extract<MeetingEntryFlowState, { step: 'refused' }>,
  ): MeetingEntryError {
    const o = this.options;
    const text = entryRefusalText(state, o.labels, o);
    switch (state.kind) {
      case 'expired':
        return new MeetingEntryError('entry-expired', text, true);
      case 'too-many-devices':
        // The person has to leave elsewhere first: Back to session leads,
        // Try again (after leaving) is the second way.
        return new MeetingEntryError('entry-refused', text, true, true);
      case 'service':
        return new MeetingEntryError('authority-unavailable', text, true);
      default:
        return new MeetingEntryError('entry-refused', text, false);
    }
  }
}
