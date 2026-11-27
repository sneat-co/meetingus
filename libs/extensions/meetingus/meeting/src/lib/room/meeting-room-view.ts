import { initialsOf, ownInitials } from './meeting-initials';
import {
  IMeetingFailure,
  IMeetingMediaParticipant,
  MeetingConnectionState,
  MeetingLeftCause,
  MeetingMediaFailureReason,
} from './meeting-media-adapter';

/**
 * Pure view-model functions for the room surface: what the buttons say, what
 * the status line says, how the people are listed. No Angular, no DOM, no
 * clock of their own; the component only renders them.
 */

export type MeetingRecordingState =
  | 'off'
  | 'asking'
  | 'waiting'
  | 'starting'
  | 'recording'
  | 'stopping'
  | 'unknown';

export interface IMeetingRecording {
  readonly state: MeetingRecordingState;
  /** People still to answer, while `waiting`. */
  readonly waitingCount?: number;
  /**
   * What the room says aloud for this state, instead of the pill's word: a
   * host sentence such as "This call is being recorded. Everyone here
   * agreed." (see `meetingConsentRecording`). Said once, when it changes;
   * '' says nothing.
   */
  readonly spoken?: string;
  /**
   * The pill's word for this state, instead of the room labels' one: the
   * consent set's, so the pill speaks the consent's language (e.g. "Recording
   * may be on" while `unknown`, from `meetingConsentRecording`).
   */
  readonly label?: string;
}

/**
 * Every word the surface says. A COMPLETE set per language: there is no
 * silent English fallback. Counts and names go through functions, so each
 * language can plural and order them itself, screen-reader strings included.
 * `MEETING_ROOM_LABELS_EN` is the English set; `withMeetingLabels` builds a
 * full set from another one on purpose.
 */
export interface IMeetingRoomLabels {
  /** BCP 47 tag; set on the surface as `lang`, and the default time locale. */
  lang: string;
  start: string;
  join: string;
  tryAgain: string;
  cancel: string;
  exit: string;
  leaving: string;
  backToSession: string;
  rejoin: string;
  /** The call may still be running (a host-provided adapter would not let go). */
  leaveUnconfirmed: string;
  joinWithAudioOnly: string;
  requesting: string;
  joining: string;
  reconnecting: string;
  left: string;
  /** "Opens at 18:55" */
  opensAt: (time: string) => string;
  /** "in 15 min"; given whole minutes, at least 1. */
  opensIn: (minutes: number) => string;
  nobodyHere: string;
  /** "3 people are here" */
  peopleHere: (count: number) => string;
  /** "Maria, Daniel and 1 more are here"; `more` may be 0. */
  peopleHereNamed: (names: readonly string[], more: number) => string;
  connectedAlone: string;
  connected: (count: number) => string;
  you: string;
  mute: string;
  unmute: string;
  stopVideo: string;
  startVideo: string;
  settings: string;
  camera: string;
  microphone: string;
  speakers: string;
  participants: string;
  /** Full spoken description of one person's tile. */
  tileDescription: (d: {
    name: string;
    speaking: boolean;
    micOff: boolean;
    cameraOff: boolean;
    pinned: boolean;
  }) => string;
  noVideoYet: string;
  testMode: string;
  recordingAsking: string;
  recordingWaiting: (count: number) => string;
  recordingStarting: string;
  recordingOn: string;
  recordingStopping: string;
  /** Not known whether capture is on: it may be (red pill), never "stopping". */
  recordingUnknown: string;
  cameraBlocked: string;
  microphoneBlocked: string;
  noCamera: string;
  noMicrophone: string;
  roomFull: string;
  roomClosed: string;
  entryExpired: string;
  network: string;
  offline: string;
  timeout: string;
  providerUnavailable: string;
  authorityUnavailable: string;
  entryRefused: string;
  otherFailure: string;
  /*
   * Added after the first release, so optional: a set that leaves one out
   * gets the English word (and `withMeetingLabels` warns in dev mode).
   */
  /** Pre-join: start the camera preview. */
  checkCamera?: string;
  /** Pre-join: stop the camera preview. */
  hidePreview?: string;
  /** Shown while the adapter reports a poor connection. */
  poorConnection?: string;
  /** Name of the "+N" chip that opens the full list of people. */
  showEveryone?: (count: number) => string;
  close?: string;
  /** Pre-join, while the camera starts for the preview. */
  waitingForCamera?: string;
  /** Pre-join, when the preview showed the camera is blocked or missing. */
  joinWithoutCamera?: string;
  /** Pre-join: the camera check found no camera; look again. */
  checkCameraAgain?: string;
  /** Pre-join: the camera check gave up waiting for the camera. */
  previewTimeout?: string;
  /** After the call: it is over (the room closed or its time ran out). */
  callEnded?: string;
  /** After the call: this person is out of it, and nobody can say why yet. */
  callEndedForYou?: string;
  /** After the call: the host confirmed this person was removed. */
  removedFromCall?: string;
  /**
   * After the call: the same entry was opened in another window or on
   * another device, which took this connection's place.
   */
  openedElsewhere?: string;
  /** The button that enters again here (a fresh entry, its own device slot). */
  rejoinHere?: string;
  /** Under the `rejoinHere` button: the other connection is left alone. */
  rejoinHereNote?: string;
  /**
   * In the call while the browser is offline: the room reconnects by itself
   * once the network is back (`reconnecting` is said when it is online).
   */
  offlineReconnecting?: string;
  /**
   * Under "Joining…" when the join takes longer than usual (10 s). A set in
   * another language without it shows nothing there.
   */
  joiningSlow?: string;
  /*
   * A meeting that requires video (`videoRequired`). The joining notice of a
   * group call, before entry or after a call ended:
   */
  /** "This group meets with cameras on." */
  videoRequiredLine?: string;
  /** The camera check found the camera blocked. */
  videoRequiredBlocked?: string;
  /** The camera check found no camera. */
  videoRequiredNoCamera?: string;
  /** The camera check gave up waiting for the camera. */
  videoRequiredNotStarted?: string;
  /** The entry will start with the camera off. */
  videoRequiredCameraOff?: string;
  /** The button that enters without a working camera (and so cut off). */
  joinAnyway?: string;
  /** Beside Join anyway (or Rejoin / Try again): what joining cut off means. */
  joinAnywayNote?: string;
  /** Over the stage of a cut-off device in a group call. */
  cutOffMessage?: string;
  /** The one way back from a cut-off (also the one-to-one notice's button). */
  turnCameraOn?: string;
  /** Turn camera on, busy, while the camera starts. */
  startingCamera?: string;
  /** Turn camera on failed: refused, or no picture within 10 s. */
  cameraStartFailed?: string;
  /** Right after a cut-off ended. */
  backInCall?: string;
  /** One-to-one call, own camera off: "Your camera is off — {name} can't see you." */
  oneToOneCameraOff?: (name: string) => string;
  /** The `name` of `oneToOneCameraOff` when the other person's is unknown. */
  otherPerson?: string;
  /*
   * Short words for the control row on phones (a room under 600 px wide),
   * where four buttons share the width: at most
   * `MEETING_CONTROL_LABEL_BUDGET` characters each, or they wrap. Left out,
   * the full word shows there too. The full action phrase (`mute`, `unmute`…)
   * stays the button's name and tooltip, and shows on wider screens. A noun
   * ("Mikrofon") is fine where the action cannot fit: the slashed icon and
   * the filled "off" style carry the state. See `MEETING_ROOM_SHORT_LABELS_DE`
   * and `_RU`.
   */
  muteShort?: string;
  unmuteShort?: string;
  stopVideoShort?: string;
  startVideoShort?: string;
  settingsShort?: string;
  exitShort?: string;
}

/** The words of the control row that have a short form for phones. */
export type IMeetingRoomShortLabels = Pick<
  IMeetingRoomLabels,
  | 'muteShort'
  | 'unmuteShort'
  | 'stopVideoShort'
  | 'startVideoShort'
  | 'settingsShort'
  | 'exitShort'
>;

/**
 * Characters a control label may have on a phone: four buttons share about
 * 360 px at 12 px bold. English needs no short forms ("Start video" is the
 * longest and fits); most other languages do.
 */
export const MEETING_CONTROL_LABEL_BUDGET = 9;

/** Recommended short control words for German (nouns; the icon shows the state). */
export const MEETING_ROOM_SHORT_LABELS_DE: Required<IMeetingRoomShortLabels> = {
  muteShort: 'Mikrofon',
  unmuteShort: 'Mikrofon',
  stopVideoShort: 'Kamera',
  startVideoShort: 'Kamera',
  settingsShort: 'Geräte',
  exitShort: 'Verlassen',
};

/** Recommended short control words for Russian (nouns; the icon shows the state). */
export const MEETING_ROOM_SHORT_LABELS_RU: Required<IMeetingRoomShortLabels> = {
  muteShort: 'Микрофон',
  unmuteShort: 'Микрофон',
  stopVideoShort: 'Камера',
  startVideoShort: 'Камера',
  settingsShort: 'Настройки',
  exitShort: 'Выйти',
};

/** The words of a call that is coming back after the network went away, or is slow to join. */
export type IMeetingRoomReconnectLabels = Pick<
  IMeetingRoomLabels,
  'reconnecting' | 'offlineReconnecting' | 'joiningSlow'
>;

/** Recommended German words for a call coming back (`du`, as the entry words). */
export const MEETING_ROOM_RECONNECT_LABELS_DE: Required<IMeetingRoomReconnectLabels> =
  {
    reconnecting: 'Verbindung unterbrochen. Wird wiederhergestellt…',
    offlineReconnecting: 'Du bist offline. Verbindung wird wiederhergestellt…',
    joiningSlow: 'Verbindung wird noch aufgebaut… Das dauert länger als sonst.',
  };

/** Recommended Russian words for a call coming back (`вы`, as the entry words). */
export const MEETING_ROOM_RECONNECT_LABELS_RU: Required<IMeetingRoomReconnectLabels> =
  {
    reconnecting: 'Связь прервалась. Переподключаемся…',
    offlineReconnecting: 'Вы не в сети. Переподключаемся…',
    joiningSlow:
      'Всё ещё подключаемся… Это занимает больше времени, чем обычно.',
  };

/** Each short control word and the full word it falls back to. */
const SHORT_KEYS = [
  ['muteShort', 'mute'],
  ['unmuteShort', 'unmute'],
  ['stopVideoShort', 'stopVideo'],
  ['startVideoShort', 'startVideo'],
  ['settingsShort', 'settings'],
  ['exitShort', 'exit'],
] as const;

/**
 * The control words a phone would show that are over its budget, as
 * `key: "word" (n)` (the full word's key when no short word is given); empty
 * when all fit. The English words are measured to fit and never listed. The
 * room warns about them in dev mode.
 */
export function meetingControlLabelProblems(
  l: Partial<IMeetingRoomLabels>,
): string[] {
  return SHORT_KEYS.flatMap(([short, full]) => {
    const key = l[short] ? short : full;
    const word = l[key];
    if (!word || (key === full && word === MEETING_ROOM_LABELS_EN[full])) {
      return [];
    }
    const n = Array.from(word).length;
    return n > MEETING_CONTROL_LABEL_BUDGET ? [`${key}: "${word}" (${n})`] : [];
  });
}

/** The optional words, as the surface uses them. */
export type IMeetingRoomLabelsResolved = Required<IMeetingRoomLabels>;

const listEn = (items: string[]) =>
  new Intl.ListFormat('en-GB', { style: 'long', type: 'conjunction' }).format(
    items,
  );

export const MEETING_ROOM_LABELS_EN: IMeetingRoomLabels = {
  lang: 'en',
  start: 'Start',
  join: 'Join',
  tryAgain: 'Try again',
  cancel: 'Cancel',
  exit: 'Exit',
  leaving: 'Leaving…',
  backToSession: 'Back to session',
  rejoin: 'Rejoin',
  leaveUnconfirmed: 'We could not confirm you left. Close this tab to be sure.',
  joinWithAudioOnly: 'Join with audio only',
  requesting: 'Connecting…',
  joining: 'Joining…',
  reconnecting: 'Connection lost. Reconnecting…',
  left: 'You left the room',
  opensAt: (time) => `Opens at ${time}`,
  opensIn: (m) =>
    m < 60
      ? `in ${m} min`
      : m % 60
        ? `in ${Math.floor(m / 60)} h ${m % 60} min`
        : `in ${m / 60} h`,
  nobodyHere: 'Nobody is here yet',
  peopleHere: (n) => (n === 1 ? '1 person is here' : `${n} people are here`),
  peopleHereNamed: (names, more) =>
    `${listEn([...names, ...(more > 0 ? [`${more} more`] : [])])} ${
      names.length + more === 1 ? 'is' : 'are'
    } here`,
  connectedAlone: 'Connected · you are the only one here',
  connected: (n) => `Connected · ${n} people here`,
  you: 'You',
  mute: 'Mute',
  unmute: 'Unmute',
  stopVideo: 'Stop video',
  startVideo: 'Start video',
  settings: 'Settings',
  camera: 'Camera',
  microphone: 'Microphone',
  speakers: 'Speakers',
  participants: 'People in the room',
  tileDescription: ({ name, speaking, micOff, cameraOff, pinned }) => {
    const state = [
      speaking ? 'speaking' : '',
      micOff ? 'microphone off' : '',
      cameraOff ? 'camera off' : '',
      pinned ? 'pinned' : '',
    ].filter(Boolean);
    return state.length ? `${name}, ${state.join(', ')}` : name;
  },
  noVideoYet: 'Video appears here when you join',
  testMode: 'TEST',
  recordingAsking: 'Asking to record',
  recordingWaiting: (n) => `Waiting for ${n} to answer`,
  recordingStarting: 'Recording is starting…',
  recordingOn: 'Recording',
  recordingStopping: 'Recording is stopping…',
  recordingUnknown: 'Recording may be on',
  cameraBlocked: 'Camera blocked. Allow it in your browser settings.',
  microphoneBlocked: 'Microphone blocked. Allow it in your browser settings.',
  noCamera: 'No camera found. You can join with audio only.',
  noMicrophone: 'No microphone found. Connect one to join.',
  roomFull: 'This call is full.',
  roomClosed: 'This room is closed.',
  entryExpired: 'Your entry has expired.',
  network: 'Connection problem. Check your network.',
  offline: 'You are offline. Reconnect to the internet.',
  timeout: 'This is taking too long.',
  providerUnavailable: 'The video service is not available right now.',
  authorityUnavailable: 'We could not check your entry right now.',
  entryRefused: "You can't enter right now.",
  otherFailure: 'Something went wrong.',
  checkCamera: 'Check camera',
  hidePreview: 'Hide preview',
  poorConnection: 'Your connection is unstable',
  showEveryone: (n) => `Show all ${n} people`,
  close: 'Close',
  waitingForCamera: 'Waiting for the camera…',
  joinWithoutCamera: 'Join without camera',
  checkCameraAgain: 'Check camera again',
  previewTimeout: 'The camera did not start.',
  callEnded: 'The call has ended.',
  callEndedForYou: "You're no longer in the call.",
  removedFromCall: 'You were removed from this call.',
  openedElsewhere: 'This call was opened in another window or device.',
  rejoinHere: 'Rejoin here',
  rejoinHereNote: 'Your other connection stays connected.',
  offlineReconnecting: "You're offline. Reconnecting…",
  joiningSlow: 'Still connecting… This is taking longer than usual.',
  videoRequiredLine: 'This group meets with cameras on.',
  videoRequiredBlocked:
    "Your camera is blocked. Allow it in your browser's site settings, then check again.",
  videoRequiredNoCamera: 'No camera was found.',
  videoRequiredNotStarted: 'The camera did not start.',
  videoRequiredCameraOff: "You'll join with your camera off.",
  joinAnyway: 'Join anyway',
  joinAnywayNote:
    "You won't see, hear or talk to the group until your camera is on. Your microphone stays off until you unmute.",
  cutOffMessage:
    "Your camera is off, so you can't see, hear or talk to the group. Turn it on to come back.",
  turnCameraOn: 'Turn camera on',
  startingCamera: 'Starting your camera…',
  cameraStartFailed: "We couldn't start your camera",
  backInCall: "You're in. Your microphone is off — unmute when you're ready.",
  oneToOneCameraOff: (name) => `Your camera is off — ${name} can't see you.`,
  otherPerson: 'the other person',
};

/**
 * The offline words while reconnecting. A set with its own `reconnecting`
 * words but no offline words of its own (none, or the English ones it was
 * spread over) keeps its `reconnecting` words: never English inside another
 * language. An English set gets the English offline words.
 */
function offlineReconnecting(l: IMeetingRoomLabels): string {
  const en = MEETING_ROOM_LABELS_EN;
  // A set with its own `reconnecting` words whose offline words are missing
  // or only the English ones (a translation spread over the English set).
  if (
    l.reconnecting !== en.reconnecting &&
    (!l.offlineReconnecting || l.offlineReconnecting === en.offlineReconnecting)
  ) {
    return l.reconnecting;
  }
  return l.offlineReconnecting || en.offlineReconnecting || l.reconnecting;
}

/**
 * A label set with every optional word filled in: from English, except the
 * short control words, which fall back to the set's own full words.
 */
export function resolveMeetingLabels(
  l: IMeetingRoomLabels,
): IMeetingRoomLabelsResolved {
  return {
    ...(MEETING_ROOM_LABELS_EN as IMeetingRoomLabelsResolved),
    ...l,
    muteShort: l.muteShort || l.mute,
    unmuteShort: l.unmuteShort || l.unmute,
    stopVideoShort: l.stopVideoShort || l.stopVideo,
    startVideoShort: l.startVideoShort || l.startVideo,
    settingsShort: l.settingsShort || l.settings,
    exitShort: l.exitShort || l.exit,
  };
}

/**
 * The small touches of the room, each on by default and each removable:
 * `speakingRing` (a gentle ring around whoever speaks), `layoutTransition`
 * (people slide into place when someone joins or leaves), `joiningPeople`
 * (who is there, under "Joining…"), `connectionHint` ("Your connection is
 * unstable", only when the adapter says so), `recordingPulse` (the
 * recording pill pulses once when recording starts) and `controlPeek` (on
 * hover or keyboard focus, Mute and Stop video flip once to show what a press
 * would do, then settle on the true icon; never on touch). Every motion also
 * stops under `prefers-reduced-motion`.
 */
export interface IMeetingRoomDelight {
  speakingRing?: boolean;
  layoutTransition?: boolean;
  joiningPeople?: boolean;
  connectionHint?: boolean;
  recordingPulse?: boolean;
  controlPeek?: boolean;
}

declare const ngDevMode: boolean | object | undefined;

/**
 * A full set built from another full set: the override is explicit. In dev
 * mode, a different-language override of the English set warns about every
 * word it leaves in English.
 */
export function withMeetingLabels(
  base: IMeetingRoomLabels,
  overrides: Partial<IMeetingRoomLabels>,
): IMeetingRoomLabels {
  if (
    typeof ngDevMode !== 'undefined' &&
    ngDevMode &&
    base === MEETING_ROOM_LABELS_EN &&
    overrides.lang &&
    !overrides.lang.startsWith('en')
  ) {
    const missing = Object.keys(base).filter((k) => !(k in overrides));
    if (missing.length) {
      console.warn(
        `sneat-meeting-room: labels for "${overrides.lang}" leave ${missing.length} words in English: ${missing.join(', ')}`,
      );
    }
  }
  return { ...base, ...overrides };
}

export interface IMeetingTimeFormat {
  /** IANA zone; default: the viewer's own. */
  timeZone?: string;
  /** BCP 47 locale; default: the label set's `lang`. */
  locale?: string;
  /** `h12` / `h23`; default: the locale's own. */
  hourCycle?: 'h12' | 'h23';
}

/** The time of an instant, in the locale, zone and hour cycle of the host. */
export function formatMeetingTime(
  instant: Date | string,
  format: IMeetingTimeFormat = {},
): string {
  return new Intl.DateTimeFormat(format.locale, {
    hour: format.hourCycle === 'h23' ? '2-digit' : 'numeric',
    minute: '2-digit',
    hourCycle: format.hourCycle,
    timeZone: format.timeZone,
  }).format(toDate(instant));
}

function toDate(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value);
}

/**
 * Whole minutes until the room opens, rounded up so it never says "in 0
 * min" before it opens; undefined when it is open already.
 */
export function minutesUntilOpen(
  opensAt: Date | string,
  now: Date,
): number | undefined {
  const ms = toDate(opensAt).getTime() - now.getTime();
  return ms > 0 ? Math.ceil(ms / 60000) : undefined;
}

export type MeetingActionKind =
  | 'start'
  | 'join'
  | 'retry'
  | 'audio-only'
  | 'opens-later'
  | 'back'
  | 'rejoin'
  /** Enter again here; the other connection stays (its own device slot). */
  | 'rejoin-here';

export interface IMeetingAction {
  kind: MeetingActionKind;
  label: string;
  disabled: boolean;
  /** A spinner shows in the button. */
  busy: boolean;
  /** A line under the button saying what it does (its description). */
  note?: string;
}

export interface IMeetingActions {
  primary?: IMeetingAction;
  secondary?: IMeetingAction;
  /** Countdown beside a button that is not yet enabled (not announced). */
  hint?: string;
  cancel: boolean;
  /**
   * "Back to session" is offered as a further, secondary button. When it is
   * the only way on (refused, or a failure that cannot be retried), it is the
   * `primary` action instead.
   */
  back: boolean;
}

export interface IMeetingStatusInput {
  connection: MeetingConnectionState;
  /** People present now, from the server. Undefined: not known (yet). */
  presentCount?: number;
  /** Everyone in the room now, you included; used once joined. */
  joinedCount?: number;
  /** Entry is being requested from the host. */
  requesting?: boolean;
  opensAt?: Date | string;
  now: Date;
  time?: IMeetingTimeFormat;
  /** The host's own words for why this person cannot enter. */
  refusal?: string;
  allowAudioOnly?: boolean;
  /** Offer "Back to session" (default true). */
  showBack?: boolean;
  /** A host-provided adapter would not confirm it left. */
  leaveUnconfirmed?: boolean;
  /** The adapter reports a poor connection (and the hint is wanted). */
  connectionPoor?: boolean;
  /** The host is being asked why the call ended (`explainEnding`). */
  explainingEnding?: boolean;
  /** The browser says it is offline (`navigator.onLine`). */
  offline?: boolean;
  /**
   * A joined call was lost to the network and the room stopped trying to
   * bring the person back: its Try again says Rejoin.
   */
  lostCall?: boolean;
  labels: IMeetingRoomLabels;
}

export type MeetingStatusTone = 'calm' | 'busy' | 'problem';

export interface IMeetingStatus {
  /** Said and shown; changes only on real events, never on a clock tick. */
  text: string;
  tone: MeetingStatusTone;
  /** The text is the "who is here" count line. */
  isCount?: boolean;
}

/** The usual answer to "can trying again help?" for each reason. */
export function defaultRetryable(reason: MeetingMediaFailureReason): boolean {
  return reason !== 'room-closed' && reason !== 'entry-refused';
}

export function meetingFailureText(
  failure: IMeetingFailure,
  l: IMeetingRoomLabels,
): string {
  if (failure.message) return failure.message;
  const messages: Record<MeetingMediaFailureReason, string> = {
    'permission-denied-camera': l.cameraBlocked,
    'permission-denied-microphone': l.microphoneBlocked,
    'no-camera': l.noCamera,
    'no-microphone': l.noMicrophone,
    'room-full': l.roomFull,
    'room-closed': l.roomClosed,
    'entry-expired': l.entryExpired,
    network: l.network,
    offline: l.offline,
    timeout: l.timeout,
    'provider-unavailable': l.providerUnavailable,
    'authority-unavailable': l.authorityUnavailable,
    'entry-refused': l.entryRefused,
    other: l.otherFailure,
  };
  return messages[failure.reason] ?? l.otherFailure;
}

export function meetingStatus(input: IMeetingStatusInput): IMeetingStatus {
  const l = input.labels;
  const c = input.connection;
  switch (c.status) {
    case 'failed':
      // The host's refusal is the reason once it is given (for example the
      // session closed while the room was bringing a lost call back).
      if (input.refusal) return { text: input.refusal, tone: 'problem' };
      return { text: meetingFailureText(c, l), tone: 'problem' };
    case 'joining':
      return { text: l.joining, tone: 'busy' };
    case 'reconnecting':
      return {
        text: input.offline ? offlineReconnecting(l) : l.reconnecting,
        tone: 'busy',
      };
    case 'joined': {
      if (input.connectionPoor) {
        return {
          text: resolveMeetingLabels(l).poorConnection,
          tone: 'problem',
        };
      }
      const n = input.joinedCount ?? 1;
      return {
        text: n > 1 ? l.connected(n) : l.connectedAlone,
        tone: 'calm',
      };
    }
    default:
      break;
  }
  if (input.requesting) return { text: l.requesting, tone: 'busy' };
  if (input.refusal) return { text: input.refusal, tone: 'problem' };
  if (c.status === 'left') {
    if (input.leaveUnconfirmed) {
      return { text: l.leaveUnconfirmed, tone: 'problem' };
    }
    const r = resolveMeetingLabels(l);
    switch (leftCause(c.cause)) {
      case undefined:
        return { text: l.left, tone: 'calm' };
      case 'removed':
        return { text: r.removedFromCall, tone: 'calm' };
      case 'displaced':
        return { text: r.openedElsewhere, tone: 'calm' };
      case 'ended-for-you':
        // A quiet spinner while the host is asked why.
        return {
          text: r.callEndedForYou,
          tone: input.explainingEnding ? 'busy' : 'calm',
        };
      default:
        return { text: r.callEnded, tone: 'calm' };
    }
  }
  if (input.opensAt && minutesUntilOpen(input.opensAt, input.now)) {
    return {
      text: l.opensAt(formatMeetingTime(input.opensAt, input.time)),
      tone: 'calm',
    };
  }
  const present = input.presentCount;
  if (present === undefined) return { text: '', tone: 'calm' };
  return {
    text: present <= 0 ? l.nobodyHere : l.peopleHere(present),
    tone: 'calm',
    isCount: true,
  };
}

/** Which buttons the surface offers outside the room, and how. */
export function meetingActions(input: IMeetingStatusInput): IMeetingActions {
  const l = input.labels;
  const c = input.connection;
  const none = { cancel: false, back: false } satisfies IMeetingActions;
  if (c.status === 'joining' || c.status === 'joined') return none;
  if (c.status === 'reconnecting') return none;
  // "Start" only when the count is known to be zero; "Join" otherwise.
  const entryKind = input.presentCount === 0 ? 'start' : 'join';
  const entry = (busy = false): IMeetingAction => ({
    kind: entryKind,
    label: entryKind === 'start' ? l.start : l.join,
    disabled: busy,
    busy,
  });
  if (input.requesting) {
    return { primary: entry(true), cancel: true, back: false };
  }
  const back: IMeetingAction = {
    kind: 'back',
    label: l.backToSession,
    disabled: false,
    busy: false,
  };
  const offerBack = input.showBack !== false;
  // With nothing else to do, "Back to session" is the primary action.
  if (input.refusal) {
    return {
      primary: offerBack ? back : undefined,
      cancel: false,
      back: false,
    };
  }
  const mins = input.opensAt
    ? minutesUntilOpen(input.opensAt, input.now)
    : undefined;
  if (input.opensAt && mins) {
    return {
      primary: {
        kind: 'opens-later',
        label: l.opensAt(formatMeetingTime(input.opensAt, input.time)),
        disabled: true,
        busy: false,
      },
      hint: l.opensIn(mins),
      cancel: false,
      back: false,
    };
  }
  if (c.status === 'failed') {
    const retry: IMeetingAction = {
      kind: 'retry',
      label: input.lostCall ? l.rejoin : l.tryAgain,
      disabled: false,
      busy: false,
    };
    const audio: IMeetingAction = {
      kind: 'audio-only',
      label: l.joinWithAudioOnly,
      disabled: false,
      busy: false,
    };
    const canRetry = c.retryable ?? defaultRetryable(c.reason);
    const audioOk =
      input.allowAudioOnly !== false &&
      (c.reason === 'no-camera' || c.reason === 'permission-denied-camera');
    const [primary, secondary] =
      audioOk && c.reason === 'no-camera'
        ? [audio, canRetry ? retry : undefined]
        : [canRetry ? retry : undefined, audioOk ? audio : undefined];
    if (!primary) {
      return {
        primary: offerBack ? back : undefined,
        cancel: false,
        back: false,
      };
    }
    if (c.backFirst && primary === retry && offerBack) {
      // Something has to happen elsewhere first: the way back leads.
      return { primary: back, secondary: retry, cancel: false, back: false };
    }
    return { primary, secondary, cancel: false, back: offerBack };
  }
  if (c.status === 'left') {
    const cause = leftCause(c.cause);
    const onlyBack: IMeetingActions = {
      primary: offerBack ? back : undefined,
      cancel: false,
      back: false,
    };
    switch (cause) {
      case undefined: {
        // The person pressed Exit: back first, Rejoin as the second way.
        const rejoin: IMeetingAction = {
          ...entry(),
          kind: 'rejoin',
          label: l.rejoin,
        };
        if (!offerBack) return { primary: rejoin, cancel: false, back: false };
        return { primary: back, secondary: rejoin, cancel: false, back: false };
      }
      case 'displaced': {
        // Through the entry again: a fresh entry is admitted on a free
        // device slot and never disconnects the other connection.
        const r = resolveMeetingLabels(l);
        return {
          primary: {
            ...entry(),
            kind: 'rejoin-here',
            label: r.rejoinHere,
            note: r.rejoinHereNote,
          },
          cancel: false,
          back: offerBack,
        };
      }
      case 'ended-for-you': {
        // Most often the session simply closed: the way back leads, and Try
        // again (a fresh entry, never the old credential) is the second way.
        // While the host is asked why, only the way back.
        if (input.explainingEnding) return onlyBack;
        const retry: IMeetingAction = {
          ...entry(),
          kind: 'retry',
          label: l.tryAgain,
        };
        if (!offerBack) return { primary: retry, cancel: false, back: false };
        return { primary: back, secondary: retry, cancel: false, back: false };
      }
      default:
        // Ended or removed: nothing to rejoin.
        return onlyBack;
    }
  }
  return { primary: entry(), cancel: false, back: false };
}

const LEFT_CAUSES: readonly MeetingLeftCause[] = [
  'ended',
  'removed',
  'displaced',
  'ended-for-you',
];

/** A cause as the surface handles it: one it does not know is `ended`. */
function leftCause(
  cause: MeetingLeftCause | undefined,
): MeetingLeftCause | undefined {
  if (cause === undefined) return undefined;
  return LEFT_CAUSES.includes(cause) ? cause : 'ended';
}

/** The line naming who is here, from names the host supplied. */
export function meetingNamesLine(
  names: readonly string[] | undefined,
  presentCount: number | undefined,
  l: IMeetingRoomLabels,
): string {
  const shown = (names ?? []).filter(Boolean).slice(0, 2);
  if (!shown.length) return '';
  const more = Math.max(0, (presentCount ?? shown.length) - shown.length);
  return l.peopleHereNamed(shown, more);
}

export function meetingRecordingText(
  recording: IMeetingRecording | undefined,
  l: IMeetingRoomLabels,
): string {
  if (recording?.label && recording.state !== 'off') return recording.label;
  switch (recording?.state) {
    case 'asking':
      return l.recordingAsking;
    case 'waiting':
      return l.recordingWaiting(recording.waitingCount ?? 0);
    case 'starting':
      return l.recordingStarting;
    case 'recording':
      return l.recordingOn;
    case 'stopping':
      return l.recordingStopping;
    case 'unknown':
      return l.recordingUnknown;
    default:
      return '';
  }
}

export interface IMeetingTile {
  alias: string;
  /** What is shown: "You" for the local tile. */
  name: string;
  /**
   * From the person's own name; for you, from yours when the host gave one
   * (never from "You"), else empty.
   */
  initials: string;
  isLocal: boolean;
  audioOn: boolean;
  videoOn: boolean;
  isActiveSpeaker: boolean;
  pinned: boolean;
  /** Full spoken description, state included (never colour alone). */
  description: string;
}

/** Everyone, in stable order (it does not reshuffle as people speak). */
export function meetingPeople(input: {
  participants: readonly IMeetingMediaParticipant[];
  pinnedAlias?: string;
  labels: IMeetingRoomLabels;
}): IMeetingTile[] {
  const l = input.labels;
  return input.participants.map((p) => {
    const name = p.isLocal ? l.you : p.displayName;
    const pinned = p.alias === input.pinnedAlias;
    return {
      alias: p.alias,
      name,
      initials: p.isLocal
        ? ownInitials(p.displayName, l.you)
        : initialsOf(p.displayName),
      isLocal: p.isLocal,
      audioOn: p.audioOn,
      videoOn: p.videoOn,
      isActiveSpeaker: p.isActiveSpeaker,
      pinned,
      description: l.tileDescription({
        name,
        speaking: p.isActiveSpeaker,
        micOff: !p.audioOn,
        cameraOff: !p.videoOn,
        pinned,
      }),
    };
  });
}
