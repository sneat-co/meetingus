import type {
  IMeetingAgendaSlot,
  IMeetingAgendaTimeline,
} from '@sneat/ext-meeting';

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

/** A structured timeline at `nowSec`, nobody current, everyone connected. */
export function agendaTimeline(
  nowSec: number,
  over: Partial<IMeetingAgendaTimeline> = {},
): IMeetingAgendaTimeline {
  return {
    serverNow: agendaIso(nowSec),
    effectiveNow: agendaIso(nowSec),
    phase: 'structured',
    provisional: false,
    timelineVersion: 1,
    needsReview: false,
    reviewReasons: [],
    paused: false,
    pausedAt: null,
    master: '',
    currentIndex: -1,
    speaker: '',
    slotElapsedMs: 0,
    slotRemainingMs: 0,
    meetingElapsedMs: Math.max(0, nowSec) * 1000,
    meetingRemainingMs: (1200 - Math.max(0, nowSec)) * 1000,
    informal: false,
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
}

/** Marks slots before `nowSec` done and the one containing it current. */
export function runningAgenda(
  nowSec: number,
  over: Partial<IMeetingAgendaTimeline> = {},
): IMeetingAgendaTimeline {
  const slots = (over.slots ?? agendaPlan()).map((s) => {
    const start = (Date.parse(s.start!) - AGENDA_T0) / 1000;
    const end = (Date.parse(s.end!) - AGENDA_T0) / 1000;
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
    slotElapsedMs: cur ? agendaAt(nowSec) - Date.parse(cur.start!) : 0,
    slotRemainingMs: cur ? Date.parse(cur.end!) - agendaAt(nowSec) : 0,
    ...over,
    slots,
  });
}
