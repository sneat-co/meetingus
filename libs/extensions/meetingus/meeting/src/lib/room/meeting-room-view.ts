import {
  IMeetingMediaParticipant,
  MeetingConnectionState,
  MeetingMediaFailureReason,
} from './meeting-media-adapter';

/**
 * Pure view-model functions for the room surface: what the entry button
 * says, what the status line says, how the people are laid out. No Angular,
 * no DOM, no clock of their own; the component only renders them.
 *
 * Words are generic defaults; the host app can reword any of them, and
 * supplies its own text for refusals (`refusal`).
 */

export interface IMeetingRoomLabels {
  start: string;
  join: string;
  tryAgain: string;
  exit: string;
  /** `{time}` is the opening time, e.g. "18:55". */
  opensAt: string;
  /** `{when}` is the countdown, e.g. "in 12 min". */
  opensIn: string;
  /** `{minutes}` */
  inMinutes: string;
  /** `{hours}`, `{minutes}` */
  inHoursMinutes: string;
  /** `{hours}` */
  inHours: string;
  nobodyHere: string;
  /** `{count}` */
  onePersonHere: string;
  somePeopleHere: string;
  joining: string;
  /** `{count}`: how many are in the room, you included. */
  connectedOne: string;
  connectedMany: string;
  reconnecting: string;
  left: string;
  you: string;
  speaking: string;
  microphoneOn: string;
  microphoneOff: string;
  cameraOn: string;
  cameraOff: string;
  joinWithAudioOnly: string;
  recoverCameraBlocked: string;
  recoverMicrophoneBlocked: string;
  recoverNoCamera: string;
  recoverNoMicrophone: string;
  roomFull: string;
  tokenRejected: string;
  network: string;
  entryRefused: string;
  noVideoYet: string;
  participants: string;
  camera: string;
  microphone: string;
  speakers: string;
  testMode: string;
}

export const MEETING_ROOM_LABELS: IMeetingRoomLabels = {
  start: 'Start',
  join: 'Join',
  tryAgain: 'Try again',
  exit: 'Exit',
  opensAt: 'Opens at {time}',
  opensIn: '{when}',
  inMinutes: 'in {minutes} min',
  inHoursMinutes: 'in {hours} h {minutes} min',
  inHours: 'in {hours} h',
  nobodyHere: 'Nobody is here yet',
  onePersonHere: '1 person is here',
  somePeopleHere: '{count} people are here',
  joining: 'Joining…',
  connectedOne: 'Connected · you are the only one here',
  connectedMany: 'Connected · {count} people here',
  reconnecting: 'Connection lost. Reconnecting…',
  left: 'You left the room',
  you: 'You',
  speaking: 'speaking',
  microphoneOn: 'Microphone: on',
  microphoneOff: 'Microphone: off',
  cameraOn: 'Camera: on',
  cameraOff: 'Camera: off',
  joinWithAudioOnly: 'Join with audio only',
  recoverCameraBlocked:
    'Camera blocked — allow it in your browser settings, then Try again',
  recoverMicrophoneBlocked:
    'Microphone blocked — allow it in your browser settings, then Try again',
  recoverNoCamera: 'No camera found — join with audio only',
  recoverNoMicrophone: 'No microphone found — connect one, then Try again',
  roomFull: 'This room is full',
  tokenRejected: 'Your entry has expired. Try again',
  network: 'Connection problem. Check your network, then Try again',
  entryRefused: "You can't enter right now",
  noVideoYet: 'Video appears here when you join',
  participants: 'People in the room',
  camera: 'Camera',
  microphone: 'Microphone',
  speakers: 'Speakers',
  testMode: 'TEST',
};

export function meetingRoomLabels(
  overrides?: Partial<IMeetingRoomLabels>,
): IMeetingRoomLabels {
  return { ...MEETING_ROOM_LABELS, ...overrides };
}

function fill(template: string, values: Record<string, string | number>) {
  return template.replace(/\{(\w+)\}/g, (m, k: string) =>
    k in values ? String(values[k]) : m,
  );
}

function toDate(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value);
}

/** "HH:MM" (24-hour) of an instant, in the given IANA zone or the viewer's own. */
export function formatMeetingTime(
  instant: Date | string,
  timeZone?: string,
): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone,
  }).formatToParts(toDate(instant));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '00';
  return `${get('hour')}:${get('minute')}`;
}

/**
 * How long until the room opens, to the minute (rounded up, so it never says
 * "in 0 min" before it opens). Undefined when it is open already. Whole
 * minutes only: nothing here changes every second.
 */
export function opensInText(
  opensAt: Date | string,
  now: Date,
  labels: IMeetingRoomLabels = MEETING_ROOM_LABELS,
): string | undefined {
  const ms = toDate(opensAt).getTime() - now.getTime();
  if (!(ms > 0)) return undefined;
  const total = Math.ceil(ms / 60000);
  if (total < 60) return fill(labels.inMinutes, { minutes: total });
  const hours = Math.floor(total / 60);
  const minutes = total % 60;
  return minutes
    ? fill(labels.inHoursMinutes, { hours, minutes })
    : fill(labels.inHours, { hours });
}

export type MeetingEntryKind =
  'start' | 'join' | 'opens-later' | 'retry' | 'refused' | 'in-room';

export interface IMeetingEntryInput {
  /** People present now, from the server. Unknown counts as nobody. */
  presentCount?: number;
  opensAt?: Date | string;
  now: Date;
  timeZone?: string;
  /** The host's own words for why this person cannot enter. */
  refusal?: string;
  connection: MeetingConnectionState;
  labels?: Partial<IMeetingRoomLabels>;
}

export interface IMeetingEntryModel {
  kind: MeetingEntryKind;
  label: string;
  disabled: boolean;
  /** No entry button at all (in the room, or refused). */
  hidden: boolean;
  /** Countdown or refusal text shown beside the button. */
  hint?: string;
}

export function meetingEntryModel(
  input: IMeetingEntryInput,
): IMeetingEntryModel {
  const l = meetingRoomLabels(input.labels);
  const status = input.connection.status;
  if (
    status === 'joining' ||
    status === 'joined' ||
    status === 'reconnecting'
  ) {
    return { kind: 'in-room', label: '', disabled: true, hidden: true };
  }
  if (input.refusal) {
    return {
      kind: 'refused',
      label: '',
      disabled: true,
      hidden: true,
      hint: input.refusal,
    };
  }
  const opensIn = input.opensAt
    ? opensInText(input.opensAt, input.now, l)
    : undefined;
  if (input.opensAt && opensIn) {
    return {
      kind: 'opens-later',
      label: fill(l.opensAt, {
        time: formatMeetingTime(input.opensAt, input.timeZone),
      }),
      disabled: true,
      hidden: false,
      hint: fill(l.opensIn, { when: opensIn }),
    };
  }
  if (status === 'failed') {
    return { kind: 'retry', label: l.tryAgain, disabled: false, hidden: false };
  }
  return (input.presentCount ?? 0) > 0
    ? { kind: 'join', label: l.join, disabled: false, hidden: false }
    : { kind: 'start', label: l.start, disabled: false, hidden: false };
}

export interface IMeetingRecovery {
  reason: MeetingMediaFailureReason;
  message: string;
  /** Whether "Join with audio only" is offered next to Try again. */
  offerAudioOnly: boolean;
}

/** The words and the next action for each way entry can fail. */
export function meetingRecovery(
  reason: MeetingMediaFailureReason,
  labels?: Partial<IMeetingRoomLabels>,
  refusal?: string,
): IMeetingRecovery {
  const l = meetingRoomLabels(labels);
  const messages: Record<MeetingMediaFailureReason, string> = {
    'permission-denied-camera': l.recoverCameraBlocked,
    'permission-denied-microphone': l.recoverMicrophoneBlocked,
    'no-camera': l.recoverNoCamera,
    'no-microphone': l.recoverNoMicrophone,
    'room-full': l.roomFull,
    'token-rejected': l.tokenRejected,
    network: l.network,
    'entry-refused': refusal || l.entryRefused,
  };
  return {
    reason,
    message: messages[reason],
    offerAudioOnly: reason === 'no-camera',
  };
}

export interface IMeetingStatusInput {
  connection: MeetingConnectionState;
  presentCount?: number;
  /** Everyone in the room now, you included; used once joined. */
  joinedCount?: number;
  opensAt?: Date | string;
  now: Date;
  timeZone?: string;
  refusal?: string;
  labels?: Partial<IMeetingRoomLabels>;
}

/**
 * The one line of status text. It changes only on real events (state,
 * arrivals, the minute), never on a clock tick, so it is safe to announce.
 */
export function meetingStatusLine(input: IMeetingStatusInput): string {
  const l = meetingRoomLabels(input.labels);
  const c = input.connection;
  switch (c.status) {
    case 'failed':
      return meetingRecovery(c.reason, input.labels, input.refusal).message;
    case 'joining':
      return l.joining;
    case 'joined': {
      const n = input.joinedCount ?? 1;
      return n > 1 ? fill(l.connectedMany, { count: n }) : l.connectedOne;
    }
    case 'reconnecting':
      return l.reconnecting;
    default:
      break;
  }
  if (input.refusal) return input.refusal;
  if (c.status === 'left') return l.left;
  if (input.opensAt) {
    const opensIn = opensInText(input.opensAt, input.now, l);
    if (opensIn) {
      return `${fill(l.opensAt, {
        time: formatMeetingTime(input.opensAt, input.timeZone),
      })} · ${fill(l.opensIn, { when: opensIn })}`;
    }
  }
  const present = input.presentCount ?? 0;
  if (present <= 0) return l.nobodyHere;
  return present === 1
    ? l.onePersonHere
    : fill(l.somePeopleHere, { count: present });
}

export interface IMeetingTile {
  alias: string;
  /** What is shown: "You" for the local tile. */
  name: string;
  initials: string;
  isLocal: boolean;
  audioOn: boolean;
  videoOn: boolean;
  isActiveSpeaker: boolean;
  /** Full spoken description, state included (never colour alone). */
  description: string;
}

export interface IMeetingTileLayout {
  /** The viewed participant, or undefined when nobody is in the room. */
  large: IMeetingTile | undefined;
  /** Everyone else, in stable order (it does not reshuffle as people speak). */
  strip: IMeetingTile[];
  /** `scroll`: one large tile and a horizontally scrollable strip. */
  stripMode: 'side' | 'scroll';
}

/** At or below this width there is one large tile and a scrolling strip. */
export const MEETING_NARROW_WIDTH = 390;

export function meetingTileLayout(input: {
  participants: readonly IMeetingMediaParticipant[];
  /** The viewer picked this one; wins over the active speaker. */
  pinnedAlias?: string;
  /** Width of the room area in CSS pixels; unknown counts as wide. */
  width?: number;
  labels?: Partial<IMeetingRoomLabels>;
}): IMeetingTileLayout {
  const l = meetingRoomLabels(input.labels);
  const tiles = input.participants.map((p) => toTile(p, l));
  const stripMode =
    input.width !== undefined && input.width <= MEETING_NARROW_WIDTH
      ? 'scroll'
      : 'side';
  const large =
    tiles.find((t) => t.alias === input.pinnedAlias) ??
    tiles.find((t) => t.isActiveSpeaker) ??
    tiles.find((t) => !t.isLocal) ??
    tiles[0];
  return {
    large,
    strip: tiles.filter((t) => t !== large),
    stripMode,
  };
}

function toTile(p: IMeetingMediaParticipant, l: IMeetingRoomLabels) {
  const name = p.isLocal ? l.you : p.displayName;
  const state = [
    p.isActiveSpeaker ? l.speaking : '',
    p.audioOn ? '' : 'microphone off',
    p.videoOn ? '' : 'camera off',
  ].filter(Boolean);
  return {
    alias: p.alias,
    name,
    initials: initialsOf(p.displayName),
    isLocal: p.isLocal,
    audioOn: p.audioOn,
    videoOn: p.videoOn,
    isActiveSpeaker: p.isActiveSpeaker,
    description: state.length ? `${name}, ${state.join(', ')}` : name,
  } satisfies IMeetingTile;
}

function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return '?';
  const first = Array.from(words[0])[0];
  const last = words.length > 1 ? Array.from(words[words.length - 1])[0] : '';
  return (first + last).toUpperCase();
}
