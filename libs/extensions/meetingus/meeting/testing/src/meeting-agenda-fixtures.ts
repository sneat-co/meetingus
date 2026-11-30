import type {
  IMeetingAgendaAllowed,
  IMeetingAgendaEarlyEnd,
  IMeetingAgendaSlot,
  IMeetingAgendaTimeline,
  IMeetingAgendaView,
} from '@sneat/extension-meetingus-ui';

/*
 * Agenda timelines for tests and demos, shaped exactly like `room_agenda`
 * responses. Times are seconds from the session start, `AGENDA_T0`.
 */

/** 2026-11-12T19:00:00Z, the session start of every fixture. */
export const AGENDA_T0 = Date.parse('2026-11-12T19:00:00.000Z');
/** `AGENDA_T0` plus seconds, in ms. */
export const agendaAt = (sec: number) => AGENDA_T0 + sec * 1000;
/** `AGENDA_T0` plus seconds, as an RFC 3339 instant. */
export const agendaIso = (sec: number) => new Date(agendaAt(sec)).toISOString();

/** One slot instance; times in seconds from `AGENDA_T0`. */
export function agendaSlot(
  id: string,
  kind: IMeetingAgendaSlot['kind'],
  ownerId: string,
  startSec: number,
  endSec: number,
  status: IMeetingAgendaSlot['status'] = 'pending',
  extra: Partial<IMeetingAgendaSlot> = {},
): IMeetingAgendaSlot {
  return {
    id,
    kind,
    ownerId,
    attempt: 1,
    late: false,
    plannedMs: (endSec - startSec) * 1000,
    extended: false,
    status,
    start: agendaIso(startSec),
    end: agendaIso(endSec),
    truncated: false,
    skipReason: '',
    provisional: false,
    provisionalUntil: null,
    final: status === 'done',
    ...extra,
  };
}

/** A 20-minute session: opening 60 s, A, B, C, D 255 s each, closing 120 s. */
export function agendaPlan(): IMeetingAgendaSlot[] {
  return [
    agendaSlot('open', 'opening', '', 0, 60),
    agendaSlot('tA', 'turn', 'A', 60, 315),
    agendaSlot('tB', 'turn', 'B', 315, 570),
    agendaSlot('tC', 'turn', 'C', 570, 825),
    agendaSlot('tD', 'turn', 'D', 825, 1080),
    agendaSlot('close', 'closing', '', 1080, 1200),
  ];
}

/**
 * A structured timeline at `nowSec`, nobody current, everyone connected.
 * `pending` and `next` follow the pending turns of the slots unless given.
 */
export function agendaTimeline(
  nowSec: number,
  over: Partial<IMeetingAgendaTimeline> = {},
): IMeetingAgendaTimeline {
  const tl: IMeetingAgendaTimeline = {
    serverNow: agendaIso(nowSec),
    effectiveNow: agendaIso(nowSec),
    phase: 'structured',
    provisional: false,
    timelineVersion: 1,
    needsReview: false,
    reviewReasons: [],
    paused: false,
    pausedAt: null,
    pauseEndsAt: null,
    master: '',
    currentIndex: -1,
    speaker: '',
    next: null,
    slotElapsedMs: 0,
    slotRemainingMs: 0,
    meetingElapsedMs: Math.max(0, nowSec) * 1000,
    meetingRemainingMs: (1200 - Math.max(0, nowSec)) * 1000,
    informal: false,
    scheduledEnd: agendaIso(1200),
    structuredEnd: agendaIso(1200),
    structuredEndedBy: 'plan',
    extensionEnd: agendaIso(1800),
    slots: agendaPlan(),
    pending: [],
    earlyEnds: [],
    unscheduled: [],
    rejected: [],
    notYetEffective: [],
    waitingFor: [],
    waitingUntil: null,
    waitingReason: '',
    expected: ['A', 'B', 'C', 'D'].map((id) => ({
      id,
      state: 'connected' as const,
    })),
    observers: [],
    ...over,
  };
  const pending =
    over.pending ??
    tl.slots
      .filter((s) => s.kind === 'turn' && s.status === 'pending')
      .map((s) => ({ slotId: s.id, ownerId: s.ownerId }));
  const next = 'next' in over ? (over.next ?? null) : (pending[0] ?? null);
  return { ...tl, pending, next };
}

/** Marks slots before `nowSec` done and the one containing it current. */
export function runningAgenda(
  nowSec: number,
  over: Partial<IMeetingAgendaTimeline> = {},
): IMeetingAgendaTimeline {
  const slots = (over.slots ?? agendaPlan()).map((s) => {
    const start = (Date.parse(s.start ?? '') - AGENDA_T0) / 1000;
    const end = (Date.parse(s.end ?? '') - AGENDA_T0) / 1000;
    if (s.status !== 'pending') return s;
    if (end <= nowSec) return { ...s, status: 'done' as const, final: true };
    if (start <= nowSec)
      return { ...s, status: 'current' as const, final: true };
    return s;
  });
  const currentIndex = slots.findIndex((s) => s.status === 'current');
  const cur = slots[currentIndex];
  return agendaTimeline(nowSec, {
    currentIndex,
    speaker: cur?.ownerId ?? '',
    slotElapsedMs: cur ? agendaAt(nowSec) - Date.parse(cur.start ?? '') : 0,
    slotRemainingMs: cur ? Date.parse(cur.end ?? '') - agendaAt(nowSec) : 0,
    ...over,
    slots,
  });
}

/** An end-early request opened at `requestedSec` (60 s to lapse), A asking. */
export function agendaEarlyEnd(
  requestedSec: number,
  over: Partial<IMeetingAgendaEarlyEnd> = {},
): IMeetingAgendaEarlyEnd {
  return {
    requestedAt: agendaIso(requestedSec),
    requestedBy: 'A',
    lapsesAt: agendaIso(requestedSec + 60),
    voters: ['A', 'B', 'C'],
    approvals: ['A'],
    outcome: 'pending',
    approvedAt: null,
    effectiveAt: null,
    declinedBy: '',
    declinedAt: null,
    ...over,
  };
}

/** Nothing allowed, then the given flags. */
export function agendaAllowed(
  over: Partial<IMeetingAgendaAllowed> = {},
): IMeetingAgendaAllowed {
  return {
    extend_60: false,
    done: false,
    skip: false,
    pause: false,
    resume: false,
    master_set: false,
    master_release: false,
    reorder: false,
    early_end_propose: false,
    early_end_vote: false,
    ...over,
  };
}

/**
 * A `room_agenda` view of `timeline` for `viewer`. The etag changes with
 * the version, the flags, the viewer and `extra` (as the server's would with
 * them). `planPinned` defaults to "the session has started".
 */
export function agendaView(
  timeline: IMeetingAgendaTimeline,
  allowed: Partial<IMeetingAgendaAllowed> = {},
  viewer = 'B',
  etag?: string,
  extra: Partial<
    Pick<IMeetingAgendaView, 'planPinned' | 'planUnavailable'>
  > = {},
): IMeetingAgendaView {
  const a = agendaAllowed(allowed);
  const flags = Object.entries(a)
    .filter(([, v]) => v)
    .map(([k]) => k)
    .join(',');
  const planPinned =
    extra.planPinned ?? Date.parse(timeline.serverNow) >= AGENDA_T0;
  const unavailable = extra.planUnavailable ? '-u' : '';
  return {
    viewer: { participantId: viewer },
    planPinned,
    ...(extra.planUnavailable ? { planUnavailable: true as const } : {}),
    timeline,
    allowed: a,
    etag:
      etag ?? `v${timeline.timelineVersion}-${viewer}-${flags}${unavailable}`,
  };
}

/**
 * The view while the plan source is down before the pin froze (decision
 * 16): the last pin's `timeline`, nothing allowed, `planUnavailable`.
 */
export function agendaPlanUnavailableView(
  timeline: IMeetingAgendaTimeline,
  viewer = 'B',
): IMeetingAgendaView {
  return agendaView(timeline, {}, viewer, undefined, {
    planUnavailable: true,
  });
}

/**
 * The core's pinned timeline bytes: sneat-work
 * `backend/pkg/extensions/meetingus/agenda4meetingus/testdata/timeline-wire.json`
 * as of backend commit 9d8faca (last changed in 4cdb8c5), verbatim: paused
 * in A's turn. The room's view and adjust goldens are in
 * `libs/extensions/meetingus/meeting/src/lib/room/testdata`.
 */
export const AGENDA_WIRE_GOLDEN_JSON = `{
 "serverNow": "2026-11-12T19:01:40.000Z",
 "effectiveNow": "2026-11-12T19:00:50.000Z",
 "phase": "structured",
 "provisional": false,
 "timelineVersion": 14,
 "needsReview": false,
 "reviewReasons": [],
 "paused": true,
 "pausedAt": "2026-11-12T19:00:50.000Z",
 "pauseEndsAt": "2026-11-12T19:05:50.000Z",
 "master": "A",
 "currentIndex": 1,
 "speaker": "A",
 "slotElapsedMs": 20000,
 "slotRemainingMs": 180000,
 "meetingElapsedMs": 100000,
 "meetingRemainingMs": 500000,
 "informal": false,
 "structuredEnd": "2026-11-12T19:08:10.000Z",
 "structuredEndedBy": "plan",
 "extensionEnd": "2026-11-12T19:12:00.000Z",
 "scheduledEnd": "2026-11-12T19:10:00.000Z",
 "next": {
  "slotId": "tB",
  "ownerId": "B"
 },
 "slots": [
  {
   "id": "open",
   "kind": "opening",
   "ownerId": "",
   "attempt": 1,
   "late": false,
   "plannedMs": 30000,
   "extended": false,
   "status": "done",
   "start": "2026-11-12T19:00:00.000Z",
   "end": "2026-11-12T19:00:30.000Z",
   "truncated": false,
   "skipReason": "",
   "provisional": false,
   "provisionalUntil": null,
   "final": true
  },
  {
   "id": "tA",
   "kind": "turn",
   "ownerId": "A",
   "attempt": 1,
   "late": false,
   "plannedMs": 200000,
   "extended": false,
   "status": "current",
   "start": "2026-11-12T19:00:30.000Z",
   "end": "2026-11-12T19:03:50.000Z",
   "truncated": false,
   "skipReason": "",
   "provisional": false,
   "provisionalUntil": null,
   "final": true
  },
  {
   "id": "tB",
   "kind": "turn",
   "ownerId": "B",
   "attempt": 1,
   "late": false,
   "plannedMs": 200000,
   "extended": false,
   "status": "pending",
   "start": "2026-11-12T19:03:50.000Z",
   "end": "2026-11-12T19:07:10.000Z",
   "truncated": false,
   "skipReason": "",
   "provisional": false,
   "provisionalUntil": null,
   "final": false
  },
  {
   "id": "close",
   "kind": "closing",
   "ownerId": "",
   "attempt": 1,
   "late": false,
   "plannedMs": 60000,
   "extended": false,
   "status": "pending",
   "start": "2026-11-12T19:07:10.000Z",
   "end": "2026-11-12T19:08:10.000Z",
   "truncated": false,
   "skipReason": "",
   "provisional": false,
   "provisionalUntil": null,
   "final": false
  }
 ],
 "pending": [
  {
   "slotId": "tB",
   "ownerId": "B"
  }
 ],
 "earlyEnds": [],
 "unscheduled": [],
 "rejected": [],
 "notYetEffective": [
  2
 ],
 "waitingFor": [],
 "waitingUntil": null,
 "waitingReason": "",
 "expected": [
  {
   "id": "A",
   "state": "connected"
  },
  {
   "id": "B",
   "state": "connected"
  }
 ],
 "observers": []
}`;

/**
 * The golden timeline as a typed literal, the JSON above field for field (a
 * spec proves they are equal): any field the mirror lacks or misnames fails
 * the type check here.
 */
export const AGENDA_WIRE_GOLDEN = {
  serverNow: '2026-11-12T19:01:40.000Z',
  effectiveNow: '2026-11-12T19:00:50.000Z',
  phase: 'structured',
  provisional: false,
  timelineVersion: 14,
  needsReview: false,
  reviewReasons: [],
  paused: true,
  pausedAt: '2026-11-12T19:00:50.000Z',
  pauseEndsAt: '2026-11-12T19:05:50.000Z',
  master: 'A',
  currentIndex: 1,
  speaker: 'A',
  slotElapsedMs: 20000,
  slotRemainingMs: 180000,
  meetingElapsedMs: 100000,
  meetingRemainingMs: 500000,
  informal: false,
  structuredEnd: '2026-11-12T19:08:10.000Z',
  structuredEndedBy: 'plan',
  extensionEnd: '2026-11-12T19:12:00.000Z',
  scheduledEnd: '2026-11-12T19:10:00.000Z',
  next: {
    slotId: 'tB',
    ownerId: 'B',
  },
  slots: [
    {
      id: 'open',
      kind: 'opening',
      ownerId: '',
      attempt: 1,
      late: false,
      plannedMs: 30000,
      extended: false,
      status: 'done',
      start: '2026-11-12T19:00:00.000Z',
      end: '2026-11-12T19:00:30.000Z',
      truncated: false,
      skipReason: '',
      provisional: false,
      provisionalUntil: null,
      final: true,
    },
    {
      id: 'tA',
      kind: 'turn',
      ownerId: 'A',
      attempt: 1,
      late: false,
      plannedMs: 200000,
      extended: false,
      status: 'current',
      start: '2026-11-12T19:00:30.000Z',
      end: '2026-11-12T19:03:50.000Z',
      truncated: false,
      skipReason: '',
      provisional: false,
      provisionalUntil: null,
      final: true,
    },
    {
      id: 'tB',
      kind: 'turn',
      ownerId: 'B',
      attempt: 1,
      late: false,
      plannedMs: 200000,
      extended: false,
      status: 'pending',
      start: '2026-11-12T19:03:50.000Z',
      end: '2026-11-12T19:07:10.000Z',
      truncated: false,
      skipReason: '',
      provisional: false,
      provisionalUntil: null,
      final: false,
    },
    {
      id: 'close',
      kind: 'closing',
      ownerId: '',
      attempt: 1,
      late: false,
      plannedMs: 60000,
      extended: false,
      status: 'pending',
      start: '2026-11-12T19:07:10.000Z',
      end: '2026-11-12T19:08:10.000Z',
      truncated: false,
      skipReason: '',
      provisional: false,
      provisionalUntil: null,
      final: false,
    },
  ],
  pending: [
    {
      slotId: 'tB',
      ownerId: 'B',
    },
  ],
  earlyEnds: [],
  unscheduled: [],
  rejected: [],
  notYetEffective: [2],
  waitingFor: [],
  waitingUntil: null,
  waitingReason: '',
  expected: [
    {
      id: 'A',
      state: 'connected',
    },
    {
      id: 'B',
      state: 'connected',
    },
  ],
  observers: [],
} as const satisfies IMeetingAgendaTimeline;
