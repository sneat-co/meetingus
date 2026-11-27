import { IMeetingRecording } from './meeting-room-view';

/**
 * Recording consent as the room shows it: the request someone made (for
 * the whole series of the group's calls or for one call), the viewer's own
 * answer, and where recording stands, never who has not answered or who
 * said no, and never how many. A typed mirror of the server's consent domain
 * (`consent4meetingus`). Pure: no Angular.
 *
 * The wording shown must be provably the wording consented to: the server's
 * disclosure names the wording (`wordingId`, `locale`) and carries every
 * fact the sentences need. A label set renders a request only when it is
 * that wording; the answer echoes the disclosure's identity unchanged.
 */

/** Call kind; selects the wording (one-to-one has no group or sharing sentences). */
export type MeetingConsentKind = 'group' | 'one_to_one';

/** The product's facts the wording states, as the server hashed them. All required. */
export interface IMeetingConsentFacts {
  /** Who carries out the recording, e.g. "Petamatic Limited". */
  readonly company: string;
  /** Who reviews reports, e.g. "CommittedMe moderators". */
  readonly moderators: string;
  /** Where to ask for an early deletion. */
  readonly privacyEmail: string;
  /** The group's name (one-to-one: the pair's or session's name). */
  readonly groupName: string;
  /** Who can approve a missed member's request: the mentor or the creator. */
  readonly approver: 'mentor' | 'creator';
  /** The group lets members who missed a call watch its recording. */
  readonly missedMembersCanWatch: boolean;
  /** A one-to-one call; must agree with the disclosure's `kind`. */
  readonly oneToOne: boolean;
}

/** What identifies the wording consented to; echoed unchanged with every answer. */
export interface IMeetingConsentDisclosureRef {
  /** The wording the server hashed, e.g. "cm-recording-consent-v1-draft". */
  readonly wordingId: string;
  /** Its language, e.g. "en". */
  readonly locale: string;
  readonly version: number;
  readonly hash: string;
  readonly kind: MeetingConsentKind;
}

/** The server's disclosure: the wording's identity and the facts it states. */
export interface IMeetingConsentDisclosure extends IMeetingConsentDisclosureRef {
  readonly facts: IMeetingConsentFacts;
}

/** A request to record. */
export interface IMeetingConsentRequest {
  /** The server's id of the ask, if it has one; passed back. */
  readonly requestId?: string;
  /** `series`: all the group's calls; `call`: this one call. */
  readonly scope: 'series' | 'call';
  /** Display name of who asked (from the host's names, never an id); '' when unknown: the labels' neutral `askedByUnknown` is said. */
  readonly askedBy: string;
  /** The call the prompt is about (opaque id). */
  readonly occurrenceId: string;
  /** Its scheduled start, as the server sent it. */
  readonly occurrenceStart: string;
  readonly disclosure: IMeetingConsentDisclosure;
  /**
   * What would be shown is not what the server hashed (the client
   * recomputes the disclosure hash): the request is not shown and nothing
   * can be answered ("can't be shown right now").
   */
  readonly unverified?: boolean;
  /**
   * No request is open (the viewer's yes stands): only taking it back is
   * offered, never a yes.
   */
  readonly withdrawOnly?: boolean;
}

/** The viewer's own effective answer, as the server holds it. */
export type MeetingConsentMine =
  /** No answer yet: the prompt is shown until they press one (or "Decide later"). */
  | 'needed'
  /** Yes to every call of the series. */
  | 'series'
  /** Yes to this one call. */
  | 'call'
  /** Yes to the series, but not this call (a "Not this call"). */
  | 'series-except-call'
  /** No, by the request's scope: to the series (`scope: none`) or to this call. */
  | 'no'
  /** No to every call of the series (the server's `no_series`), whatever is asked now. */
  | 'no-series'
  /** No to this call (the server's `no_call`), whatever is asked now. */
  | 'no-call'
  /** A series yes taken back: no call is recorded from now on. */
  | 'withdrawn';

/**
 * Where recording stands for everyone in the call. Refused and unanswered
 * are ONE state (`waiting`): nobody can tell who, or whether anyone said no.
 */
export type MeetingConsentRecordingState =
  | 'off'
  /** Asked; not recording until everyone in the call has agreed. */
  | 'waiting'
  | 'starting'
  | 'recording'
  | 'stopping'
  /**
   * Not known: a stop not confirmed, a value this app does not know, or the
   * server not answering. Capture may be on: the red pill says "Recording
   * may be on" and the line says to assume it is (never "stopping"); no
   * Start and no Stop.
   */
  | 'unknown'
  /** A start failed: nothing is being recorded. */
  | 'failed';

const RECORDING_STATES: readonly MeetingConsentRecordingState[] = [
  'off',
  'waiting',
  'starting',
  'recording',
  'stopping',
  'unknown',
  'failed',
];

/**
 * Fails closed: any value outside the known states, or none, is `unknown`
 * (capture may be on), never `off`.
 */
export function consentRecordingState(
  v: unknown,
): MeetingConsentRecordingState {
  return RECORDING_STATES.includes(v as MeetingConsentRecordingState)
    ? (v as MeetingConsentRecordingState)
    : 'unknown';
}

/** Capture is, or may be, on: the pill shows. */
function capturing(r: MeetingConsentRecordingState): boolean {
  return (
    r === 'starting' || r === 'recording' || r === 'stopping' || r === 'unknown'
  );
}

/** The viewer's yes is in force for some call: they can always take it back. */
export function consentYesInForce(
  mine: MeetingConsentMine | undefined,
): boolean {
  return mine === 'series' || mine === 'call' || mine === 'series-except-call';
}

export interface IMeetingConsentState {
  readonly request?: IMeetingConsentRequest;
  readonly mine?: MeetingConsentMine;
  readonly recording: MeetingConsentRecordingState;
  /** The viewer may start and stop recording (the server decides who). */
  readonly canControlRecording?: boolean;
}

/** Everything a sentence of the prompt may need. */
export interface IMeetingConsentText extends IMeetingConsentFacts {
  readonly askedBy: string;
  /** "Tue 19 Nov, 19:00", formatted in the viewer's locale and zone. */
  readonly callTime: string;
}

/**
 * Every word of the consent prompt and the recording line, a COMPLETE set
 * per language. A set renders exactly one wording: its `wordingId` and
 * `locale` must equal the disclosure's. The shipped sets follow consent
 * wording draft v1 (2026-11-12), which is NOT approved legal text:
 * `draftNotice` says so on screen until a reviewed set replaces it.
 */
export interface IMeetingConsentLabels {
  /** The wording this set renders (the disclosure must name it). */
  wordingId: string;
  /** Its language as a BCP 47 tag (the disclosure must name it). */
  locale: string;
  /** Shown on the prompt while the wording is a draft; '' hides it. */
  draftNotice: string;
  /** Shown instead of a request in a wording this set is not, while recording is known to be off: ends "Recording stays off." */
  wordingMismatch: string;
  /** `wordingMismatch` while the call is, or may be, recording (`starting`, `recording`, `stopping`, `unknown`): nothing about recording, the pill carries it. Optional: English when left out. */
  wordingMismatchCapturing?: string;
  /** Shown instead of a request whose disclosure lacks a fact, or that is not what the server hashed, while recording is known to be off: ends "Recording stays off." */
  requestUnavailable: string;
  /** `requestUnavailable` while the call is, or may be, recording: nothing about recording, the pill carries it. Optional: English when left out. */
  requestUnavailableCapturing?: string;
  /** Who asked, when the host has no name for them (never an id). */
  askedByUnknown: (t: IMeetingConsentFacts) => string;
  /** An answer refused because the request changed (`stale_disclosure`, `state_changed`): NOT saved. */
  noticeChanged: string;
  /** A "no" or a withdrawal not stored yet while nothing is being captured: the client keeps retrying it. */
  noticeRetrying: string;
  /**
   * A withdrawal (or a "no") not stored yet while the call is, or may be,
   * recording (`starting`, `recording`, `stopping`, `unknown`): never
   * "Recording stays off", since capture goes on until the server stores it.
   */
  noticeRetryingWithdrawal: string;
  /**
   * `noticeRetrying` when this browser could not keep the answer (private
   * mode, a full quota, storage cleared): closing the page would lose it.
   * Optional: English when left out.
   */
  noticeRetryingUnkept?: string;
  /** `noticeRetryingWithdrawal` when this browser could not keep it. Optional: English when left out. */
  noticeRetryingWithdrawalUnkept?: string;
  /** Not saved, and retrying cannot help: the meeting is not there (a `not_found` refusal). Nothing about recording. Optional: English when left out. */
  noticeGone?: string;
  /** A "no" or a withdrawal made in another call, kept on this device, is not saved there yet: it is being sent again. Nothing about recording. Optional: English when left out. */
  noticeElsewhereNotSaved?: string;
  /** A "no" or a withdrawal made in another call was refused there for good: not saved and not sent again. Nothing about recording. Optional: English when left out. */
  noticeElsewhereRefused?: string;
  /** The control that closes a result line (`result`), once read. Optional: English when left out. */
  noticeDismiss?: string;
  /** An answer that could not be saved (no answer from the server, or refused). */
  noticeNotSaved: string;
  /** An answer refused because consent is not available right now, while recording is known to be off: ends "Recording stays off." */
  noticeUnavailable: string;
  /** `noticeUnavailable` while the call is, or may be, recording: nothing about recording. Optional: English when left out. */
  noticeUnavailableCapturing?: string;
  /** Too many answers or requests in a short time (429). */
  noticeTooMany: string;
  /** Asking refused: someone else's request is open. */
  askOpen: string;
  /** Asking refused: the person holds the most open single-call requests. */
  askLimit: string;
  /** Asking failed or was refused for another reason. */
  askNotSent: string;
  /** Asking refused: the viewer may not ask now (no right, not connected, a cancelled meeting). Trying again does not help. */
  askNotAllowed?: string;
  seriesTitle: (t: IMeetingConsentText) => string;
  callTitle: string;
  changeTitle: string;
  seriesBody: (t: IMeetingConsentText) => string;
  callBody: (t: IMeetingConsentText) => string;
  seriesPoints: (t: IMeetingConsentText) => string[];
  callPoints: (t: IMeetingConsentText) => string[];
  yesSeries: string;
  yesSeriesNote: (t: IMeetingConsentText) => string;
  onlyThisCall: string;
  onlyThisCallNote: (t: IMeetingConsentText) => string;
  no: string;
  noNote: string;
  yesCall: string;
  /** Closes the prompt without answering (counts as not agreed). */
  decideLater: string;
  /** Under "Decide later": what putting it off means, while recording is known to be off ("Recording stays off until you answer."). */
  decideLaterNote: string;
  /** Under "Decide later" while the call is, or may be, recording: nothing about recording being off. Optional: English when left out. */
  decideLaterNoteCapturing?: string;
  /** On the text's foot while more of it is below (a scroll hint). */
  scrollForMore: string;
  /** The chip that re-opens a prompt put off: "Recording request · Answer". */
  deferredChip: string;
  deferredAnswer: string;
  /** Under the choices (series request). */
  seriesReassurance: (t: IMeetingConsentText) => string;
  /** Under the choices (single call). */
  callReassurance: (t: IMeetingConsentText) => string;
  privacyNotice: string;
  answersLabel: string;
  yourAnswerSeries: string;
  yourAnswerCall: string;
  yourAnswerSeriesExceptCall: string;
  yourAnswerNoSeries: (t: IMeetingConsentText) => string;
  yourAnswerNoCall: string;
  yourAnswerWithdrawn: string;
  withdrawSeries: string;
  /** In the call only ('' before joining). */
  withdrawSeriesNote: (inCall: boolean) => string;
  /** A yes for this one call only, taken back. */
  withdrawCall: string;
  withdrawThisCall: string;
  withdrawThisCallNote: (inCall: boolean) => string;
  /** After "Not this call": record this call after all. */
  recordThisCallToo: string;
  keepAnswer: string;
  /**
   * Asked, not recording: refused and unanswered alike, no count. Said to a
   * viewer who said yes or has not answered yet.
   */
  waiting: string;
  /**
   * Asked, not recording, said to a viewer whose own answer keeps this call
   * unrecorded (a no, "Not this call", a withdrawal): never "waiting for
   * everyone", as if recording could still start. Just "Not recording.":
   * the viewer's answer is the line below it ("You said no to…").
   * Optional: English when left out.
   */
  waitingSaidNo?: string;
  /**
   * As `waitingSaidNo`, when the viewer's answer has no line of its own (a
   * request that cannot be shown, or none): "Not recording. You said no."
   * Optional: English when left out.
   */
  waitingSaidNoAlone?: string;
  /** Recording, said to a viewer whose yes covers this call. */
  recording: string;
  /** Recording, said to anyone else (never "everyone here agreed" to someone who has not). */
  recordingNeutral?: string;
  starting: string;
  stopping: string;
  /** Not known whether capture is on (`unknown`): assume it is. Never "stopping". Optional: English when left out. */
  unknown?: string;
  /** The room's pill while `unknown`: "Recording may be on" (red, as recording). Optional: English when left out. */
  recordingMayBeOn?: string;
  failed: string;
  /** After a series withdrawal only. */
  withdrawnNote: (t: IMeetingConsentText) => string;
  changeAnswer: string;
  startRecording: string;
  stopRecording: string;
  /** Said when a request appears and focus stays where the person is. */
  promptAnnouncement: (title: string) => string;
}

/** The draft v1 wording id every shipped set renders. */
export const MEETING_CONSENT_WORDING_V1_DRAFT = 'cm-recording-consent-v1-draft';

const by = (t: IMeetingConsentText, mentor: string, creator: string) =>
  t.approver === 'mentor' ? mentor : creator;

/** English, matching consent wording draft v1 (DRAFT: not approved legal text). */
export const MEETING_CONSENT_LABELS_EN: Required<IMeetingConsentLabels> = {
  wordingId: MEETING_CONSENT_WORDING_V1_DRAFT,
  locale: 'en',
  draftNotice: 'Draft wording, not yet reviewed',
  wordingMismatch:
    "We can't show the recording request in this version of the app. Recording stays off.",
  wordingMismatchCapturing:
    "We can't show the recording request in this version of the app.",
  requestUnavailable:
    "The recording request can't be shown right now. Recording stays off.",
  requestUnavailableCapturing:
    "The recording request can't be shown right now.",
  askedByUnknown: (t) =>
    t.oneToOne ? 'The other person' : 'Someone in this group',
  noticeChanged:
    'Your answer was not saved. The recording request changed. Please read it again.',
  noticeRetrying: 'Not saved yet — retrying. Recording stays off.',
  noticeRetryingWithdrawal:
    'Not saved yet — retrying. Recording stops as soon as this is saved.',
  noticeRetryingUnkept:
    'Not saved yet — retrying. We could not save this on this device: stay on this page until it is sent. Recording stays off.',
  noticeRetryingWithdrawalUnkept:
    'Not saved yet — retrying. We could not save this on this device: stay on this page until it is sent. Recording stops as soon as this is saved.',
  noticeGone: 'Your answer was not saved: this meeting is no longer available.',
  noticeElsewhereNotSaved:
    'An answer you gave in another meeting is not saved yet — retrying.',
  noticeElsewhereRefused:
    'An answer you gave in another meeting was not saved, and is not sent again. If that meeting is still there, please answer in it again.',
  noticeDismiss: 'OK',
  noticeNotSaved: 'Your answer was not saved. Please try again.',
  noticeUnavailable:
    'Your answer was not saved: recording consent is not available right now. Recording stays off.',
  noticeUnavailableCapturing:
    'Your answer was not saved: recording consent is not available right now.',
  noticeTooMany: 'Too many tries. Please wait a moment and try again.',
  askOpen: 'Someone else has already asked. Their request is still open.',
  askLimit:
    'You already have the most open requests for single calls. Wait until one of them ends.',
  askNotSent: 'Your request was not sent. Please try again.',
  askNotAllowed: "You can't ask to record this call right now.",
  seriesTitle: (t) =>
    t.oneToOne ? 'Record your calls together?' : "Record this group's calls?",
  callTitle: 'Record this call?',
  changeTitle: 'Change your answer?',
  seriesBody: (t) =>
    t.oneToOne
      ? `${t.askedBy} has asked to record your calls together.`
      : `${t.askedBy} has asked to record the calls of ${t.groupName}.`,
  callBody: (t) =>
    `${t.askedBy} has asked to record the call on ${t.callTime}.`,
  seriesPoints: (t) =>
    t.oneToOne
      ? [
          'A call is recorded only if you have both agreed. If either of you says no, that call is not recorded.',
          'Recordings include your video, your voice and anything shared on screen.',
          `Who can watch: only the two of you. ${t.moderators} can watch only when reviewing a report about that call.`,
          'Each recording is deleted after 30 days.',
          'You can change your answer at any time. A change applies straight away: if you withdraw during a call, recording stops at once and you stay in the call. Anything recorded before you withdrew is kept until it is deleted after 30 days.',
        ]
      : [
          'A call is recorded only if everyone in it has agreed. If anyone says no, that call is not recorded.',
          'Recordings include your video, your voice and anything shared on screen.',
          `Who can watch: the people who were in that call${t.missedMembersCanWatch ? ', and members of this group who missed it' : ''}.${t.missedMembersCanWatch ? ` A member who missed it can ask to watch; that needs the approval of everyone who was in the call, or of the group's ${by(t, 'mentor', 'creator')}.` : ''} ${t.moderators} can watch only when reviewing a report about that call.`,
          'Each recording is deleted after 30 days.',
          'Everyone in the group can see that a recording exists.',
          "You can change your answer at any time in the group's settings. A change applies straight away: if you withdraw during a call, recording stops at once and you stay in the call. Anything recorded before you withdrew is kept until it is deleted after 30 days.",
        ],
  callPoints: (t) => [
    t.oneToOne
      ? 'It is recorded only if you both agree.'
      : 'It is recorded only if everyone in it agrees.',
    'The recording includes your video, your voice and anything shared on screen.',
    t.oneToOne
      ? `Who can watch: only the two of you. ${t.moderators} can watch only when reviewing a report about this call.`
      : `Who can watch: the people who were in this call${t.missedMembersCanWatch ? ', and members of this group who missed it' : ''}.${t.missedMembersCanWatch ? ` A member who missed it can ask to watch; that needs the approval of everyone who was in the call, or of the group's ${by(t, 'mentor', 'creator')}.` : ''} ${t.moderators} can watch only when reviewing a report about this call.`,
    'It is deleted after 30 days.',
  ],
  yesSeries: 'Yes, record all calls',
  yesSeriesNote: (t) =>
    t.oneToOne
      ? 'I agree to the recording of our calls.'
      : "I agree to the recording of this group's calls that I join.",
  onlyThisCall: 'Only this call',
  onlyThisCallNote: (t) =>
    `I agree to the recording of the call on ${t.callTime}. Ask me again for others.`,
  no: 'No',
  noNote: 'Do not record calls I am in.',
  yesCall: 'Yes, record this call',
  decideLater: 'Decide later',
  decideLaterNote: 'Recording stays off until you answer.',
  decideLaterNoteCapturing: 'Not answering counts as no.',
  scrollForMore: 'Scroll for more',
  deferredChip: 'Recording request',
  deferredAnswer: 'Answer',
  seriesReassurance: (t) =>
    `${t.oneToOne ? 'Saying no does not affect your sessions or what you pay.' : 'Saying no does not affect your place in the group or what you pay.'} Recording is carried out by ${t.company}.`,
  callReassurance: (t) =>
    t.oneToOne
      ? 'Saying no does not affect your sessions or what you pay.'
      : 'Saying no does not affect your place in the group or what you pay.',
  privacyNotice: 'See the Privacy Notice',
  answersLabel: 'Your answer',
  yourAnswerSeries: 'You agreed to the recording of all calls.',
  yourAnswerCall: 'You agreed to the recording of this call.',
  yourAnswerSeriesExceptCall: 'You agreed to all calls except this one.',
  yourAnswerNoSeries: (t) =>
    t.oneToOne
      ? 'You said no to recording your calls.'
      : "You said no to recording this group's calls.",
  yourAnswerNoCall: 'You said no to recording this call.',
  yourAnswerWithdrawn: 'You took back your agreement to recording.',
  withdrawSeries: 'No, stop recording my calls',
  withdrawSeriesNote: (inCall) =>
    inCall ? 'Recording stops at once. You stay in the call.' : '',
  withdrawCall: 'No, stop recording this call',
  withdrawThisCall: 'Not this call',
  withdrawThisCallNote: (inCall) =>
    inCall
      ? 'Recording of this call stops at once. Other calls stay as they are.'
      : 'Other calls stay as they are.',
  recordThisCallToo: 'Yes, record this call too',
  keepAnswer: 'Keep my answer',
  waiting: 'Not recording. Waiting for everyone to agree.',
  waitingSaidNo: 'Not recording.',
  waitingSaidNoAlone: 'Not recording. You said no.',
  recording: 'This call is being recorded. Everyone here agreed.',
  recordingNeutral: 'This call is being recorded.',
  starting: 'Recording is starting…',
  stopping: 'Stopping…',
  unknown:
    "We can't confirm whether this call is being recorded. Assume it is.",
  recordingMayBeOn: 'Recording may be on',
  failed: 'Recording could not start. Nothing is being recorded.',
  withdrawnNote: (t) =>
    `Calls you join will not be recorded from now on. Recordings already made are deleted 30 days after the call. To ask for one to be deleted sooner, email ${t.privacyEmail}.`,
  changeAnswer: 'Change my answer',
  startRecording: 'Start recording',
  stopRecording: 'Stop recording',
  promptAnnouncement: (title) => `Recording request: ${title}`,
};

/** German translation of draft v1 (DRAFT, not reviewed). */
export const MEETING_CONSENT_LABELS_DE: Required<IMeetingConsentLabels> = {
  wordingId: MEETING_CONSENT_WORDING_V1_DRAFT,
  locale: 'de',
  draftNotice: 'Entwurf, noch nicht geprüft',
  wordingMismatch:
    'Die Anfrage zur Aufnahme kann in dieser App-Version nicht angezeigt werden. Es wird nicht aufgenommen.',
  wordingMismatchCapturing:
    'Die Anfrage zur Aufnahme kann in dieser App-Version nicht angezeigt werden.',
  requestUnavailable:
    'Die Anfrage zur Aufnahme kann gerade nicht angezeigt werden. Es wird nicht aufgenommen.',
  requestUnavailableCapturing:
    'Die Anfrage zur Aufnahme kann gerade nicht angezeigt werden.',
  askedByUnknown: (t) =>
    t.oneToOne ? 'Die andere Person' : 'Jemand aus dieser Gruppe',
  noticeChanged:
    'Deine Antwort wurde nicht gespeichert. Die Anfrage zur Aufnahme hat sich geändert. Bitte lies sie noch einmal.',
  noticeRetrying:
    'Noch nicht gespeichert – wird erneut versucht. Es wird nicht aufgenommen.',
  noticeRetryingWithdrawal:
    'Noch nicht gespeichert – wird erneut versucht. Die Aufnahme endet, sobald das gespeichert ist.',
  noticeRetryingUnkept:
    'Noch nicht gespeichert – wird erneut versucht. Auf diesem Gerät konnten wir das nicht sichern: Bleib auf dieser Seite, bis es gesendet ist. Es wird nicht aufgenommen.',
  noticeRetryingWithdrawalUnkept:
    'Noch nicht gespeichert – wird erneut versucht. Auf diesem Gerät konnten wir das nicht sichern: Bleib auf dieser Seite, bis es gesendet ist. Die Aufnahme endet, sobald das gespeichert ist.',
  noticeGone:
    'Deine Antwort wurde nicht gespeichert: Dieses Treffen ist nicht mehr verfügbar.',
  noticeElsewhereNotSaved:
    'Eine Antwort, die du in einem anderen Treffen gegeben hast, ist noch nicht gespeichert – wird erneut versucht.',
  noticeElsewhereRefused:
    'Eine Antwort, die du in einem anderen Treffen gegeben hast, wurde nicht gespeichert und wird nicht erneut gesendet. Wenn es dieses Treffen noch gibt, antworte bitte dort noch einmal.',
  noticeDismiss: 'OK',
  noticeNotSaved:
    'Deine Antwort wurde nicht gespeichert. Bitte versuche es noch einmal.',
  noticeUnavailable:
    'Deine Antwort wurde nicht gespeichert: Die Zustimmung zur Aufnahme ist gerade nicht verfügbar. Es wird nicht aufgenommen.',
  noticeUnavailableCapturing:
    'Deine Antwort wurde nicht gespeichert: Die Zustimmung zur Aufnahme ist gerade nicht verfügbar.',
  noticeTooMany:
    'Zu viele Versuche. Bitte warte einen Moment und versuche es dann noch einmal.',
  askOpen: 'Jemand anderes hat schon gefragt. Diese Anfrage ist noch offen.',
  askLimit:
    'Du hast schon so viele offene Anfragen für einzelne Treffen, wie möglich sind. Warte, bis eine davon endet.',
  askNotSent:
    'Deine Anfrage wurde nicht gesendet. Bitte versuche es noch einmal.',
  askNotAllowed:
    'Du kannst gerade nicht fragen, ob dieses Treffen aufgenommen wird.',
  seriesTitle: (t) =>
    t.oneToOne
      ? 'Eure Treffen aufnehmen?'
      : 'Die Treffen dieser Gruppe aufnehmen?',
  callTitle: 'Dieses Treffen aufnehmen?',
  changeTitle: 'Antwort ändern?',
  seriesBody: (t) =>
    t.oneToOne
      ? `${t.askedBy} möchte eure gemeinsamen Treffen aufnehmen.`
      : `${t.askedBy} möchte die Treffen von ${t.groupName} aufnehmen.`,
  callBody: (t) =>
    `${t.askedBy} möchte das Treffen am ${t.callTime} aufnehmen.`,
  seriesPoints: (t) =>
    t.oneToOne
      ? [
          'Ein Treffen wird nur aufgenommen, wenn ihr beide zugestimmt habt. Sagt eine oder einer von euch Nein, wird es nicht aufgenommen.',
          'Aufnahmen enthalten dein Video, deine Stimme und alles, was auf dem Bildschirm geteilt wird.',
          `Wer sie ansehen kann: nur ihr beide. Außerdem ${t.moderators}, aber nur, wenn sie eine Meldung zu diesem Treffen prüfen.`,
          'Jede Aufnahme wird nach 30 Tagen gelöscht.',
          'Du kannst deine Antwort jederzeit ändern. Das gilt sofort: Ziehst du sie während eines Treffens zurück, endet die Aufnahme sofort und du bleibst im Treffen. Was davor aufgenommen wurde, bleibt bis zur Löschung nach 30 Tagen erhalten.',
        ]
      : [
          'Ein Treffen wird nur aufgenommen, wenn alle Anwesenden zugestimmt haben. Sagt jemand Nein, wird es nicht aufgenommen.',
          'Aufnahmen enthalten dein Video, deine Stimme und alles, was auf dem Bildschirm geteilt wird.',
          `Wer sie ansehen kann: die Personen, die bei dem Treffen dabei waren${t.missedMembersCanWatch ? ', und Mitglieder dieser Gruppe, die es verpasst haben' : ''}.${t.missedMembersCanWatch ? ` Wer es verpasst hat, kann darum bitten; dafür braucht es die Zustimmung aller, die dabei waren, oder ${by(t, 'der Person, die die Gruppe betreut', 'der Person, die die Gruppe gegründet hat')}.` : ''} Außerdem ${t.moderators}, aber nur, wenn sie eine Meldung zu diesem Treffen prüfen.`,
          'Jede Aufnahme wird nach 30 Tagen gelöscht.',
          'Alle in der Gruppe sehen, dass es eine Aufnahme gibt.',
          'Du kannst deine Antwort jederzeit in den Gruppeneinstellungen ändern. Das gilt sofort: Ziehst du sie während eines Treffens zurück, endet die Aufnahme sofort und du bleibst im Treffen. Was davor aufgenommen wurde, bleibt bis zur Löschung nach 30 Tagen erhalten.',
        ],
  callPoints: (t) => [
    t.oneToOne
      ? 'Es wird nur aufgenommen, wenn ihr beide zustimmt.'
      : 'Es wird nur aufgenommen, wenn alle Anwesenden zustimmen.',
    'Die Aufnahme enthält dein Video, deine Stimme und alles, was auf dem Bildschirm geteilt wird.',
    t.oneToOne
      ? `Wer sie ansehen kann: nur ihr beide. Außerdem ${t.moderators}, aber nur, wenn sie eine Meldung zu diesem Treffen prüfen.`
      : `Wer sie ansehen kann: die Personen, die bei diesem Treffen dabei waren${t.missedMembersCanWatch ? ', und Mitglieder dieser Gruppe, die es verpasst haben' : ''}.${t.missedMembersCanWatch ? ` Wer es verpasst hat, kann darum bitten; dafür braucht es die Zustimmung aller, die dabei waren, oder ${by(t, 'der Person, die die Gruppe betreut', 'der Person, die die Gruppe gegründet hat')}.` : ''} Außerdem ${t.moderators}, aber nur, wenn sie eine Meldung zu diesem Treffen prüfen.`,
    'Sie wird nach 30 Tagen gelöscht.',
  ],
  yesSeries: 'Ja, alle Treffen aufnehmen',
  yesSeriesNote: (t) =>
    t.oneToOne
      ? 'Ich stimme der Aufnahme unserer Treffen zu.'
      : 'Ich stimme der Aufnahme der Treffen dieser Gruppe zu, an denen ich teilnehme.',
  onlyThisCall: 'Nur dieses Treffen',
  onlyThisCallNote: (t) =>
    `Ich stimme der Aufnahme des Treffens am ${t.callTime} zu. Bei anderen Treffen bitte erneut fragen.`,
  no: 'Nein',
  noNote: 'Treffen, an denen ich teilnehme, nicht aufnehmen.',
  yesCall: 'Ja, dieses Treffen aufnehmen',
  decideLater: 'Später entscheiden',
  decideLaterNote: 'Bis zu deiner Antwort wird nicht aufgenommen.',
  decideLaterNoteCapturing: 'Keine Antwort zählt als Nein.',
  scrollForMore: 'Nach unten scrollen',
  deferredChip: 'Anfrage zur Aufnahme',
  deferredAnswer: 'Antworten',
  seriesReassurance: (t) =>
    `${t.oneToOne ? 'Ein Nein ändert nichts an deinen Sitzungen oder daran, was du zahlst.' : 'Ein Nein ändert nichts an deinem Platz in der Gruppe oder daran, was du zahlst.'} Die Aufnahme erfolgt durch ${t.company}.`,
  callReassurance: (t) =>
    t.oneToOne
      ? 'Ein Nein ändert nichts an deinen Sitzungen oder daran, was du zahlst.'
      : 'Ein Nein ändert nichts an deinem Platz in der Gruppe oder daran, was du zahlst.',
  privacyNotice: 'Zur Datenschutzerklärung',
  answersLabel: 'Deine Antwort',
  yourAnswerSeries: 'Du hast der Aufnahme aller Treffen zugestimmt.',
  yourAnswerCall: 'Du hast der Aufnahme dieses Treffens zugestimmt.',
  yourAnswerSeriesExceptCall:
    'Du hast der Aufnahme aller Treffen außer diesem zugestimmt.',
  yourAnswerNoSeries: (t) =>
    t.oneToOne
      ? 'Du hast die Aufnahme eurer Treffen abgelehnt.'
      : 'Du hast die Aufnahme der Treffen dieser Gruppe abgelehnt.',
  yourAnswerNoCall: 'Du hast die Aufnahme dieses Treffens abgelehnt.',
  yourAnswerWithdrawn: 'Du hast deine Zustimmung zur Aufnahme zurückgezogen.',
  withdrawSeries: 'Nein, meine Treffen nicht mehr aufnehmen',
  withdrawSeriesNote: (inCall) =>
    inCall ? 'Die Aufnahme endet sofort. Du bleibst im Treffen.' : '',
  withdrawCall: 'Nein, dieses Treffen nicht mehr aufnehmen',
  withdrawThisCall: 'Nicht dieses Treffen',
  withdrawThisCallNote: (inCall) =>
    inCall
      ? 'Die Aufnahme dieses Treffens endet sofort. Andere Treffen bleiben, wie sie sind.'
      : 'Andere Treffen bleiben, wie sie sind.',
  recordThisCallToo: 'Ja, auch dieses Treffen aufnehmen',
  keepAnswer: 'Antwort behalten',
  waiting: 'Keine Aufnahme. Wir warten, bis alle zustimmen.',
  waitingSaidNo: 'Keine Aufnahme.',
  waitingSaidNoAlone: 'Keine Aufnahme. Du hast abgelehnt.',
  recording: 'Dieses Treffen wird aufgenommen. Alle hier haben zugestimmt.',
  recordingNeutral: 'Dieses Treffen wird aufgenommen.',
  starting: 'Die Aufnahme startet…',
  stopping: 'Wird beendet…',
  unknown:
    'Wir können nicht bestätigen, ob dieses Treffen aufgenommen wird. Geh davon aus, dass es so ist.',
  recordingMayBeOn: 'Aufnahme läuft möglicherweise',
  failed: 'Die Aufnahme konnte nicht starten. Es wird nichts aufgenommen.',
  withdrawnNote: (t) =>
    `Treffen, an denen du teilnimmst, werden ab jetzt nicht aufgenommen. Bereits gemachte Aufnahmen werden 30 Tage nach dem Treffen gelöscht. Für eine frühere Löschung schreib an ${t.privacyEmail}.`,
  changeAnswer: 'Antwort ändern',
  startRecording: 'Aufnahme starten',
  stopRecording: 'Aufnahme beenden',
  promptAnnouncement: (title) => `Anfrage zur Aufnahme: ${title}`,
};

/** Russian translation of draft v1 (DRAFT, not reviewed). */
export const MEETING_CONSENT_LABELS_RU: Required<IMeetingConsentLabels> = {
  wordingId: MEETING_CONSENT_WORDING_V1_DRAFT,
  locale: 'ru',
  draftNotice: 'Черновик текста, ещё не проверен',
  wordingMismatch:
    'В этой версии приложения нельзя показать запрос на запись. Запись не ведётся.',
  wordingMismatchCapturing:
    'В этой версии приложения нельзя показать запрос на запись.',
  requestUnavailable:
    'Запрос на запись сейчас нельзя показать. Запись не ведётся.',
  requestUnavailableCapturing: 'Запрос на запись сейчас нельзя показать.',
  askedByUnknown: (t) =>
    t.oneToOne ? 'Ваш собеседник' : 'Один из участников группы',
  noticeChanged:
    'Ваш ответ не сохранён. Запрос на запись изменился. Прочитайте его ещё раз.',
  noticeRetrying: 'Пока не сохранено — пробуем ещё раз. Запись не ведётся.',
  noticeRetryingWithdrawal:
    'Пока не сохранено — пробуем ещё раз. Запись остановится, как только это сохранится.',
  noticeRetryingUnkept:
    'Пока не сохранено — пробуем ещё раз. На этом устройстве сохранить не удалось: не уходите с этой страницы, пока это не отправится. Запись не ведётся.',
  noticeRetryingWithdrawalUnkept:
    'Пока не сохранено — пробуем ещё раз. На этом устройстве сохранить не удалось: не уходите с этой страницы, пока это не отправится. Запись остановится, как только это сохранится.',
  noticeGone: 'Ваш ответ не сохранён: эта встреча больше недоступна.',
  noticeElsewhereNotSaved:
    'Ответ, который вы дали на другой встрече, ещё не сохранён — пробуем ещё раз.',
  noticeElsewhereRefused:
    'Ответ, который вы дали на другой встрече, не сохранён и больше не отправляется. Если эта встреча ещё есть, ответьте в ней ещё раз.',
  noticeDismiss: 'ОК',
  noticeNotSaved: 'Ваш ответ не сохранён. Попробуйте ещё раз.',
  noticeUnavailable:
    'Ваш ответ не сохранён: согласие на запись сейчас недоступно. Запись не ведётся.',
  noticeUnavailableCapturing:
    'Ваш ответ не сохранён: согласие на запись сейчас недоступно.',
  noticeTooMany: 'Слишком много попыток. Подождите немного и попробуйте снова.',
  askOpen: 'Кто-то уже предложил запись. Этот запрос ещё открыт.',
  askLimit:
    'У вас уже максимум открытых запросов на отдельные встречи. Дождитесь, пока один из них закончится.',
  askNotSent: 'Ваш запрос не отправлен. Попробуйте ещё раз.',
  askNotAllowed: 'Сейчас вы не можете предложить запись этой встречи.',
  seriesTitle: (t) =>
    t.oneToOne ? 'Записывать ваши встречи?' : 'Записывать встречи этой группы?',
  callTitle: 'Записать эту встречу?',
  changeTitle: 'Изменить ответ?',
  seriesBody: (t) =>
    t.oneToOne
      ? `${t.askedBy} предлагает записывать ваши встречи.`
      : `${t.askedBy} предлагает записывать встречи группы «${t.groupName}».`,
  callBody: (t) => `${t.askedBy} предлагает записать встречу ${t.callTime}.`,
  seriesPoints: (t) =>
    t.oneToOne
      ? [
          'Встреча записывается, только если согласны вы оба. Если кто-то из вас против, встреча не записывается.',
          'В записи будут ваше видео, ваш голос и всё, что показывают на экране.',
          `Кто может смотреть: только вы двое. Смотреть запись могут также ${t.moderators}, но только при проверке жалобы на эту встречу.`,
          'Каждая запись удаляется через 30 дней.',
          'Ответ можно изменить в любой момент. Изменение действует сразу: если вы откажетесь во время встречи, запись сразу остановится, а вы останетесь во встрече. Записанное до отказа хранится до удаления через 30 дней.',
        ]
      : [
          'Встреча записывается, только если согласились все её участники. Если кто-то против, встреча не записывается.',
          'В записи будут ваше видео, ваш голос и всё, что показывают на экране.',
          `Кто может смотреть: участники этой встречи${t.missedMembersCanWatch ? ' и члены группы, которые её пропустили' : ''}.${t.missedMembersCanWatch ? ` Пропустивший встречу может попросить доступ; для этого нужно согласие всех участников встречи или ${by(t, 'ментора группы', 'создателя группы')}.` : ''} Смотреть запись могут также ${t.moderators}, но только при проверке жалобы на эту встречу.`,
          'Каждая запись удаляется через 30 дней.',
          'Все в группе видят, что запись есть.',
          'Ответ можно изменить в любой момент в настройках группы. Изменение действует сразу: если вы откажетесь во время встречи, запись сразу остановится, а вы останетесь во встрече. Записанное до отказа хранится до удаления через 30 дней.',
        ],
  callPoints: (t) => [
    t.oneToOne
      ? 'Встреча записывается, только если согласны вы оба.'
      : 'Встреча записывается, только если согласны все её участники.',
    'В записи будут ваше видео, ваш голос и всё, что показывают на экране.',
    t.oneToOne
      ? `Кто может смотреть: только вы двое. Смотреть запись могут также ${t.moderators}, но только при проверке жалобы на эту встречу.`
      : `Кто может смотреть: участники этой встречи${t.missedMembersCanWatch ? ' и члены группы, которые её пропустили' : ''}.${t.missedMembersCanWatch ? ` Пропустивший встречу может попросить доступ; для этого нужно согласие всех участников встречи или ${by(t, 'ментора группы', 'создателя группы')}.` : ''} Смотреть запись могут также ${t.moderators}, но только при проверке жалобы на эту встречу.`,
    'Запись удаляется через 30 дней.',
  ],
  yesSeries: 'Да, записывать все встречи',
  yesSeriesNote: (t) =>
    t.oneToOne
      ? 'Согласие на запись наших встреч.'
      : 'Согласие на запись встреч этой группы, в которых я участвую.',
  onlyThisCall: 'Только эту встречу',
  onlyThisCallNote: (t) =>
    `Согласие на запись встречи ${t.callTime}. О других встречах спросите отдельно.`,
  no: 'Нет',
  noNote: 'Не записывать встречи, в которых я участвую.',
  yesCall: 'Да, записать эту встречу',
  decideLater: 'Решить позже',
  decideLaterNote: 'Пока вы не ответите, запись не ведётся.',
  decideLaterNoteCapturing: 'Если не ответить, это считается отказом.',
  scrollForMore: 'Прокрутите вниз',
  deferredChip: 'Запрос на запись',
  deferredAnswer: 'Ответить',
  seriesReassurance: (t) =>
    `${t.oneToOne ? 'Отказ не влияет на ваши сессии и на оплату.' : 'Отказ не влияет на ваше место в группе и на оплату.'} Запись ведёт ${t.company}.`,
  callReassurance: (t) =>
    t.oneToOne
      ? 'Отказ не влияет на ваши сессии и на оплату.'
      : 'Отказ не влияет на ваше место в группе и на оплату.',
  privacyNotice: 'Политика конфиденциальности',
  answersLabel: 'Ваш ответ',
  yourAnswerSeries: 'Вы согласились на запись всех встреч.',
  yourAnswerCall: 'Вы согласились на запись этой встречи.',
  yourAnswerSeriesExceptCall:
    'Вы согласились на запись всех встреч, кроме этой.',
  yourAnswerNoSeries: (t) =>
    t.oneToOne
      ? 'Вы отказались от записи ваших встреч.'
      : 'Вы отказались от записи встреч этой группы.',
  yourAnswerNoCall: 'Вы отказались от записи этой встречи.',
  yourAnswerWithdrawn: 'Вы отозвали согласие на запись.',
  withdrawSeries: 'Нет, больше не записывать мои встречи',
  withdrawSeriesNote: (inCall) =>
    inCall ? 'Запись сразу остановится. Вы останетесь во встрече.' : '',
  withdrawCall: 'Нет, больше не записывать эту встречу',
  withdrawThisCall: 'Не эту встречу',
  withdrawThisCallNote: (inCall) =>
    inCall
      ? 'Запись этой встречи сразу остановится. Другие встречи — как раньше.'
      : 'Другие встречи — как раньше.',
  recordThisCallToo: 'Да, записать и эту встречу',
  keepAnswer: 'Оставить ответ',
  waiting: 'Запись не идёт. Ждём согласия всех.',
  waitingSaidNo: 'Запись не идёт.',
  waitingSaidNoAlone: 'Запись не идёт. Вы отказались.',
  recording: 'Эта встреча записывается. Все участники согласились.',
  recordingNeutral: 'Эта встреча записывается.',
  starting: 'Запись начинается…',
  stopping: 'Останавливаем…',
  unknown:
    'Мы не можем подтвердить, записывается ли эта встреча. Считайте, что записывается.',
  recordingMayBeOn: 'Возможно, идёт запись',
  failed: 'Запись не удалось начать. Ничего не записывается.',
  withdrawnNote: (t) =>
    `Встречи с вашим участием больше не будут записываться. Уже сделанные записи удаляются через 30 дней после встречи. Чтобы удалить запись раньше, напишите на ${t.privacyEmail}.`,
  changeAnswer: 'Изменить ответ',
  startRecording: 'Начать запись',
  stopRecording: 'Остановить запись',
  promptAnnouncement: (title) => `Запрос на запись: ${title}`,
};

/** The shipped sets; `consentLabelsFor` picks the one a disclosure names. */
export const MEETING_CONSENT_LABEL_SETS: readonly IMeetingConsentLabels[] = [
  MEETING_CONSENT_LABELS_EN,
  MEETING_CONSENT_LABELS_DE,
  MEETING_CONSENT_LABELS_RU,
];

/** The set that renders this disclosure's wording, if the app has it. */
export function consentLabelsFor(
  disclosure: IMeetingConsentDisclosureRef,
  sets: readonly IMeetingConsentLabels[] = MEETING_CONSENT_LABEL_SETS,
): IMeetingConsentLabels | undefined {
  return sets.find((l) => consentWordingMatches(disclosure, l));
}

/** The set renders exactly the wording the disclosure names. */
export function consentWordingMatches(
  d: IMeetingConsentDisclosureRef,
  l: IMeetingConsentLabels,
): boolean {
  return (
    !!d.wordingId &&
    d.wordingId === l.wordingId &&
    !!d.locale &&
    d.locale.toLowerCase() === l.locale.toLowerCase()
  );
}

/**
 * The first fact the disclosure lacks (or contradicts), or undefined when
 * every fact is there. No fact has a default: a missing one means the host
 * or the server is wrong, and the prompt is not shown.
 */
export function consentFactsProblem(
  d: IMeetingConsentDisclosure,
): string | undefined {
  const f = d.facts as Partial<IMeetingConsentFacts> | undefined;
  if (!f) return 'facts';
  for (const k of [
    'company',
    'moderators',
    'privacyEmail',
    'groupName',
  ] as const) {
    if (typeof f[k] !== 'string' || !f[k]?.trim()) return k;
  }
  if (f.approver !== 'mentor' && f.approver !== 'creator') return 'approver';
  if (typeof f.missedMembersCanWatch !== 'boolean')
    return 'missedMembersCanWatch';
  if (typeof f.oneToOne !== 'boolean') return 'oneToOne';
  if (f.oneToOne !== (d.kind === 'one_to_one')) return 'oneToOne';
  if (d.kind !== 'group' && d.kind !== 'one_to_one') return 'kind';
  if (typeof d.version !== 'number' || !d.hash) return 'version';
  return undefined;
}

/**
 * Why a request cannot be shown with these labels, if it cannot: a
 * disclosure that is not what the server hashed, or none in this locale
 * (`unverified`), a missing fact, or a wording this app does not have.
 */
export function consentProblem(
  request: IMeetingConsentRequest,
  l: IMeetingConsentLabels,
): 'wording' | 'facts' | 'unverified' | undefined {
  if (request.unverified) return 'unverified';
  if (consentFactsProblem(request.disclosure)) return 'facts';
  if (!consentWordingMatches(request.disclosure, l)) return 'wording';
  return undefined;
}

/** The label words a set may leave out: English stands in. */
type MeetingConsentOptionalWord =
  | 'wordingMismatchCapturing'
  | 'requestUnavailableCapturing'
  | 'noticeUnavailableCapturing'
  | 'decideLaterNoteCapturing'
  | 'askNotAllowed'
  | 'noticeRetryingUnkept'
  | 'noticeRetryingWithdrawalUnkept'
  | 'noticeGone'
  | 'noticeElsewhereNotSaved'
  | 'noticeElsewhereRefused'
  | 'noticeDismiss'
  | 'recordingNeutral'
  | 'waitingSaidNo'
  | 'waitingSaidNoAlone'
  | 'unknown'
  | 'recordingMayBeOn';

/** A word a set may leave out (a set of its own made before it): the safe English one stands in. */
function word(l: IMeetingConsentLabels, k: MeetingConsentOptionalWord): string {
  return l[k] || MEETING_CONSENT_LABELS_EN[k];
}

/** The words of the control that closes a result line (English when the set lacks them). */
export function consentDismissLabel(l: IMeetingConsentLabels): string {
  return word(l, 'noticeDismiss');
}

/** Recording is known to be off (`off`, `waiting`, `failed`): only then may words say it is or stays off. */
function knownOff(
  recording: MeetingConsentRecordingState | undefined,
): boolean {
  return !capturing(consentRecordingState(recording));
}

/**
 * Under "Decide later": "Recording stays off until you answer." only while
 * recording is known to be off; otherwise words that say nothing about
 * recording being off (`decideLaterNoteCapturing`).
 */
export function consentDecideLaterNote(
  l: IMeetingConsentLabels,
  recording: MeetingConsentRecordingState | undefined,
): string {
  return knownOff(recording)
    ? l.decideLaterNote
    : word(l, 'decideLaterNoteCapturing');
}

/**
 * The "can't be shown" line for a `consentProblem`. It says "Recording
 * stays off." only while recording is known to be off (`off`, `waiting`,
 * `failed`); while capture is or may be on, nothing about recording: the
 * pill carries the truth. A value it does not know fails closed (no "stays
 * off").
 */
export function consentProblemText(
  problem: 'wording' | 'facts' | 'unverified',
  l: IMeetingConsentLabels,
  recording: MeetingConsentRecordingState,
): string {
  const off = knownOff(recording);
  return problem === 'wording'
    ? off
      ? l.wordingMismatch
      : word(l, 'wordingMismatchCapturing')
    : off
      ? l.requestUnavailable
      : word(l, 'requestUnavailableCapturing');
}

/**
 * How times read: the viewer's zone and locale (e.g. `en-GB`, not `en`,
 * for a viewer in Ireland). `hourCycle` only when the viewer chose a clock
 * (`h23` "19:00", `h12` "7:00 PM"); left out, the locale's own is used.
 */
export interface IMeetingConsentTimeFormat {
  timeZone?: string;
  locale?: string;
  hourCycle?: 'h12' | 'h23';
}

/**
 * "Tue 17 Nov, 19:00" (en-GB), "Tue, Nov 17, 7:00 PM" (en-US), "Di., 17.
 * Nov., 19:00": one format, so the locale orders the day and picks the
 * clock; `hourCycle` only when the viewer chose one.
 */
export function formatConsentCallTime(
  start: string,
  f: IMeetingConsentTimeFormat = {},
): string {
  const d = new Date(start);
  if (Number.isNaN(d.getTime())) return start;
  return new Intl.DateTimeFormat(f.locale, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: f.hourCycle === 'h23' ? '2-digit' : 'numeric',
    minute: '2-digit',
    hourCycle: f.hourCycle,
    timeZone: f.timeZone,
  }).format(d);
}

/**
 * The facts the sentences need: the disclosure's facts and the request's.
 * With `l`, an unknown asker ('') reads as `l.askedByUnknown`.
 */
export function consentText(
  request: IMeetingConsentRequest,
  time: IMeetingConsentTimeFormat = {},
  l?: Pick<IMeetingConsentLabels, 'askedByUnknown'>,
): IMeetingConsentText {
  const facts = request.disclosure.facts;
  return {
    ...facts,
    askedBy:
      request.askedBy.trim() || (l ? l.askedByUnknown(facts) : request.askedBy),
    callTime: formatConsentCallTime(request.occurrenceStart, time),
  };
}

/** One choice of the prompt and what pressing it means. */
export interface IMeetingConsentChoice {
  readonly id: 'series' | 'call' | 'no' | 'withdraw-series' | 'withdraw-call';
  readonly label: string;
  readonly note?: string;
}

/** What the prompt shows: its title, body, points and the choices offered. */
export interface IMeetingConsentPrompt {
  readonly mode: 'ask' | 'change';
  readonly title: string;
  readonly body: string;
  readonly points: readonly string[];
  readonly choices: readonly IMeetingConsentChoice[];
  readonly reassurance: string;
  /** Offer "Keep my answer" (change mode) or "Decide later" (ask mode). */
  readonly keep: boolean;
}

/** The viewer's own answer as one sentence ('' when they have none). */
function mineSentence(
  mine: MeetingConsentMine | undefined,
  series: boolean,
  l: IMeetingConsentLabels,
  t: IMeetingConsentText,
): string {
  switch (mine) {
    case 'series':
      return l.yourAnswerSeries;
    case 'call':
      return l.yourAnswerCall;
    case 'series-except-call':
      return l.yourAnswerSeriesExceptCall;
    case 'no':
      return series ? l.yourAnswerNoSeries(t) : l.yourAnswerNoCall;
    case 'no-series':
      return l.yourAnswerNoSeries(t);
    case 'no-call':
      return l.yourAnswerNoCall;
    case 'withdrawn':
      return l.yourAnswerWithdrawn;
    default:
      return '';
  }
}

/**
 * The prompt to show, or undefined: shown while the viewer's answer is
 * needed, or when they asked to change it. A series request offers all
 * calls / only this call / no; a single-call request yes / no; a change
 * offers exactly what differs from the current answer, and "Keep my
 * answer". Nothing is ever pre-selected. Call only with a request
 * `consentProblem` accepts.
 */
export function consentPrompt(
  state: IMeetingConsentState,
  changing: boolean,
  l: IMeetingConsentLabels,
  t: IMeetingConsentText,
  inCall = false,
): IMeetingConsentPrompt | undefined {
  const r = state.request;
  if (!r) return undefined;
  const mine = state.mine ?? 'needed';
  const series = r.scope === 'series';
  const yes: IMeetingConsentChoice[] = series
    ? [
        { id: 'series', label: l.yesSeries, note: l.yesSeriesNote(t) },
        { id: 'call', label: l.onlyThisCall, note: l.onlyThisCallNote(t) },
      ]
    : [{ id: 'call', label: l.yesCall }];
  const no: IMeetingConsentChoice = series
    ? { id: 'no', label: l.no, note: l.noNote }
    : { id: 'no', label: l.no };
  const full = {
    body: series ? l.seriesBody(t) : l.callBody(t),
    points: series ? l.seriesPoints(t) : l.callPoints(t),
    reassurance: series ? l.seriesReassurance(t) : l.callReassurance(t),
  };
  if (mine === 'needed') {
    return {
      mode: 'ask',
      title: series ? l.seriesTitle(t) : l.callTitle,
      ...full,
      choices: [...yes, no],
      keep: true,
    };
  }
  if (!changing) return undefined;
  const change = (
    offered: IMeetingConsentChoice[],
    withText: boolean,
  ): IMeetingConsentPrompt | undefined => {
    // No open request: a yes cannot be given, only taken back.
    const choices = r.withdrawOnly
      ? offered.filter((c) => c.id.startsWith('withdraw-'))
      : offered;
    return choices.length ? changePrompt(choices, withText) : undefined;
  };
  const changePrompt = (
    choices: IMeetingConsentChoice[],
    withText: boolean,
  ): IMeetingConsentPrompt => ({
    mode: 'change',
    title: l.changeTitle,
    body: mineSentence(mine, series, l, t),
    points: withText ? full.points : [],
    reassurance: withText ? full.reassurance : '',
    choices,
    keep: true,
  });
  const note = (s: string) => (s ? { note: s } : {});
  switch (mine) {
    case 'series':
      return change(
        [
          {
            id: 'withdraw-call',
            label: l.withdrawThisCall,
            ...note(l.withdrawThisCallNote(inCall)),
          },
          {
            id: 'withdraw-series',
            label: l.withdrawSeries,
            ...note(l.withdrawSeriesNote(inCall)),
          },
        ],
        false,
      );
    case 'series-except-call':
      return change(
        [
          { id: 'call', label: l.recordThisCallToo },
          {
            id: 'withdraw-series',
            label: l.withdrawSeries,
            ...note(l.withdrawSeriesNote(inCall)),
          },
        ],
        false,
      );
    case 'call':
      return change(
        [
          {
            id: 'withdraw-call',
            label: l.withdrawCall,
            ...note(l.withdrawSeriesNote(inCall)),
          },
        ],
        false,
      );
    default:
      // A no (or a withdrawn series): the yes answers again, with the full text.
      return change(yes, true);
  }
}

/** An answer to a request: what the server stores, with the wording's identity as it came. */
export interface IMeetingConsentAnswer {
  readonly requestId?: string;
  readonly answer: 'yes' | 'no';
  /** `series` (all calls), `call` (that one call) or `none` ("No" to a series request). */
  readonly scope: {
    readonly kind: 'series' | 'call' | 'none';
    readonly occurrenceId?: string;
  };
  readonly occurrenceStart: string;
  readonly disclosure: IMeetingConsentDisclosureRef;
}

/** Taking back a "yes": recording stops at once; the person stays in the call. */
export interface IMeetingConsentWithdrawal {
  readonly requestId?: string;
  readonly scope: {
    readonly kind: 'series' | 'call';
    readonly occurrenceId?: string;
  };
  readonly disclosure: IMeetingConsentDisclosureRef;
}

/** The disclosure's identity, without the facts (the server has them). */
export function consentDisclosureRef(
  d: IMeetingConsentDisclosureRef,
): IMeetingConsentDisclosureRef {
  return {
    wordingId: d.wordingId,
    locale: d.locale,
    version: d.version,
    hash: d.hash,
    kind: d.kind,
  };
}

/** What pressing a choice sends. */
export function consentChoiceResult(
  request: IMeetingConsentRequest,
  id: IMeetingConsentChoice['id'],
):
  | { answered: IMeetingConsentAnswer }
  | { withdrawn: IMeetingConsentWithdrawal } {
  const occ = request.occurrenceId;
  const common = {
    ...(request.requestId ? { requestId: request.requestId } : {}),
    disclosure: consentDisclosureRef(request.disclosure),
  };
  switch (id) {
    case 'withdraw-series':
      return { withdrawn: { ...common, scope: { kind: 'series' } } };
    case 'withdraw-call':
      return {
        withdrawn: { ...common, scope: { kind: 'call', occurrenceId: occ } },
      };
    default: {
      const scope =
        id === 'series'
          ? { kind: 'series' as const }
          : id === 'call'
            ? { kind: 'call' as const, occurrenceId: occ }
            : request.scope === 'series'
              ? { kind: 'none' as const }
              : { kind: 'call' as const, occurrenceId: occ };
      return {
        answered: {
          ...common,
          answer: id === 'no' ? 'no' : 'yes',
          scope,
          occurrenceStart: request.occurrenceStart,
        },
      };
    }
  }
}

/** The viewer's own answer keeps this call unrecorded, whatever others say. */
function mineKeepsCallOff(mine: MeetingConsentMine | undefined): boolean {
  switch (mine) {
    case 'no':
    case 'no-series':
    case 'no-call':
    case 'series-except-call':
    case 'withdrawn':
      return true;
    default:
      return false;
  }
}

/**
 * The recording line is "Not recording." (`waitingSaidNo`, the answer's own
 * line below says why) or, when the answer has no line, "Not recording. You
 * said no." (`waitingSaidNoAlone`): asked and known off (`waiting`), and the
 * viewer's own answer keeps this call unrecorded. Shown in a calm style:
 * nothing is pending on them.
 */
export function consentSaidNo(state: IMeetingConsentState): boolean {
  return (
    consentRecordingState(state.recording) === 'waiting' &&
    mineKeepsCallOff(state.mine)
  );
}

/** The recording line under the call: one sentence, or '' when there is nothing to say. */
export function consentStatusText(
  state: IMeetingConsentState,
  l: IMeetingConsentLabels,
): string {
  switch (consentRecordingState(state.recording)) {
    case 'waiting':
      // Known off. After this viewer's no, never "waiting for everyone";
      // "You said no." only when their answer has no line of its own.
      if (!consentSaidNo(state)) return l.waiting;
      return consentMineText(state, l)
        ? word(l, 'waitingSaidNo')
        : word(l, 'waitingSaidNoAlone');
    case 'starting':
      return l.starting;
    case 'recording':
      // "Everyone here agreed" only to someone whose yes covers this call.
      return state.mine === 'series' || state.mine === 'call'
        ? l.recording
        : word(l, 'recordingNeutral');
    case 'stopping':
      return l.stopping;
    case 'unknown':
      return word(l, 'unknown');
    case 'failed':
      return l.failed;
    default:
      return '';
  }
}

/**
 * The viewer's own answer, as a sentence ('' when they have none or it
 * cannot be shown). A yes in force always reads, even beside a request
 * that cannot be shown: taking it back never depends on the wording.
 */
export function consentMineText(
  state: IMeetingConsentState,
  l: IMeetingConsentLabels,
): string {
  const r = state.request;
  if (!r || (consentProblem(r, l) && !consentYesInForce(state.mine))) return '';
  return mineSentence(state.mine, r.scope === 'series', l, consentText(r));
}

/** The start/stop control the viewer may use now, if the host says they may. */
export function consentControl(
  state: IMeetingConsentState,
): 'start' | 'stop' | 'stopping' | 'starting' | undefined {
  if (!state.canControlRecording) return undefined;
  switch (consentRecordingState(state.recording)) {
    case 'recording':
      return 'stop';
    case 'starting':
      return 'starting';
    // Not known: act as if it records. Stop (harmless if it does not),
    // never Start.
    case 'unknown':
      return 'stop';
    case 'stopping':
      return 'stopping';
    case 'waiting':
      return undefined;
    default:
      // off, or a failed start: start (again).
      return 'start';
  }
}

/**
 * The room's `recording` input from the consent state: the ONE source of
 * the recording pill and of what the room says aloud. The pill shows only
 * while capture is (or may be) on: starting, recording, stopping, and
 * unknown (red, "Recording may be on" in the set's language). Waiting and a
 * failed start have no pill, only their sentence, said once.
 */
export function meetingConsentRecording(
  state: IMeetingConsentState | undefined,
  l: IMeetingConsentLabels,
): IMeetingRecording | undefined {
  if (!state) return undefined;
  const recording = consentRecordingState(state.recording);
  const r = state.request;
  const needed = !!r && (state.mine ?? 'needed') === 'needed';
  const problem = needed && r ? consentProblem(r, l) : undefined;
  const asked =
    needed && r && !problem
      ? l.promptAnnouncement(
          r.scope === 'series' ? l.seriesTitle(consentText(r)) : l.callTitle,
        )
      : '';
  // Joining while capture is (or may be) on: that first, then the request.
  // The "can't be shown" line is its own status (the consent component):
  // never said here too, and with capture off it says all there is.
  const said = asked
    ? capturing(recording)
      ? `${consentStatusText(state, l)} ${asked}`
      : asked
    : problem && !capturing(recording)
      ? ''
      : consentStatusText(state, l);
  switch (recording) {
    case 'starting':
    case 'recording':
      return { state: recording, spoken: said };
    case 'stopping':
      return { state: recording, spoken: said };
    case 'unknown':
      return {
        state: recording,
        spoken: said,
        label: word(l, 'recordingMayBeOn'),
      };
    default:
      return said || problem ? { state: 'off', spoken: said } : undefined;
  }
}

/**
 * What the person is told about their last press, beside the prompt
 * (`MeetingConsentClient.notice`, the consent component's `notice`).
 */
export type MeetingConsentNotice =
  /** Refused because the request changed: NOT saved; the fresh request is shown. */
  | 'changed'
  /** A "no" not stored yet: retried until it is. */
  | 'retrying'
  /** A withdrawal not stored yet: retried until it is; recording stops only once it is saved. */
  | 'retrying_withdrawal'
  /** `retrying`, but this browser could not keep it: stay on the page until it is sent. */
  | 'retrying_unkept'
  /** `retrying_withdrawal`, but this browser could not keep it. */
  | 'retrying_withdrawal_unkept'
  /** Not saved, and retrying cannot help: the meeting is not there (a `not_found` refusal). */
  | 'gone'
  /** A "no" or withdrawal kept from another call is not saved there yet: being sent again. */
  | 'elsewhere_not_saved'
  /** A "no" or withdrawal kept from another call was refused there for good: not sent again. */
  | 'elsewhere_refused'
  | 'not_saved'
  | 'unavailable'
  | 'too_many'
  | 'ask_open'
  | 'ask_limit'
  | 'ask_not_sent'
  /** Asking refused as not allowed (`not_allowed`): trying again does not help. */
  | 'ask_not_allowed';

/**
 * The sentence of a notice. `retrying_withdrawal` always says recording
 * stops once saved. Give `recording` (the state's) for `retrying` and
 * `unavailable`: they say recording is or stays off only while it is known
 * to be off (`off`, `waiting`, `failed`). While capture is or may be on, or
 * no state is given, they never do.
 */
export function consentNoticeText(
  notice: MeetingConsentNotice,
  l: IMeetingConsentLabels,
  recording?: MeetingConsentRecordingState,
): string {
  switch (notice) {
    case 'changed':
      return l.noticeChanged;
    case 'retrying_withdrawal':
      return l.noticeRetryingWithdrawal;
    case 'retrying':
      // A "no": capture on (or maybe on, or not given) means it stops once
      // this is saved; "stays off" only when it is known off.
      return knownOff(recording)
        ? l.noticeRetrying
        : l.noticeRetryingWithdrawal;
    case 'retrying_withdrawal_unkept':
      return word(l, 'noticeRetryingWithdrawalUnkept');
    case 'retrying_unkept':
      return knownOff(recording)
        ? word(l, 'noticeRetryingUnkept')
        : word(l, 'noticeRetryingWithdrawalUnkept');
    case 'gone':
      return word(l, 'noticeGone');
    case 'elsewhere_not_saved':
      return word(l, 'noticeElsewhereNotSaved');
    case 'elsewhere_refused':
      return word(l, 'noticeElsewhereRefused');
    case 'unavailable':
      return knownOff(recording)
        ? l.noticeUnavailable
        : word(l, 'noticeUnavailableCapturing');
    case 'too_many':
      return l.noticeTooMany;
    case 'ask_open':
      return l.askOpen;
    case 'ask_limit':
      return l.askLimit;
    case 'ask_not_sent':
      return l.askNotSent;
    case 'ask_not_allowed':
      return word(l, 'askNotAllowed');
    default:
      return l.noticeNotSaved;
  }
}
