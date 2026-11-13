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

/** `agenda4meetingus.Phase`. */
export type MeetingAgendaPhase =
  | 'not_started'
  | 'structured'
  | 'waiting'
  | 'informal'
  | 'extension'
  | 'closed';

export type MeetingAgendaSlotKind = 'opening' | 'turn' | 'closing';

/** `agenda4meetingus.SlotStatus` at the server's `serverNow`. */
export type MeetingAgendaSlotStatus =
  | 'pending'
  | 'current'
  | 'done'
  /** Skipped and moved to the end: a later attempt exists. */
  | 'skipped'
  /** Never ran: `skipReason` is `master` (second skip) or `no_time`. */
  | 'dropped'
  /** Never started: the structured agenda ended first. */
  | 'cut';

export type MeetingAgendaWaitReason = '' | 'grace' | 'absent' | 'no_fit';
export type MeetingAgendaExpectedState = 'absent' | 'connected' | 'left';
export type MeetingAgendaEarlyEndOutcome = 'pending' | 'approved' | 'lapsed';

/** One slot instance (`agenda4meetingus.TimelineSlot`). Instants are RFC 3339 UTC. */
export interface IMeetingAgendaSlot {
  readonly id: string;
  readonly kind: MeetingAgendaSlotKind;
  /** The speaker of a turn; empty for the opening and the closing. */
  readonly ownerId: string;
  /** 1, then 2 for a turn moved to the end; `(id, attempt)` is unique. */
  readonly attempt: number;
  /** A late joiner's turn, appended after the others. */
  readonly late: boolean;
  readonly plannedMs: number;
  readonly extended: boolean;
  readonly status: MeetingAgendaSlotStatus;
  readonly start: string | null;
  readonly end: string | null;
  readonly truncated: boolean;
  /** `absent`, `master` or `no_time`. */
  readonly skipReason: string;
  readonly provisional: boolean;
  /** When a provisional slot becomes final. */
  readonly provisionalUntil: string | null;
  readonly final: boolean;
}

/** An end-early request (`agenda4meetingus.TimelineEarlyEnd`). */
export interface IMeetingAgendaEarlyEnd {
  readonly requestedAt: string;
  readonly requestedBy: string;
  readonly lapsesAt: string;
  readonly voters: readonly string[];
  readonly approvals: readonly string[];
  readonly outcome: MeetingAgendaEarlyEndOutcome;
  readonly approvedAt: string | null;
  readonly effectiveAt: string | null;
}

/**
 * What the viewer may do now, as the server says. Not (yet) part of the
 * `room_agenda` wire shape: a host that knows it adds it. An action whose
 * flag is not `true` is not offered; the client derives none of them.
 */
export interface IMeetingAgendaAllowed {
  /** +60 s for the current turn (once per turn). */
  readonly extend?: boolean;
  /** The current speaker ends their own turn. */
  readonly done?: boolean;
  readonly skip?: boolean;
  readonly pause?: boolean;
  readonly resume?: boolean;
  readonly endEarlyRequest?: boolean;
  /** Answer the end-early request that is open. */
  readonly endEarlyVote?: boolean;
}

/**
 * The `room_agenda` response (`agenda4meetingus.Timeline`), field for field.
 * Instants are RFC 3339 UTC strings (`null` when absent), durations integer
 * milliseconds with an `Ms` suffix, lists never null.
 */
export interface IMeetingAgendaTimeline {
  readonly serverNow: string;
  /** While paused: `pausedAt`, where every projection is frozen. Else `serverNow`. */
  readonly effectiveNow: string;
  readonly phase: MeetingAgendaPhase;
  readonly provisional: boolean;
  /** Monotonic; a response with a lower one is older and is ignored. */
  readonly timelineVersion: number;
  readonly needsReview: boolean;
  readonly reviewReasons: readonly string[];
  readonly paused: boolean;
  readonly pausedAt: string | null;
  /** The meeting master's participant id, or empty. */
  readonly master: string;
  readonly currentIndex: number;
  readonly speaker: string;
  readonly slotElapsedMs: number;
  readonly slotRemainingMs: number;
  readonly meetingElapsedMs: number;
  readonly meetingRemainingMs: number;
  readonly informal: boolean;
  readonly structuredEnd: string | null;
  /** `plan`, `early_end` or `scheduled_end`. */
  readonly structuredEndedBy: string;
  readonly extensionEnd: string;
  readonly slots: readonly IMeetingAgendaSlot[];
  readonly pending: readonly { slotId: string; ownerId: string }[];
  readonly earlyEnds: readonly IMeetingAgendaEarlyEnd[];
  readonly unscheduled: readonly string[];
  readonly rejected: readonly {
    index: number;
    seq: number;
    kind: string;
    err: string;
  }[];
  readonly notYetEffective: readonly number[];
  readonly waitingFor: readonly string[];
  readonly waitingUntil: string | null;
  readonly waitingReason: MeetingAgendaWaitReason;
  readonly expected: readonly {
    id: string;
    state: MeetingAgendaExpectedState;
  }[];
  readonly observers: readonly string[];
  /** Optional, see `IMeetingAgendaAllowed`. */
  readonly allowed?: IMeetingAgendaAllowed;
}

export type MeetingAgendaStepKind =
  /** Before the scheduled start. */
  | 'before'
  | 'opening'
  | 'turn'
  | 'closing'
  /** No speaker: waiting for `waitingFor` (or for the server to confirm them). */
  | 'waiting'
  /** The structured agenda is over (plan finished or ended early), the session is not. */
  | 'informal'
  /** The informal extension after the scheduled end. */
  | 'extension'
  | 'ended';

/** The open end-early vote, or the result of the latest one. */
export interface IMeetingAgendaVote {
  /** `open`: answers are being collected; `approved` / `lapsed`: the result. */
  readonly status: 'open' | 'approved' | 'lapsed';
  readonly requestedBy: string;
  /** Identifies the request (its `requestedAt`), for the answer. */
  readonly key: string;
  readonly voters: number;
  readonly approvals: number;
  readonly iAmVoter: boolean;
  readonly iApproved: boolean;
  /** Until it lapses, while open. */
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
  /** Time left of the current slot, never below 0. */
  readonly remainingMs: number;
  readonly elapsedMs: number;
  /** Before the start: how long until it. */
  readonly startsInMs?: number;
  /** Who the room is waiting for (`waiting`). */
  readonly waitingFor: readonly string[];
  readonly paused: boolean;
  /** What is shown is not final yet (a boundary inside its grace). */
  readonly provisional: boolean;
  /** The speaker of the next turn. */
  readonly next?: string;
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
 * The clock offset to add to the device's time to read the server's: the
 * server's `serverNow` less the device time when the response arrived.
 */
export function meetingClockOffset(
  timeline: Pick<IMeetingAgendaTimeline, 'serverNow'>,
  receivedAt: number | Date,
): number {
  const server = ms(timeline.serverNow);
  return server === undefined ? 0 : server - toMs(receivedAt);
}

/**
 * The timeline to keep: the incoming one unless it is older (lower
 * `timelineVersion`, or the same version from an earlier server instant).
 * A late response to an earlier poll never rewinds the screen.
 */
export function newerTimeline(
  current: IMeetingAgendaTimeline | undefined,
  incoming: IMeetingAgendaTimeline | undefined,
): IMeetingAgendaTimeline | undefined {
  if (!incoming) return current;
  if (!current) return incoming;
  if (incoming.timelineVersion !== current.timelineVersion) {
    return incoming.timelineVersion > current.timelineVersion
      ? incoming
      : current;
  }
  return (ms(incoming.serverNow) ?? 0) >= (ms(current.serverNow) ?? 0)
    ? incoming
    : current;
}

function voteAt(
  timeline: IMeetingAgendaTimeline,
  t: number,
  me: string | undefined,
): IMeetingAgendaVote | undefined {
  const last = timeline.earlyEnds[timeline.earlyEnds.length - 1];
  if (!last) return undefined;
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
 * speaker the server may still skip. While paused it is frozen at
 * `effectiveNow`. It never reads an instant earlier than the server's own
 * (a device clock running behind cannot add time back).
 */
export function agendaStep(
  timeline: IMeetingAgendaTimeline,
  now: number | Date,
  clockOffsetMs = 0,
  me?: string,
): IMeetingAgendaStep {
  const eff = ms(timeline.effectiveNow) ?? ms(timeline.serverNow) ?? 0;
  const t = timeline.paused
    ? eff
    : Math.max(toMs(now) + clockOffsetMs, ms(timeline.serverNow) ?? eff);
  const slots = timeline.slots;
  const vote = voteAt(timeline, t, me);
  const endedEarly = timeline.structuredEndedBy === 'early_end';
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
  const nextAfter = (from: number, skip: number): string | undefined => {
    for (let i = 0; i < slots.length; i++) {
      const s = slots[i];
      if (i === skip || s.kind !== 'turn' || !live(s)) continue;
      if ((ms(s.start) ?? 0) >= from) return s.ownerId;
    }
    return undefined;
  };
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
        next: nextAfter(-Infinity, -1),
      };
    }
  }
  const containing = liveIdx.find(
    (i) => (ms(slots[i].start) ?? 0) <= t && t < (ms(slots[i].end) ?? 0),
  );
  const serverNow = ms(timeline.serverNow) ?? eff;
  // The meeting's scheduled end, by the server's wall clock.
  const end =
    timeline.phase === 'not_started'
      ? undefined
      : serverNow + timeline.meetingRemainingMs;
  const afterAgenda = (): IMeetingAgendaStep => ({
    ...base,
    kind: end !== undefined && t >= end ? 'extension' : 'informal',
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
        next: nextAfter(t, -1),
      };
    }
    // Between the server's slots (an older timeline outrun): hold the
    // server's current slot at zero until a newer timeline arrives.
    const cur = slots[timeline.currentIndex];
    return {
      ...base,
      kind: cur.kind,
      index: timeline.currentIndex,
      slotKey: `${cur.id}#${cur.attempt}`,
      speaker: cur.kind === 'turn' ? cur.ownerId : undefined,
      elapsedMs: (ms(cur.end) ?? t) - (ms(cur.start) ?? t),
      provisional: true,
      next: nextAfter(t, timeline.currentIndex),
    };
  }
  const slot = slots[containing];
  const start = ms(slot.start) ?? t;
  const slotEnd = ms(slot.end) ?? t;
  const isServerCurrent = containing === timeline.currentIndex;
  const next = nextAfter(slotEnd, containing);
  if (timeline.phase === 'waiting' && start < serverNow) {
    return {
      ...base,
      kind: 'waiting',
      waitingFor: timeline.waitingFor,
      provisional: timeline.waitingReason === 'grace',
      next,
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
        next,
      };
    }
  }
  const provisionalUntil = ms(slot.provisionalUntil);
  return {
    ...base,
    kind: slot.kind,
    index: containing,
    slotKey: `${slot.id}#${slot.attempt}`,
    speaker: slot.kind === 'turn' ? slot.ownerId : undefined,
    remainingMs: Math.max(0, slotEnd - t),
    elapsedMs: Math.max(0, t - start),
    provisional: isServerCurrent
      ? slot.provisional &&
        (provisionalUntil === undefined || t < provisionalUntil)
      : true,
    next,
  };
}

/** Every slot as the list shows it at the step's instant. */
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
        state = slot.status;
        break;
      case 'done':
        state = 'done';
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
        else if (step.kind === 'informal' || step.kind === 'extension') {
          state = step.endedEarly ? 'cut' : 'done';
        } else if (step.kind === 'ended') state = 'done';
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
    case 'closing':
      return `${step.kind}:${step.slotKey ?? ''}`;
    default:
      return step.kind;
  }
}
