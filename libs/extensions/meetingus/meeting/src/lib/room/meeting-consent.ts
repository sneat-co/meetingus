import { IMeetingRecording, formatMeetingTime } from './meeting-room-view';

/**
 * Recording consent as the room shows it: the request someone made (for
 * the whole series of the group's calls or for one call), the viewer's own
 * answer, and where recording stands, with counts only: never who has not
 * answered or who said no. A typed mirror of the server's consent domain
 * (`consent4meetingus`); the disclosure (version, hash, kind) comes from the
 * server and goes back unchanged with the answer. Pure: no Angular.
 */

/** Call kind; selects the wording (one-to-one has no sharing with missed members). */
export type MeetingConsentKind = 'group' | 'one_to_one';

/** What the person was told: the server's disclosure, passed back as given. */
export interface IMeetingConsentDisclosure {
  readonly version: number;
  readonly hash: string;
  readonly kind: MeetingConsentKind;
}

/** A request to record. */
export interface IMeetingConsentRequest {
  /** The server's id of the ask, if it has one; passed back. */
  readonly requestId?: string;
  /** `series`: all the group's calls; `call`: this one call. */
  readonly scope: 'series' | 'call';
  /** Display name of who asked (from the host's names, never an id). */
  readonly askedBy: string;
  /** The call the prompt is about (opaque id). */
  readonly occurrenceId: string;
  /** Its scheduled start, as the server sent it. */
  readonly occurrenceStart: string;
  readonly disclosure: IMeetingConsentDisclosure;
  /** The group lets members who missed a call watch its recording. */
  readonly missedMembersCanWatch?: boolean;
  /** Who can approve a missed member's request: the mentor or the creator. */
  readonly approver?: 'mentor' | 'creator';
}

/** The viewer's own effective answer. */
export type MeetingConsentMine =
  /** No answer yet: the prompt is shown until they press one. */
  | 'needed'
  | 'series'
  | 'call'
  | 'no'
  /** Just withdrew (a "no" given after a "yes"). */
  | 'withdrawn';

/** Where recording stands for everyone in the call. */
export type MeetingConsentRecordingState =
  | 'off'
  /** Asked; not everyone has agreed yet. */
  | 'waiting'
  /** Not recorded (someone has not agreed). */
  | 'not-recorded'
  | 'starting'
  | 'recording'
  | 'stopping'
  /** Stop not confirmed: shown as stopping until it is. */
  | 'unknown'
  /** Someone who has not agreed is in the call, so recording stopped. */
  | 'stopped-not-agreed';

export interface IMeetingConsentState {
  readonly request?: IMeetingConsentRequest;
  readonly mine?: MeetingConsentMine;
  readonly recording: MeetingConsentRecordingState;
  /** How many have not agreed yet (a count only, never who). */
  readonly notAgreed?: number;
  /** The viewer may start and stop recording (the server decides who). */
  readonly canControlRecording?: boolean;
}

/** The product's facts the wording needs (host-supplied). */
export interface IMeetingConsentContext {
  readonly groupName?: string;
  /** Who reviews reports, e.g. "CommittedMe moderators". */
  readonly moderators: string;
  /** Who carries out the recording, e.g. "Petamatic Limited". */
  readonly operator?: string;
  /** Sessions are paid: "or what you pay". Default true. */
  readonly paid?: boolean;
  /** Where to ask for an early deletion. */
  readonly privacyEmail?: string;
}

/** Everything a sentence of the prompt may need. */
export interface IMeetingConsentText extends IMeetingConsentContext {
  readonly askedBy: string;
  /** "Tue 19 Nov, 19:00", formatted in the viewer's locale and zone. */
  readonly callTime: string;
  readonly missedMembersCanWatch: boolean;
  readonly approver: 'mentor' | 'creator';
  readonly oneToOne: boolean;
}

/**
 * Every word of the consent prompt and the recording line, a COMPLETE set
 * per language. The shipped sets follow consent wording draft v1
 * (2026-11-12), which is NOT approved legal text: `draftNotice` says so on
 * screen until a reviewed set replaces it.
 */
export interface IMeetingConsentLabels {
  lang: string;
  /** Shown on the prompt while the wording is a draft; '' hides it. */
  draftNotice: string;
  seriesTitle: string;
  callTitle: string;
  changeTitle: string;
  seriesBody: (t: IMeetingConsentText) => string;
  callBody: (t: IMeetingConsentText) => string;
  seriesPoints: (t: IMeetingConsentText) => string[];
  callPoints: (t: IMeetingConsentText) => string[];
  yesSeries: string;
  yesSeriesNote: string;
  onlyThisCall: string;
  onlyThisCallNote: (t: IMeetingConsentText) => string;
  no: string;
  noNote: string;
  yesCall: string;
  /** Under the choices (series request). */
  seriesReassurance: (t: IMeetingConsentText) => string;
  /** Under the choices (single call). */
  callReassurance: (t: IMeetingConsentText) => string;
  privacyNotice: string;
  answersLabel: string;
  yourAnswerSeries: string;
  yourAnswerCall: string;
  yourAnswerNo: string;
  withdrawSeries: string;
  withdrawSeriesNote: string;
  /** A yes for this one call only, taken back. */
  withdrawCall: string;
  withdrawThisCall: string;
  withdrawThisCallNote: string;
  keepAnswer: string;
  /** "Waiting for everyone to agree", with the count when known. */
  waiting: (notAgreed?: number) => string;
  notRecorded: string;
  recording: string;
  stoppedNotAgreed: string;
  starting: string;
  stopping: string;
  withdrawnNote: (t: IMeetingConsentText) => string;
  changeAnswer: string;
  startRecording: string;
  stopRecording: string;
  /** Said when a request appears and focus stays where the person is. */
  promptAnnouncement: (title: string) => string;
}

const by = (t: IMeetingConsentText, mentor: string, creator: string) =>
  t.approver === 'mentor' ? mentor : creator;

/** English, matching consent wording draft v1 (DRAFT: not approved legal text). */
export const MEETING_CONSENT_LABELS_EN: IMeetingConsentLabels = {
  lang: 'en',
  draftNotice: 'Draft wording, not yet reviewed',
  seriesTitle: "Record this group's calls?",
  callTitle: 'Record this call?',
  changeTitle: 'Change your answer?',
  seriesBody: (t) =>
    `${t.askedBy} has asked to record the calls of ${t.groupName || 'this group'}.`,
  callBody: (t) =>
    `${t.askedBy} has asked to record the call on ${t.callTime}.`,
  seriesPoints: (t) => [
    'A call is recorded only if everyone in it has agreed. If anyone says no, that call is not recorded.',
    'Recordings include your video, your voice and anything shared on screen.',
    `Who can watch: the people who were in that call${t.missedMembersCanWatch ? ', and members of this group who missed it' : ''}. A member who missed it can ask to watch; that needs the approval of everyone who was in the call, or of the group's ${by(t, 'mentor', 'creator')}. ${t.moderators} can watch only when reviewing a report about that call.`,
    'Each recording is deleted after 30 days.',
    'Everyone in the group can see that a recording exists.',
    "You can change your answer at any time in the group's settings. A change applies straight away: if you withdraw during a call, recording stops at once and you stay in the call. Anything recorded before you withdrew is kept until it is deleted after 30 days.",
  ],
  callPoints: (t) => [
    'It is recorded only if everyone in it agrees.',
    'The recording includes your video, your voice and anything shared on screen.',
    t.oneToOne
      ? `Who can watch: only the two people in this call. ${t.moderators} can watch only when reviewing a report about this call.`
      : `Who can watch: the people who were in this call${t.missedMembersCanWatch ? ', and members of this group who missed it' : ''}. A member who missed it can ask to watch; that needs the approval of everyone who was in the call, or of the group's ${by(t, 'mentor', 'creator')}. ${t.moderators} can watch only when reviewing a report about this call.`,
    'It is deleted after 30 days.',
  ],
  yesSeries: 'Yes, record all calls',
  yesSeriesNote: "I agree to the recording of this group's calls that I join.",
  onlyThisCall: 'Only this call',
  onlyThisCallNote: (t) =>
    `I agree to the recording of the call on ${t.callTime}. Ask me again for others.`,
  no: 'No',
  noNote: 'Do not record calls I am in.',
  yesCall: 'Yes, record this call',
  seriesReassurance: (t) =>
    `Saying no does not affect your place in the group${t.paid === false ? '' : ' or what you pay'}.${t.operator ? ` Recording is carried out by ${t.operator}.` : ''}`,
  callReassurance: (t) =>
    t.oneToOne
      ? `Saying no does not affect your sessions${t.paid === false ? '' : ' or what you pay'}.`
      : `Saying no does not affect your place in the group${t.paid === false ? '' : ' or what you pay'}.`,
  privacyNotice: 'See the Privacy Notice',
  answersLabel: 'Your answer',
  yourAnswerSeries: 'You agreed to the recording of all calls.',
  yourAnswerCall: 'You agreed to the recording of this call.',
  yourAnswerNo: 'You said no to recording.',
  withdrawSeries: 'No, stop recording my calls',
  withdrawSeriesNote: 'Recording stops at once. You stay in the call.',
  withdrawCall: 'No, stop recording this call',
  withdrawThisCall: 'Not this call',
  withdrawThisCallNote:
    'Recording of this call stops at once. Other calls stay as they are.',
  keepAnswer: 'Keep my answer',
  waiting: (n) =>
    n === undefined || n <= 0
      ? 'Waiting for everyone to agree'
      : `Waiting for everyone to agree · ${n} ${n === 1 ? 'has' : 'have'} not agreed yet`,
  notRecorded: 'This call is not being recorded.',
  recording: 'This call is being recorded. Everyone here agreed.',
  stoppedNotAgreed: 'Recording stopped: not everyone in the call has agreed.',
  starting: 'Recording is starting…',
  stopping: 'Stopping…',
  withdrawnNote: (t) =>
    `Calls you join will not be recorded from now on. Recordings already made are deleted 30 days after the call.${t.privacyEmail ? ` To ask for one to be deleted sooner, email ${t.privacyEmail}.` : ''}`,
  changeAnswer: 'Change my answer',
  startRecording: 'Start recording',
  stopRecording: 'Stop recording',
  promptAnnouncement: (title) => `Recording request: ${title}`,
};

/** German translation of draft v1 (DRAFT, not reviewed). */
export const MEETING_CONSENT_LABELS_DE: IMeetingConsentLabels = {
  lang: 'de',
  draftNotice: 'Entwurf, noch nicht geprüft',
  seriesTitle: 'Die Treffen dieser Gruppe aufnehmen?',
  callTitle: 'Dieses Treffen aufnehmen?',
  changeTitle: 'Antwort ändern?',
  seriesBody: (t) =>
    `${t.askedBy} möchte die Treffen von ${t.groupName || 'dieser Gruppe'} aufnehmen.`,
  callBody: (t) =>
    `${t.askedBy} möchte das Treffen am ${t.callTime} aufnehmen.`,
  seriesPoints: (t) => [
    'Ein Treffen wird nur aufgenommen, wenn alle Anwesenden zugestimmt haben. Sagt jemand Nein, wird es nicht aufgenommen.',
    'Aufnahmen enthalten dein Video, deine Stimme und alles, was auf dem Bildschirm geteilt wird.',
    `Wer sie ansehen kann: die Personen, die bei dem Treffen dabei waren${t.missedMembersCanWatch ? ', und Mitglieder dieser Gruppe, die es verpasst haben' : ''}. Wer es verpasst hat, kann darum bitten; dafür müssen alle Anwesenden zustimmen oder ${by(t, 'die Mentorin oder der Mentor', 'die Person, die die Gruppe gegründet hat')}. ${t.moderators} können sie nur ansehen, wenn sie eine Meldung zu diesem Treffen prüfen.`,
    'Jede Aufnahme wird nach 30 Tagen gelöscht.',
    'Alle in der Gruppe sehen, dass es eine Aufnahme gibt.',
    'Du kannst deine Antwort jederzeit in den Gruppeneinstellungen ändern. Das gilt sofort: Ziehst du sie während eines Treffens zurück, endet die Aufnahme sofort und du bleibst im Treffen. Was davor aufgenommen wurde, bleibt bis zur Löschung nach 30 Tagen erhalten.',
  ],
  callPoints: (t) => [
    'Es wird nur aufgenommen, wenn alle Anwesenden zustimmen.',
    'Die Aufnahme enthält dein Video, deine Stimme und alles, was auf dem Bildschirm geteilt wird.',
    t.oneToOne
      ? `Wer sie ansehen kann: nur ihr beide. ${t.moderators} können sie nur ansehen, wenn sie eine Meldung zu diesem Treffen prüfen.`
      : `Wer sie ansehen kann: die Personen, die bei diesem Treffen dabei waren${t.missedMembersCanWatch ? ', und Mitglieder dieser Gruppe, die es verpasst haben' : ''}. Wer es verpasst hat, kann darum bitten; dafür müssen alle Anwesenden zustimmen oder ${by(t, 'die Mentorin oder der Mentor', 'die Person, die die Gruppe gegründet hat')}. ${t.moderators} können sie nur ansehen, wenn sie eine Meldung zu diesem Treffen prüfen.`,
    'Sie wird nach 30 Tagen gelöscht.',
  ],
  yesSeries: 'Ja, alle Treffen aufnehmen',
  yesSeriesNote:
    'Ich stimme der Aufnahme der Treffen dieser Gruppe zu, an denen ich teilnehme.',
  onlyThisCall: 'Nur dieses Treffen',
  onlyThisCallNote: (t) =>
    `Ich stimme der Aufnahme des Treffens am ${t.callTime} zu. Frag mich bei anderen erneut.`,
  no: 'Nein',
  noNote: 'Treffen, an denen ich teilnehme, nicht aufnehmen.',
  yesCall: 'Ja, dieses Treffen aufnehmen',
  seriesReassurance: (t) =>
    `Ein Nein ändert nichts an deinem Platz in der Gruppe${t.paid === false ? '' : ' oder daran, was du zahlst'}.${t.operator ? ` Die Aufnahme erfolgt durch ${t.operator}.` : ''}`,
  callReassurance: (t) =>
    t.oneToOne
      ? `Ein Nein ändert nichts an deinen Sitzungen${t.paid === false ? '' : ' oder daran, was du zahlst'}.`
      : `Ein Nein ändert nichts an deinem Platz in der Gruppe${t.paid === false ? '' : ' oder daran, was du zahlst'}.`,
  privacyNotice: 'Zur Datenschutzerklärung',
  answersLabel: 'Deine Antwort',
  yourAnswerSeries: 'Du hast der Aufnahme aller Treffen zugestimmt.',
  yourAnswerCall: 'Du hast der Aufnahme dieses Treffens zugestimmt.',
  yourAnswerNo: 'Du hast die Aufnahme abgelehnt.',
  withdrawSeries: 'Nein, meine Treffen nicht mehr aufnehmen',
  withdrawSeriesNote: 'Die Aufnahme endet sofort. Du bleibst im Treffen.',
  withdrawCall: 'Nein, dieses Treffen nicht aufnehmen',
  withdrawThisCall: 'Nicht dieses Treffen',
  withdrawThisCallNote:
    'Die Aufnahme dieses Treffens endet sofort. Andere Treffen bleiben, wie sie sind.',
  keepAnswer: 'Antwort behalten',
  waiting: (n) =>
    n === undefined || n <= 0
      ? 'Warte, bis alle zustimmen'
      : `Warte, bis alle zustimmen · ${n} ${n === 1 ? 'hat' : 'haben'} noch nicht zugestimmt`,
  notRecorded: 'Dieses Treffen wird nicht aufgenommen.',
  recording: 'Dieses Treffen wird aufgenommen. Alle hier haben zugestimmt.',
  stoppedNotAgreed: 'Aufnahme beendet: Nicht alle im Treffen haben zugestimmt.',
  starting: 'Die Aufnahme startet…',
  stopping: 'Wird beendet…',
  withdrawnNote: (t) =>
    `Treffen, an denen du teilnimmst, werden ab jetzt nicht aufgenommen. Bereits gemachte Aufnahmen werden 30 Tage nach dem Treffen gelöscht.${t.privacyEmail ? ` Für eine frühere Löschung schreib an ${t.privacyEmail}.` : ''}`,
  changeAnswer: 'Antwort ändern',
  startRecording: 'Aufnahme starten',
  stopRecording: 'Aufnahme beenden',
  promptAnnouncement: (title) => `Anfrage zur Aufnahme: ${title}`,
};

/** Russian translation of draft v1 (DRAFT, not reviewed). */
export const MEETING_CONSENT_LABELS_RU: IMeetingConsentLabels = {
  lang: 'ru',
  draftNotice: 'Черновик текста, ещё не проверен',
  seriesTitle: 'Записывать встречи этой группы?',
  callTitle: 'Записать эту встречу?',
  changeTitle: 'Изменить ответ?',
  seriesBody: (t) =>
    `${t.askedBy} предлагает записывать встречи группы «${t.groupName || 'эта группа'}».`,
  callBody: (t) => `${t.askedBy} предлагает записать встречу ${t.callTime}.`,
  seriesPoints: (t) => [
    'Встреча записывается, только если согласились все её участники. Если кто-то против, встреча не записывается.',
    'В записи будут ваше видео, ваш голос и всё, что показывают на экране.',
    `Кто может смотреть: участники этой встречи${t.missedMembersCanWatch ? ' и члены группы, которые её пропустили' : ''}. Пропустивший встречу может попросить доступ; для этого нужно согласие всех участников встречи или ${by(t, 'ментора группы', 'создателя группы')}. ${t.moderators} могут смотреть запись только при проверке жалобы на эту встречу.`,
    'Каждая запись удаляется через 30 дней.',
    'Все в группе видят, что запись есть.',
    'Ответ можно изменить в любой момент в настройках группы. Изменение действует сразу: если вы откажетесь во время встречи, запись сразу остановится, а вы останетесь во встрече. Записанное до отказа хранится до удаления через 30 дней.',
  ],
  callPoints: (t) => [
    'Встреча записывается, только если согласны все её участники.',
    'В записи будут ваше видео, ваш голос и всё, что показывают на экране.',
    t.oneToOne
      ? `Кто может смотреть: только вы двое. ${t.moderators} могут смотреть запись только при проверке жалобы на эту встречу.`
      : `Кто может смотреть: участники этой встречи${t.missedMembersCanWatch ? ' и члены группы, которые её пропустили' : ''}. Пропустивший встречу может попросить доступ; для этого нужно согласие всех участников встречи или ${by(t, 'ментора группы', 'создателя группы')}. ${t.moderators} могут смотреть запись только при проверке жалобы на эту встречу.`,
    'Запись удаляется через 30 дней.',
  ],
  yesSeries: 'Да, записывать все встречи',
  yesSeriesNote: 'Согласие на запись встреч этой группы, в которых я участвую.',
  onlyThisCall: 'Только эту встречу',
  onlyThisCallNote: (t) =>
    `Согласие на запись встречи ${t.callTime}. Про другие спросите снова.`,
  no: 'Нет',
  noNote: 'Не записывать встречи, в которых я участвую.',
  yesCall: 'Да, записать эту встречу',
  seriesReassurance: (t) =>
    `Отказ не влияет на ваше место в группе${t.paid === false ? '' : ' и на оплату'}.${t.operator ? ` Запись ведёт ${t.operator}.` : ''}`,
  callReassurance: (t) =>
    t.oneToOne
      ? `Отказ не влияет на ваши сессии${t.paid === false ? '' : ' и на оплату'}.`
      : `Отказ не влияет на ваше место в группе${t.paid === false ? '' : ' и на оплату'}.`,
  privacyNotice: 'Политика конфиденциальности',
  answersLabel: 'Ваш ответ',
  yourAnswerSeries: 'Вы согласились на запись всех встреч.',
  yourAnswerCall: 'Вы согласились на запись этой встречи.',
  yourAnswerNo: 'Вы отказались от записи.',
  withdrawSeries: 'Нет, больше не записывать мои встречи',
  withdrawSeriesNote: 'Запись сразу остановится. Вы останетесь во встрече.',
  withdrawCall: 'Нет, не записывать эту встречу',
  withdrawThisCall: 'Не эту встречу',
  withdrawThisCallNote:
    'Запись этой встречи сразу остановится. Другие встречи — как раньше.',
  keepAnswer: 'Оставить ответ',
  waiting: (n) =>
    n === undefined || n <= 0
      ? 'Ждём согласия всех'
      : `Ждём согласия всех · ещё не согласились: ${n}`,
  notRecorded: 'Эта встреча не записывается.',
  recording: 'Эта встреча записывается. Все участники согласились.',
  stoppedNotAgreed: 'Запись остановлена: согласились не все участники.',
  starting: 'Запись начинается…',
  stopping: 'Останавливаем…',
  withdrawnNote: (t) =>
    `Встречи с вашим участием больше не будут записываться. Уже сделанные записи удаляются через 30 дней после встречи.${t.privacyEmail ? ` Чтобы удалить запись раньше, напишите на ${t.privacyEmail}.` : ''}`,
  changeAnswer: 'Изменить ответ',
  startRecording: 'Начать запись',
  stopRecording: 'Остановить запись',
  promptAnnouncement: (title) => `Запрос на запись: ${title}`,
};

export interface IMeetingConsentTimeFormat {
  timeZone?: string;
  locale?: string;
  hourCycle?: 'h12' | 'h23';
}

/** "Tue 19 Nov, 19:00" in the viewer's locale and zone. */
export function formatConsentCallTime(
  start: string,
  f: IMeetingConsentTimeFormat = {},
): string {
  const d = new Date(start);
  if (Number.isNaN(d.getTime())) return start;
  const day = new Intl.DateTimeFormat(f.locale, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: f.timeZone,
  }).format(d);
  return `${day}, ${formatMeetingTime(d, f)}`;
}

/** The facts the sentences need, from the request and the host's context. */
export function consentText(
  request: IMeetingConsentRequest,
  context: IMeetingConsentContext,
  time: IMeetingConsentTimeFormat = {},
): IMeetingConsentText {
  return {
    ...context,
    askedBy: request.askedBy,
    callTime: formatConsentCallTime(request.occurrenceStart, time),
    missedMembersCanWatch:
      request.disclosure.kind === 'group' && !!request.missedMembersCanWatch,
    approver: request.approver ?? 'creator',
    oneToOne: request.disclosure.kind === 'one_to_one',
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
  /** Offer "Keep my answer" (change mode only). */
  readonly keep: boolean;
}

/**
 * The prompt to show, or undefined: shown while the viewer's answer is
 * needed, or when they asked to change it. A series request offers all
 * calls / only this call / no; a single-call request yes / no; a change
 * offers the withdrawals that apply (or the yes answers to someone who said
 * no) and "Keep my answer". Nothing is ever pre-selected.
 */
export function consentPrompt(
  state: IMeetingConsentState,
  changing: boolean,
  l: IMeetingConsentLabels,
  t: IMeetingConsentText,
): IMeetingConsentPrompt | undefined {
  const r = state.request;
  if (!r) return undefined;
  const mine = state.mine ?? 'needed';
  const series = r.scope === 'series';
  const ask = (mode: 'ask' | 'change'): IMeetingConsentPrompt => ({
    mode,
    title:
      mode === 'change' ? l.changeTitle : series ? l.seriesTitle : l.callTitle,
    body: series ? l.seriesBody(t) : l.callBody(t),
    points: series ? l.seriesPoints(t) : l.callPoints(t),
    choices: series
      ? [
          { id: 'series', label: l.yesSeries, note: l.yesSeriesNote },
          { id: 'call', label: l.onlyThisCall, note: l.onlyThisCallNote(t) },
          { id: 'no', label: l.no, note: l.noNote },
        ]
      : [
          { id: 'call', label: l.yesCall },
          { id: 'no', label: l.no },
        ],
    reassurance: series ? l.seriesReassurance(t) : l.callReassurance(t),
    keep: mode === 'change',
  });
  if (mine === 'needed') return ask('ask');
  if (!changing) return undefined;
  if (mine === 'no' || mine === 'withdrawn') {
    const p = ask('change');
    return {
      ...p,
      body: l.yourAnswerNo,
      choices: p.choices.filter((c) => c.id !== 'no'),
    };
  }
  return {
    mode: 'change',
    title: l.changeTitle,
    body: mine === 'series' ? l.yourAnswerSeries : l.yourAnswerCall,
    points: [],
    choices:
      mine === 'series'
        ? [
            {
              id: 'withdraw-call',
              label: l.withdrawThisCall,
              note: l.withdrawThisCallNote,
            },
            {
              id: 'withdraw-series',
              label: l.withdrawSeries,
              note: l.withdrawSeriesNote,
            },
          ]
        : [
            {
              id: 'withdraw-call',
              label: l.withdrawCall,
              note: l.withdrawSeriesNote,
            },
          ],
    reassurance: '',
    keep: true,
  };
}

/** An answer to a request: what the server stores, with the disclosure as it came. */
export interface IMeetingConsentAnswer {
  readonly requestId?: string;
  readonly answer: 'yes' | 'no';
  /** `series` (all calls), `call` (that one call) or `none` ("No" to a series request). */
  readonly scope: {
    readonly kind: 'series' | 'call' | 'none';
    readonly occurrenceId?: string;
  };
  readonly occurrenceStart: string;
  readonly disclosure: IMeetingConsentDisclosure;
}

/** Taking back a "yes": recording stops at once; the person stays in the call. */
export interface IMeetingConsentWithdrawal {
  readonly requestId?: string;
  readonly scope: {
    readonly kind: 'series' | 'call';
    readonly occurrenceId?: string;
  };
  readonly disclosure: IMeetingConsentDisclosure;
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
    disclosure: request.disclosure,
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

/** The recording line under the call: one sentence, or '' when there is nothing to say. */
export function consentStatusText(
  state: IMeetingConsentState,
  l: IMeetingConsentLabels,
): string {
  switch (state.recording) {
    case 'waiting':
      return l.waiting(state.notAgreed);
    case 'not-recorded':
      return l.notRecorded;
    case 'starting':
      return l.starting;
    case 'recording':
      return l.recording;
    case 'stopping':
    case 'unknown':
      return l.stopping;
    case 'stopped-not-agreed':
      return l.stoppedNotAgreed;
    default:
      return '';
  }
}

/** The viewer's own answer, as a sentence ('' when they have none). */
export function consentMineText(
  state: IMeetingConsentState,
  l: IMeetingConsentLabels,
): string {
  if (!state.request) return '';
  switch (state.mine) {
    case 'series':
      return l.yourAnswerSeries;
    case 'call':
      return l.yourAnswerCall;
    case 'no':
    case 'withdrawn':
      return l.yourAnswerNo;
    default:
      return '';
  }
}

/** The start/stop control the viewer may use now, if the host says they may. */
export function consentControl(
  state: IMeetingConsentState,
): 'start' | 'stop' | 'stopping' | 'starting' | undefined {
  if (!state.canControlRecording) return undefined;
  switch (state.recording) {
    case 'recording':
      return 'stop';
    case 'starting':
      return 'starting';
    case 'stopping':
    case 'unknown':
      return 'stopping';
    case 'waiting':
      return undefined;
    default:
      return 'start';
  }
}

/**
 * The room's `recording` input from the consent state: the ONE source of
 * the recording pill and of what the room says aloud. The pill shows only
 * while capture is (or may be) on: starting, recording, stopping (an
 * unconfirmed stop shows as stopping). Waiting, not recorded and stopped
 * have no pill, only their sentence, said once.
 */
export function meetingConsentRecording(
  state: IMeetingConsentState | undefined,
  l: IMeetingConsentLabels,
): IMeetingRecording | undefined {
  if (!state) return undefined;
  const needed = !!state.request && (state.mine ?? 'needed') === 'needed';
  const said = needed
    ? l.promptAnnouncement(
        state.request?.scope === 'series' ? l.seriesTitle : l.callTitle,
      )
    : consentStatusText(state, l);
  switch (state.recording) {
    case 'starting':
    case 'recording':
      return { state: state.recording, spoken: said };
    case 'stopping':
    case 'unknown':
      return { state: 'stopping', spoken: said };
    default:
      return said ? { state: 'off', spoken: said } : undefined;
  }
}
