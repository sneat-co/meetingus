import {
  IMeetingAgendaStep,
  MeetingAgendaRowState,
  formatAgendaClock,
} from './meeting-agenda-timeline';

/**
 * Every word the agenda says, a COMPLETE set per language (no silent English
 * fallback). Names and counts go through functions so each language orders
 * and plurals them itself. Action words shown in the agenda's row of buttons
 * (`*Short`) stay within `MEETING_CONTROL_LABEL_BUDGET` characters; the full
 * phrase is the button's accessible name.
 */
export interface IMeetingAgendaLabels {
  lang: string;
  /** Heading of the panel. */
  agenda: string;
  opening: string;
  closing: string;
  you: string;
  /** For an id with no name (never shown as the raw id). */
  someone: string;
  /** "Maria's turn" */
  turnOf: (name: string) => string;
  yourTurn: string;
  youAreNext: string;
  /** "Next: Maria" */
  nextUp: (name: string) => string;
  /** "1:45 left" (the clock is pre-formatted). */
  timeLeft: (clock: string) => string;
  /** "Waiting for Maria…" */
  waitingFor: (names: readonly string[]) => string;
  /** Nobody to wait for by name (the server has not said who). */
  waitingForSpeaker: string;
  paused: string;
  /** "Starts at 19:00" */
  startsAt: (time: string) => string;
  /** "Starts in 3 min" (whole minutes, at least 1). */
  startsIn: (minutes: number) => string;
  /** After "Starts at 19:00 · ": "in 3 min". */
  startsInShort: (minutes: number) => string;
  /**
   * The name of an agenda item (a topic) without a title. Optional for an
   * older host set, which then shows its `agenda` heading.
   */
  topic?: string;
  /** Plan done or ended early, before the scheduled end. */
  openDiscussion: string;
  /** Under `openDiscussion` when a vote ended the agenda. */
  endedEarly: string;
  /** The informal extension after the scheduled end. */
  extraTime: string;
  ended: string;
  /** Row states of the list. */
  rowDone: string;
  rowSkipped: string;
  rowSkippedByMaster: string;
  rowDropped: string;
  /** Dropped by a second skip of the meeting master. */
  rowDroppedByMaster: string;
  rowNotReached: string;
  rowLate: string;
  rowWaiting: string;
  /** "Meeting master: Daniel" */
  master: (name: string) => string;
  /** Duration of a planned row ("4 min 15 s"), for screen readers. */
  duration: (minutes: number, seconds: number) => string;
  showAgenda: string;
  /** Time warnings, said to the current speaker only. */
  oneMinuteLeft: string;
  tenSecondsLeft: string;
  /** Said when the agenda pauses / resumes. */
  pausedAnnouncement: string;
  resumedAnnouncement: string;
  extendShort: string;
  extend: string;
  doneShort: string;
  done: string;
  /**
   * `done` on a topic (its presenter, or the master): the row's word and the
   * full phrase. Optional for an older host set, which then shows `doneShort`
   * / `done`.
   */
  topicDoneShort?: string;
  topicDone?: string;
  skipShort: string;
  /** "Skip Maria" */
  skip: (name: string) => string;
  /** Skip, when the turn is the viewer's own (a master skipping themself). */
  skipOwn: string;
  pauseShort: string;
  pause: string;
  resumeShort: string;
  resume: string;
  proposeEnd: string;
  /** Take the free meeting-master seat. */
  becomeMaster: string;
  /** Give the meeting-master seat up. */
  releaseMaster: string;
  /** "Maria proposes to end the agenda early" */
  voteTitle: (name: string) => string;
  voteMine: string;
  /** The two equal answers of the vote (their own row: up to 16 characters). */
  approve: string;
  /** Sends a decline: one closes the vote at once. Not the resume word. */
  decline: string;
  /** "2 of 4 agreed" */
  voteCount: (agreed: number, total: number) => string;
  /** "Closes in 0:42" (pre-formatted clock; not announced). */
  voteCloses: (clock: string) => string;
  youApproved: string;
  /** A vote that lapsed or was declined (never who declined). */
  voteLapsed: string;
  voteApproved: string;
  /** The plan source is down (`plan_unavailable`): shown instead of every action. */
  unavailable: string;
}

const listEn = (items: readonly string[]) =>
  new Intl.ListFormat('en-GB', { style: 'long', type: 'conjunction' }).format(
    items,
  );

export const MEETING_AGENDA_LABELS_EN: IMeetingAgendaLabels = {
  lang: 'en',
  agenda: 'Agenda',
  opening: 'Opening',
  closing: 'Closing',
  you: 'You',
  someone: 'Someone',
  turnOf: (n) => `${n}'s turn`,
  yourTurn: 'Your turn',
  youAreNext: "You're next",
  nextUp: (n) => `Next: ${n}`,
  timeLeft: (c) => `${c} left`,
  waitingFor: (names) => `Waiting for ${listEn(names)}…`,
  waitingForSpeaker: 'Waiting for the next speaker…',
  paused: 'Paused',
  startsAt: (t) => `Starts at ${t}`,
  startsIn: (m) => `Starts in ${m} min`,
  startsInShort: (m) => `in ${m} min`,
  topic: 'Agenda item',
  openDiscussion: 'Open discussion',
  endedEarly: 'Everyone agreed to end the agenda early.',
  extraTime: 'Extra time',
  ended: 'The session has ended',
  rowDone: 'Done',
  rowSkipped: 'Not here, moved to the end',
  rowSkippedByMaster: 'Skipped, moved to the end',
  rowDropped: 'No time left',
  rowDroppedByMaster: 'Skipped',
  rowNotReached: 'Not reached',
  rowLate: 'Joined late',
  rowWaiting: 'Waiting…',
  master: (n) => `Meeting master: ${n}`,
  duration: (m, s) => (m && s ? `${m} min ${s} s` : m ? `${m} min` : `${s} s`),
  showAgenda: 'Agenda',
  oneMinuteLeft: 'One minute left in your turn',
  tenSecondsLeft: '10 seconds left',
  pausedAnnouncement: 'The agenda is paused',
  resumedAnnouncement: 'The agenda goes on',
  extendShort: '+60 s',
  extend: 'Add 60 seconds',
  doneShort: "I'm done",
  done: "I'm done, end my turn",
  topicDoneShort: 'Done',
  topicDone: 'Done, go to the next item',
  skipShort: 'Skip',
  skip: (n) => `Skip ${n}`,
  skipOwn: 'Skip my turn',
  pauseShort: 'Pause',
  pause: 'Pause the agenda',
  resumeShort: 'Resume',
  resume: 'Resume the agenda',
  proposeEnd: 'Propose to end early',
  becomeMaster: 'Become meeting master',
  releaseMaster: 'Release meeting master',
  voteTitle: (n) => `${n} proposes to end the agenda early`,
  voteMine: 'You proposed to end the agenda early',
  approve: 'End agenda now',
  decline: 'Keep going',
  voteCount: (a, t) => `${a} of ${t} agreed`,
  voteCloses: (c) => `Closes in ${c}`,
  youApproved: 'You agreed',
  voteLapsed: 'Not everyone agreed. The agenda goes on.',
  voteApproved: 'Everyone agreed. The agenda ends early.',
  unavailable: 'The agenda is not available right now.',
};

const listDe = (items: readonly string[]) =>
  new Intl.ListFormat('de', { style: 'long', type: 'conjunction' }).format(
    items,
  );

export const MEETING_AGENDA_LABELS_DE: IMeetingAgendaLabels = {
  lang: 'de',
  agenda: 'Ablauf',
  opening: 'Eröffnung',
  closing: 'Abschluss',
  you: 'Du',
  someone: 'Jemand',
  turnOf: (n) => `${n} ist dran`,
  yourTurn: 'Du bist dran',
  youAreNext: 'Du bist als Nächstes dran',
  nextUp: (n) => `Als Nächstes: ${n}`,
  timeLeft: (c) => `noch ${c}`,
  waitingFor: (names) => `Warten auf ${listDe(names)}…`,
  waitingForSpeaker: 'Warten auf die nächste Person…',
  paused: 'Pausiert',
  startsAt: (t) => `Beginnt um ${t}`,
  startsIn: (m) => `Beginnt in ${m} Min.`,
  startsInShort: (m) => `in ${m} Min.`,
  topic: 'Tagesordnungspunkt',
  openDiscussion: 'Freies Gespräch',
  endedEarly: 'Alle haben zugestimmt, den Ablauf früher zu beenden.',
  extraTime: 'Verlängerung',
  ended: 'Die Sitzung ist beendet',
  rowDone: 'Fertig',
  rowSkipped: 'Nicht da, ans Ende verschoben',
  rowSkippedByMaster: 'Übersprungen, ans Ende verschoben',
  rowDropped: 'Keine Zeit mehr',
  rowDroppedByMaster: 'Übersprungen',
  rowNotReached: 'Nicht erreicht',
  rowLate: 'Später dazugekommen',
  rowWaiting: 'Warten…',
  master: (n) => `Sitzungsleitung: ${n}`,
  duration: (m, s) =>
    m && s ? `${m} Min. ${s} Sek.` : m ? `${m} Min.` : `${s} Sek.`,
  showAgenda: 'Ablauf',
  oneMinuteLeft: 'Noch eine Minute für dich',
  tenSecondsLeft: 'Noch 10 Sekunden',
  pausedAnnouncement: 'Der Ablauf ist pausiert',
  resumedAnnouncement: 'Der Ablauf geht weiter',
  extendShort: '+60 s',
  extend: '60 Sekunden mehr',
  doneShort: 'Fertig',
  done: 'Fertig, meinen Beitrag beenden',
  topicDoneShort: 'Erledigt',
  topicDone: 'Erledigt, zum nächsten Punkt',
  skipShort: 'Auslassen',
  skip: (n) => `${n} auslassen`,
  skipOwn: 'Meinen Beitrag auslassen',
  pauseShort: 'Pause',
  pause: 'Ablauf pausieren',
  resumeShort: 'Weiter',
  resume: 'Ablauf fortsetzen',
  proposeEnd: 'Früher beenden vorschlagen',
  becomeMaster: 'Sitzungsleitung übernehmen',
  releaseMaster: 'Sitzungsleitung abgeben',
  voteTitle: (n) => `${n} schlägt vor, den Ablauf früher zu beenden`,
  voteMine: 'Du hast vorgeschlagen, den Ablauf früher zu beenden',
  approve: 'Jetzt beenden',
  decline: 'Weitermachen',
  voteCount: (a, t) => `${a} von ${t} stimmen zu`,
  voteCloses: (c) => `Endet in ${c}`,
  youApproved: 'Du stimmst zu',
  voteLapsed: 'Nicht alle haben zugestimmt. Der Ablauf geht weiter.',
  voteApproved: 'Alle haben zugestimmt. Der Ablauf endet früher.',
  unavailable: 'Der Ablauf ist gerade nicht verfügbar.',
};

const listRu = (items: readonly string[]) =>
  new Intl.ListFormat('ru', { style: 'long', type: 'conjunction' }).format(
    items,
  );

export const MEETING_AGENDA_LABELS_RU: IMeetingAgendaLabels = {
  lang: 'ru',
  agenda: 'Программа',
  opening: 'Начало',
  closing: 'Завершение',
  you: 'Вы',
  someone: 'Участник',
  turnOf: (n) => `Говорит ${n}`,
  yourTurn: 'Ваша очередь',
  youAreNext: 'Дальше — вы',
  nextUp: (n) => `Дальше: ${n}`,
  timeLeft: (c) => `осталось ${c}`,
  waitingFor: (names) => `Ждём: ${listRu(names)}…`,
  waitingForSpeaker: 'Ждём следующего выступающего…',
  paused: 'Пауза',
  startsAt: (t) => `Начало в ${t}`,
  startsIn: (m) => `Начало через ${m} мин`,
  startsInShort: (m) => `через ${m} мин`,
  topic: 'Пункт программы',
  openDiscussion: 'Свободное обсуждение',
  endedEarly: 'Все согласились закончить программу раньше.',
  extraTime: 'Дополнительное время',
  ended: 'Встреча закончилась',
  rowDone: 'Готово',
  rowSkipped: 'Нет на месте, очередь в конце',
  rowSkippedByMaster: 'Пропуск, очередь в конце',
  rowDropped: 'Не хватило времени',
  rowDroppedByMaster: 'Пропуск',
  rowNotReached: 'Не дошла очередь',
  rowLate: 'Позднее подключение',
  rowWaiting: 'Ждём…',
  master: (n) => `Ведёт встречу: ${n}`,
  duration: (m, s) => (m && s ? `${m} мин ${s} с` : m ? `${m} мин` : `${s} с`),
  showAgenda: 'Программа',
  oneMinuteLeft: 'Осталась одна минута',
  tenSecondsLeft: 'Осталось 10 секунд',
  pausedAnnouncement: 'Программа на паузе',
  resumedAnnouncement: 'Программа продолжается',
  extendShort: '+60 с',
  extend: 'Добавить 60 секунд',
  doneShort: 'Готово',
  done: 'Готово, закончить мою очередь',
  topicDoneShort: 'Обсудили',
  topicDone: 'Обсудили, к следующему пункту',
  skipShort: 'Пропуск',
  skip: (n) => `Пропустить: ${n}`,
  skipOwn: 'Пропустить мою очередь',
  pauseShort: 'Пауза',
  pause: 'Поставить программу на паузу',
  resumeShort: 'Дальше',
  resume: 'Продолжить программу',
  proposeEnd: 'Предложить закончить раньше',
  becomeMaster: 'Вести встречу',
  releaseMaster: 'Перестать вести встречу',
  voteTitle: (n) => `${n} предлагает закончить программу раньше`,
  voteMine: 'Вы предложили закончить программу раньше',
  approve: 'Закончить сейчас',
  decline: 'Продолжить',
  voteCount: (a, t) => `Согласны: ${a} из ${t}`,
  voteCloses: (c) => `Закроется через ${c}`,
  youApproved: 'Вы согласились',
  voteLapsed: 'Согласились не все. Программа продолжается.',
  voteApproved: 'Все согласились. Программа заканчивается раньше.',
  unavailable: 'Программа встречи сейчас недоступна.',
};

/** Names from the host's map; "You" for the viewer, never a raw id. */
export function agendaName(
  id: string | undefined,
  names: Readonly<Record<string, string>> | undefined,
  me: string | undefined,
  l: IMeetingAgendaLabels,
): string {
  if (!id) return l.someone;
  if (id === me) return l.you;
  return names?.[id] || l.someone;
}

export interface IAgendaTextInput {
  step: IMeetingAgendaStep;
  names?: Readonly<Record<string, string>>;
  me?: string;
  labels: IMeetingAgendaLabels;
  /** Pre-formatted start time, for `before`. */
  startTime?: string;
}

/** A topic's name: its title, else the set's word for an item, else the heading. */
export function agendaTopicName(
  title: string | undefined,
  l: IMeetingAgendaLabels,
): string {
  return title || l.topic || l.agenda;
}

/** The headline: "Maria's turn", "Your turn", "Budget", "Waiting for Daniel…". */
export function agendaHeadline(i: IAgendaTextInput): string {
  const { step, labels: l } = i;
  const name = (id?: string) => agendaName(id, i.names, i.me, l);
  switch (step.kind) {
    case 'before': {
      // "Starts at 19:00 · in 3 min", on wide screens and phones alike.
      const left = step.startsInMs;
      if (left === undefined)
        return i.startTime ? l.startsAt(i.startTime) : l.agenda;
      const m = Math.max(1, Math.ceil(left / 60000));
      return i.startTime
        ? `${l.startsAt(i.startTime)} · ${l.startsInShort(m)}`
        : l.startsIn(m);
    }
    case 'opening':
      return l.opening;
    case 'closing':
      return l.closing;
    case 'turn':
      return step.speaker === i.me ? l.yourTurn : l.turnOf(name(step.speaker));
    case 'topic':
      return agendaTopicName(step.title, l);
    case 'waiting':
      return step.waitingFor.length
        ? l.waitingFor(step.waitingFor.map((id) => name(id)))
        : l.waitingForSpeaker;
    case 'informal':
      return l.openDiscussion;
    case 'extension':
      return l.extraTime;
    case 'ended':
      return l.ended;
    default:
      // A kind this client does not know: an item, never "ended".
      return agendaTopicName(step.title, l);
  }
}

/** Whether the step has a running clock worth showing. */
export function agendaHasClock(step: IMeetingAgendaStep): boolean {
  return (
    step.kind === 'opening' ||
    step.kind === 'turn' ||
    step.kind === 'topic' ||
    step.kind === 'closing'
  );
}

/**
 * The one line that is always visible, also when the agenda is folded on a
 * phone: "Maria's turn · 1:45 left", "Paused · 1:45 left".
 */
export function agendaSummary(i: IAgendaTextInput): string {
  const head = agendaHeadline(i);
  const l = i.labels;
  if (!agendaHasClock(i.step)) return head;
  const left = l.timeLeft(formatAgendaClock(i.step.remainingMs));
  // Paused: the time it holds, not who (the sub-line says who is next).
  if (i.step.paused) return `${l.paused} · ${left}`;
  return `${head} · ${left}`;
}

/**
 * What the live region says when the step changes from `prev`, or '' to say
 * nothing. Only turn changes and pause/resume are said to everyone; "one
 * minute" and "10 seconds" left only to the current speaker, once each,
 * when the clock crosses them (never a ticking clock).
 */
export function agendaAnnouncement(
  prev: IMeetingAgendaStep | undefined,
  next: IMeetingAgendaStep,
  key: (s: IMeetingAgendaStep) => string,
  i: Omit<IAgendaTextInput, 'step'>,
): string {
  if (!prev) return '';
  const l = i.labels;
  if (key(prev) !== key(next)) {
    return agendaHeadline({ ...i, step: next });
  }
  if (prev.paused !== next.paused) {
    return next.paused ? l.pausedAnnouncement : l.resumedAnnouncement;
  }
  if (next.kind === 'turn' && next.speaker === i.me && !next.paused) {
    const crossed = (limit: number) =>
      prev.remainingMs > limit && next.remainingMs <= limit;
    if (crossed(10000) && next.remainingMs > 0) return l.tenSecondsLeft;
    if (crossed(60000) && next.remainingMs > 10000) return l.oneMinuteLeft;
  }
  return '';
}

/** The words under a row of the list. */
export function agendaRowNote(
  state: MeetingAgendaRowState,
  skipReason: string,
  l: IMeetingAgendaLabels,
): string {
  switch (state) {
    case 'done':
      return l.rowDone;
    case 'skipped':
      return skipReason === 'master' ? l.rowSkippedByMaster : l.rowSkipped;
    case 'dropped':
      return skipReason === 'master' ? l.rowDroppedByMaster : l.rowDropped;
    case 'cut':
      return l.rowNotReached;
    case 'waiting':
      return l.rowWaiting;
    default:
      return '';
  }
}
