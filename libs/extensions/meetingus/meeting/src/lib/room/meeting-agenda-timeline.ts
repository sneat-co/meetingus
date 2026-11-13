/**
 * The agenda of a structured group session, as the server computes it, and
 * the one pure step function a client applies to it.
 *
 * The server owns every decision (order, durations, skips, late joiners,
 * pauses, early end): `room_agenda` returns the whole timeline with absolute
 * times and its own clock (plan D5). The client never computes an order or a
 * duration. `agendaStep(timeline, now)` only picks, at an instant, which of
 * the server's slots is current, how much of it is left and who comes next,
 * and holds back a name it cannot be sure of ("Waiting for {name}…") until
 * the server confirms it. No Angular, no DOM, no clock of its own.
 */

import type {
  IMeetingAgendaAdjustRequest,
  IMeetingAgendaSlot,
  IMeetingAgendaTimeline,
  MeetingAgendaAdjustKind,
  MeetingAgendaVoteChoice,
} from './meeting-agenda-wire';

// The wire types keep their names here: everything that imported them from
// this file still works.
export * from './meeting-agenda-wire';

export type MeetingAgendaStepKind =
  /** Before the scheduled start. */
  | 'before'
  | 'opening'
  | 'turn'
  | 'closing'
  /** A timeboxed agenda item: `title`, and who presents it (`presenter`). */
  | 'topic'
  /** No speaker: waiting for `waitingFor` (or for the server to confirm them). */
  | 'waiting'
  /** The structured agenda is over (plan finished or ended early), the session is not. */
  | 'informal'
  /** The informal extension after the scheduled end. */
  | 'extension'
  | 'ended';

/** The open end-early vote, or the result of the latest one. */
export interface IMeetingAgendaVote {
  /** `open`: answers are being collected; else the result (never who declined). */
  readonly status: 'open' | 'approved' | 'lapsed' | 'declined';
  readonly requestedBy: string;
  /** The request's `requestedAt`: an answer echoes it. */
  readonly key: string;
  readonly voters: number;
  readonly approvals: number;
  readonly iAmVoter: boolean;
  readonly iApproved: boolean;
  /** Until it lapses, while open (on wall time: a pause does not hold it). */
  readonly lapsesInMs: number;
}

/** Where the agenda stands at one instant. */
export interface IMeetingAgendaStep {
  readonly kind: MeetingAgendaStepKind;
  /** The server instant the step was evaluated at (ms since the epoch). */
  readonly at: number;
  /** Index in `timeline.slots` of the slot shown as current; -1 for none. */
  readonly index: number;
  /** `{slot id}#{attempt}` of that slot (stable when slots are inserted). */
  readonly slotKey?: string;
  /** The speaker of a current turn. */
  readonly speaker?: string;
  /** The title of a current topic (may be empty). */
  readonly title?: string;
  /** Who presents a current topic, when it has an owner (not a gate: it never waits for them). */
  readonly presenter?: string;
  /** Time left of the current slot, never below 0 (held while paused). */
  readonly remainingMs: number;
  readonly elapsedMs: number;
  /** Before the start: how long until it. */
  readonly startsInMs?: number;
  /** Who the room is waiting for (`waiting`). */
  readonly waitingFor: readonly string[];
  readonly paused: boolean;
  /** What is shown is not final yet (a boundary inside its grace). */
  readonly provisional: boolean;
  /** The speaker of the next turn, from the server's `next.ownerId` / `pending`. */
  readonly next?: string;
  /** The title of the next item when it is a topic (then `next` is not set). */
  readonly nextTopic?: string;
  /** The structured agenda was ended early by a vote. */
  readonly endedEarly: boolean;
  readonly vote?: IMeetingAgendaVote;
}

/** How the agenda list shows one slot at the step's instant. */
export type MeetingAgendaRowState =
  'done' | 'current' | 'waiting' | 'upcoming' | 'skipped' | 'dropped' | 'cut';

export interface IMeetingAgendaRow {
  readonly slot: IMeetingAgendaSlot;
  readonly index: number;
  readonly state: MeetingAgendaRowState;
}

const ms = (iso: string | null | undefined): number | undefined => {
  if (!iso) return undefined;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : undefined;
};

/**
 * A slot shown as an agenda item: a topic, or any kind this client does not
 * know (the backend runs any other non-empty kind in plan order), shown by
 * its title with its own clock, never as the end of the session.
 */
export function meetingAgendaIsItem(kind: string): boolean {
  return kind !== 'opening' && kind !== 'turn' && kind !== 'closing';
}

/** The step kind a slot shows as (an unknown kind shows as a topic). */
const stepKind = (kind: string): IMeetingAgendaSlot['kind'] =>
  meetingAgendaIsItem(kind) ? 'topic' : (kind as IMeetingAgendaSlot['kind']);

const toMs = (now: number | Date): number =>
  typeof now === 'number' ? now : now.getTime();

/** A slot that still can run: current or pending, with a non-empty span. */
function live(slot: IMeetingAgendaSlot): boolean {
  if (slot.status !== 'current' && slot.status !== 'pending') return false;
  const s = ms(slot.start);
  const e = ms(slot.end);
  return s !== undefined && e !== undefined && e > s;
}

/**
 * The clock offset to add to the device's time to read the server's. With
 * `sentAt`, the server's `serverNow` is taken to be the midpoint of the
 * round trip (`sentAt`..`receivedAt`); without it, the arrival.
 */
export function meetingClockOffset(
  timeline: Pick<IMeetingAgendaTimeline, 'serverNow'>,
  receivedAt: number | Date,
  sentAt?: number | Date,
): number {
  const server = ms(timeline.serverNow);
  if (server === undefined) return 0;
  const received = toMs(receivedAt);
  const sent = sentAt === undefined ? received : toMs(sentAt);
  return Math.round(server - (Math.min(sent, received) + received) / 2);
}

function voteAt(
  timeline: IMeetingAgendaTimeline,
  t: number,
  me: string | undefined,
): IMeetingAgendaVote | undefined {
  const last = timeline.earlyEnds[timeline.earlyEnds.length - 1];
  if (!last || last.outcome === 'moot') return undefined;
  const lapses = ms(last.lapsesAt) ?? 0;
  const base = {
    requestedBy: last.requestedBy,
    key: last.requestedAt,
    voters: new Set(last.voters).size,
    approvals: new Set(last.approvals).size,
    iAmVoter: !!me && last.voters.includes(me),
    iApproved: !!me && last.approvals.includes(me),
  };
  if (last.outcome === 'pending') {
    // Past its lapse with no newer word from the server: say nothing.
    return t < lapses
      ? { ...base, status: 'open', lapsesInMs: lapses - t }
      : undefined;
  }
  // A result is shown for a short while after it is known.
  const known =
    last.outcome === 'approved'
      ? (ms(last.effectiveAt) ?? ms(last.approvedAt) ?? lapses)
      : last.outcome === 'declined'
        ? (ms(last.declinedAt) ?? lapses)
        : lapses;
  return t - known < RESULT_SHOWN_MS
    ? { ...base, status: last.outcome, lapsesInMs: 0 }
    : undefined;
}

/** How long the result of an end-early vote stays on show. */
export const RESULT_SHOWN_MS = 30000;

/**
 * Where the agenda stands at `now` (the device's clock) plus `clockOffsetMs`
 * (see `meetingClockOffset`): the server's current slot while it lasts, then
 * the server's projected next slot as its start passes. A projected turn
 * whose owner the server last saw disconnected shows as "Waiting for
 * {owner}" until a newer timeline confirms it: the screen never names a
 * speaker the server may still skip. While paused the slot clock is frozen
 * at `effectiveNow`; an open vote still runs on wall time. It never reads an
 * instant earlier than the server's own (a device clock running behind
 * cannot add time back). Who is next is the server's (`next`, `pending`;
 * past the server's current slot, its next projected topic or pending
 * turn), never an order of the client's own. A topic never waits for its
 * owner: a projected topic is shown at once, by title.
 */
export function agendaStep(
  timeline: IMeetingAgendaTimeline,
  now: number | Date,
  clockOffsetMs = 0,
  me?: string,
): IMeetingAgendaStep {
  const serverNow = ms(timeline.serverNow) ?? 0;
  const eff = ms(timeline.effectiveNow) ?? serverNow;
  const wall = Math.max(toMs(now) + clockOffsetMs, serverNow);
  const t = timeline.paused ? eff : wall;
  const slots = timeline.slots;
  const vote = voteAt(timeline, wall, me);
  const endedEarly = timeline.structuredEndedBy === 'early_end';
  const n = timeline.next;
  const serverNext: Pick<IMeetingAgendaStep, 'next' | 'nextTopic'> =
    n?.kind && meetingAgendaIsItem(n.kind)
      ? { nextTopic: n.title ?? '' }
      : { next: n?.ownerId || undefined };
  const base = {
    at: t,
    index: -1,
    remainingMs: 0,
    elapsedMs: 0,
    waitingFor: [] as readonly string[],
    paused: timeline.paused,
    provisional: false,
    endedEarly: false,
    vote,
  };
  /**
   * The next turn (from `pending`) or topic after a slot the server has not
   * made current yet, whichever the server placed first.
   */
  const nextAfter = (
    slot: IMeetingAgendaSlot,
  ): Pick<IMeetingAgendaStep, 'next' | 'nextTopic'> => {
    const end = ms(slot.end) ?? t;
    const after = (s: IMeetingAgendaSlot) =>
      s !== slot && live(s) && (ms(s.start) ?? 0) >= end;
    let turnStart = Infinity;
    const turn = timeline.pending.find((p) => {
      if (p.slotId === slot.id) return false;
      const s = slots.find((x) => x.id === p.slotId && live(x));
      if (!s || (ms(s.start) ?? 0) < end) return false;
      turnStart = ms(s.start) ?? 0;
      return true;
    });
    const topic = slots.find((s) => meetingAgendaIsItem(s.kind) && after(s));
    if (topic && (ms(topic.start) ?? 0) < turnStart) {
      return { nextTopic: topic.title ?? '' };
    }
    return { next: turn?.ownerId };
  };
  /** The title and presenter of a topic slot (nothing for any other kind). */
  const topicOf = (
    slot: IMeetingAgendaSlot,
  ): Pick<IMeetingAgendaStep, 'title' | 'presenter'> =>
    meetingAgendaIsItem(slot.kind)
      ? { title: slot.title ?? '', presenter: slot.ownerId || undefined }
      : {};
  const extEnd = ms(timeline.extensionEnd);
  if (timeline.phase === 'closed' || (extEnd !== undefined && t >= extEnd)) {
    return { ...base, kind: 'ended', vote: undefined, endedEarly };
  }
  const liveIdx = slots.map((s, i) => (live(s) ? i : -1)).filter((i) => i >= 0);
  if (timeline.phase === 'not_started') {
    const first = liveIdx.length ? ms(slots[liveIdx[0]].start) : undefined;
    if (first === undefined || t < first) {
      return {
        ...base,
        kind: 'before',
        startsInMs: first === undefined ? undefined : first - t,
        ...serverNext,
      };
    }
  }
  const containing = liveIdx.find(
    (i) => (ms(slots[i].start) ?? 0) <= t && t < (ms(slots[i].end) ?? 0),
  );
  const scheduledEnd = ms(timeline.scheduledEnd);
  const afterAgenda = (): IMeetingAgendaStep => ({
    ...base,
    kind:
      scheduledEnd !== undefined && t >= scheduledEnd
        ? 'extension'
        : 'informal',
    endedEarly,
  });
  if (containing === undefined) {
    if (timeline.phase === 'informal' || timeline.phase === 'extension') {
      return afterAgenda();
    }
    const structuredEnd = ms(timeline.structuredEnd);
    if (
      structuredEnd !== undefined &&
      t >= structuredEnd &&
      !liveIdx.some((i) => (ms(slots[i].start) ?? 0) > t)
    ) {
      return afterAgenda();
    }
    if (timeline.phase === 'waiting' || timeline.currentIndex < 0) {
      return {
        ...base,
        kind: 'waiting',
        waitingFor: timeline.waitingFor,
        provisional: timeline.waitingReason === 'grace',
        ...serverNext,
      };
    }
    // Between the server's slots (an older timeline outrun): hold the
    // server's current slot at zero until a newer timeline arrives.
    const cur = slots[timeline.currentIndex];
    return {
      ...base,
      kind: stepKind(cur.kind),
      index: timeline.currentIndex,
      slotKey: `${cur.id}#${cur.attempt}`,
      speaker: cur.kind === 'turn' ? cur.ownerId : undefined,
      ...topicOf(cur),
      elapsedMs: (ms(cur.end) ?? t) - (ms(cur.start) ?? t),
      provisional: true,
      ...serverNext,
    };
  }
  const slot = slots[containing];
  const start = ms(slot.start) ?? t;
  const slotEnd = ms(slot.end) ?? t;
  const isServerCurrent = containing === timeline.currentIndex;
  const next = isServerCurrent ? serverNext : nextAfter(slot);
  if (timeline.phase === 'waiting' && start < serverNow) {
    return {
      ...base,
      kind: 'waiting',
      waitingFor: timeline.waitingFor,
      provisional: timeline.waitingReason === 'grace',
      ...serverNext,
    };
  }
  if (!isServerCurrent && slot.kind === 'turn') {
    // A boundary the server has not decided yet: name the owner only if the
    // server last saw them connected.
    const seen = timeline.expected.find((e) => e.id === slot.ownerId);
    if (seen?.state !== 'connected') {
      return {
        ...base,
        kind: 'waiting',
        waitingFor: [slot.ownerId],
        provisional: true,
        ...next,
      };
    }
  }
  const provisionalUntil = ms(slot.provisionalUntil);
  return {
    ...base,
    kind: stepKind(slot.kind),
    index: containing,
    slotKey: `${slot.id}#${slot.attempt}`,
    speaker: slot.kind === 'turn' ? slot.ownerId : undefined,
    ...topicOf(slot),
    remainingMs: Math.max(0, slotEnd - t),
    elapsedMs: Math.max(0, t - start),
    provisional: isServerCurrent
      ? slot.provisional &&
        (provisionalUntil === undefined || t < provisionalUntil)
      : true,
    ...next,
  };
}

/**
 * Every slot as the list shows it at the step's instant: the server's
 * `status`, except that the slot the step shows is current, a turn it waits
 * for is waiting, and a pending or current slot whose end the step has
 * passed is done (the projection between two reads).
 */
export function agendaRows(
  timeline: IMeetingAgendaTimeline,
  step: IMeetingAgendaStep,
): IMeetingAgendaRow[] {
  return timeline.slots.map((slot, index) => {
    let state: MeetingAgendaRowState;
    switch (slot.status) {
      case 'skipped':
      case 'dropped':
      case 'cut':
      case 'done':
        state = slot.status;
        break;
      default: {
        const end = ms(slot.end);
        if (index === step.index) state = 'current';
        else if (
          step.kind === 'waiting' &&
          slot.kind === 'turn' &&
          step.waitingFor.includes(slot.ownerId) &&
          (ms(slot.start) ?? Infinity) <= step.at + 1
        ) {
          state = 'waiting';
        } else if (end !== undefined && end <= step.at) state = 'done';
        else state = 'upcoming';
      }
    }
    return { slot, index, state };
  });
}

/**
 * "1:45", "0:09", "1:02:03": whole seconds, rounded up so a turn never reads
 * 0:00 while it still runs.
 */
export function formatAgendaClock(remainingMs: number): string {
  const total = Math.max(0, Math.ceil(remainingMs / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/** A stable identity of what is on show, for "announce once" (turn changes). */
export function agendaStepKey(step: IMeetingAgendaStep): string {
  switch (step.kind) {
    case 'waiting':
      return `waiting:${step.waitingFor.join(',')}`;
    case 'opening':
    case 'turn':
    case 'topic':
    case 'closing':
      return `${step.kind}:${step.slotKey ?? ''}`;
    default:
      return step.kind;
  }
}

/** An adjustment the person asked for, without its request id (the client adds it). */
export type IMeetingAgendaIntent = Omit<
  IMeetingAgendaAdjustRequest,
  'requestID'
>;

/** The action in flight, as a host or `MeetingAgendaClient.pending` reports it. */
export interface IMeetingAgendaPending {
  readonly kind: MeetingAgendaAdjustKind;
  readonly vote?: MeetingAgendaVoteChoice;
}

/**
 * The request for `kind` about what the person saw: the shown slot for
 * `skip | extend_60 | done`, the version for `reorder | early_end_propose`,
 * the shown request and the answer for `early_end_vote`, nothing more for
 * `pause | resume | master_set | master_release` (the server checks the
 * current state).
 */
export function agendaIntent(
  kind: MeetingAgendaAdjustKind,
  timeline: IMeetingAgendaTimeline,
  step: IMeetingAgendaStep,
  vote?: MeetingAgendaVoteChoice,
  order?: readonly string[],
): IMeetingAgendaIntent {
  switch (kind) {
    case 'skip':
    case 'extend_60':
    case 'done': {
      const slot = step.index >= 0 ? timeline.slots[step.index] : undefined;
      return slot
        ? { kind, basedOnSlot: { id: slot.id, attempt: slot.attempt } }
        : { kind };
    }
    case 'reorder':
      return {
        kind,
        basedOnVersion: timeline.timelineVersion,
        order: order ?? timeline.pending.map((p) => p.ownerId),
      };
    case 'early_end_propose':
      return { kind, basedOnVersion: timeline.timelineVersion };
    case 'early_end_vote':
      return {
        kind,
        vote: vote ?? 'approve',
        ...(step.vote ? { requestedAt: step.vote.key } : {}),
      };
    default:
      return { kind };
  }
}
