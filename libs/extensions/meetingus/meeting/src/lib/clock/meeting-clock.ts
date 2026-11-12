// The generic meeting clock: where a planned interval stands at a given
// instant. An interval is anything with a start and a planned length — a
// whole meeting, one member's turn in a stand-up, a retrospective stage — so
// every ritual surface reads time the same way.
//
// Pure: no Angular, no I/O, no timers. The caller supplies "now", so the
// same functions serve a ticking component, a server-rendered page and a
// unit test.

/** Before the start, between start and planned end, or past the planned end. */
export type MeetingClockPhase = 'upcoming' | 'running' | 'over';

/**
 * How a running interval is shown: counting down what is left, or counting
 * up what has passed. A presentation choice only — the clock is the same.
 */
export type MeetingClockMode = 'remaining' | 'elapsed';

/** A planned stretch of time: a meeting, a turn, a stage. */
export interface IMeetingInterval {
  /** When it starts: a Date or an ISO-8601 instant. */
  readonly startsAt: Date | string;
  /** Its planned length, in seconds. */
  readonly plannedSeconds: number;
}

/** Where an interval stands at one instant. All values are whole seconds. */
export interface IMeetingClock {
  readonly phase: MeetingClockPhase;
  /** Seconds until the start; 0 once it has started. */
  readonly secondsToStart: number;
  /** Seconds since the start, never more than planned; 0 before the start. */
  readonly elapsedSeconds: number;
  /** Planned seconds still left; 0 once over. */
  readonly remainingSeconds: number;
  /** Seconds past the planned end; 0 until then. */
  readonly overtimeSeconds: number;
  /** Share of the planned time used, 0 to 1. */
  readonly progress: number;
}

/**
 * Reads an interval at `now`. Elapsed is rounded down and remaining up, so
 * the two always add up to the plan and "0:00 left" shows only at the end.
 * A plan that is not a positive number is treated as zero length.
 */
export function meetingClock(
  interval: IMeetingInterval,
  now: Date,
): IMeetingClock {
  const planned = Math.max(0, Math.floor(interval.plannedSeconds) || 0);
  const sinceStart =
    (now.getTime() - new Date(interval.startsAt).getTime()) / 1000;
  if (!(sinceStart >= 0)) {
    // Not started (or the start is not a valid instant: nothing to count).
    return {
      phase: 'upcoming',
      secondsToStart: Number.isFinite(sinceStart) ? Math.ceil(-sinceStart) : 0,
      elapsedSeconds: 0,
      remainingSeconds: planned,
      overtimeSeconds: 0,
      progress: 0,
    };
  }
  if (sinceStart >= planned)
    return {
      phase: 'over',
      secondsToStart: 0,
      elapsedSeconds: planned,
      remainingSeconds: 0,
      overtimeSeconds: Math.floor(sinceStart - planned),
      progress: 1,
    };
  const elapsed = Math.floor(sinceStart);
  return {
    phase: 'running',
    secondsToStart: 0,
    elapsedSeconds: elapsed,
    remainingSeconds: planned - elapsed,
    overtimeSeconds: 0,
    progress: sinceStart / planned,
  };
}

const pad = (n: number) => String(n).padStart(2, '0');

/** Seconds as a stopwatch reads them: "0:07", "12:34", "1:05:09". */
export function formatClockTime(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds) || 0);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
}

/**
 * A wait in words, to the two largest units: "3 d 4 h", "2 h 15 min",
 * "12 min", "45 s". Minutes are rounded up so "1 min" never shows for a
 * wait that is already shorter than what it says.
 */
export function formatWait(totalSeconds: number): string {
  const s = Math.max(0, Math.ceil(totalSeconds) || 0);
  if (s < 60) return `${s} s`;
  const minutes = Math.ceil(s / 60);
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  if (h < 24) return minutes % 60 ? `${h} h ${minutes % 60} min` : `${h} h`;
  const d = Math.floor(h / 24);
  return h % 24 ? `${d} d ${h % 24} h` : `${d} d`;
}

/** The words around the numbers; override any of them to translate. */
export interface IMeetingClockLabels {
  readonly startsIn: string;
  readonly left: string;
  readonly elapsed: string;
  readonly overBy: string;
}

export const MEETING_CLOCK_LABELS: IMeetingClockLabels = {
  startsIn: 'Starts in',
  left: 'Time left',
  elapsed: 'Elapsed',
  overBy: 'Over by',
};

/** Below this many seconds an upcoming start is shown as a stopwatch. */
export const MEETING_CLOCK_STOPWATCH_BELOW_SECONDS = 3600;
/** A running interval with this many seconds left (or fewer) is urgent. */
export const MEETING_CLOCK_URGENT_SECONDS = 60;

/** A clock as a person reads it. */
export interface IMeetingClockReading {
  readonly label: string;
  readonly value: string;
  /** Label and value as one phrase, for assistive technology. */
  readonly text: string;
  /** Running and nearly out of time: worth emphasising. */
  readonly urgent: boolean;
}

/**
 * Words and numbers for a clock in the given mode. The mode matters only
 * while running and after the end: before the start there is one thing to
 * say (how long until it starts).
 */
export function readMeetingClock(
  clock: IMeetingClock,
  mode: MeetingClockMode = 'remaining',
  labels: Partial<IMeetingClockLabels> = {},
): IMeetingClockReading {
  const l = { ...MEETING_CLOCK_LABELS, ...labels };
  const reading = (label: string, value: string, urgent = false) => ({
    label,
    value,
    text: `${label} ${value}`,
    urgent,
  });
  if (clock.phase === 'upcoming')
    return reading(
      l.startsIn,
      clock.secondsToStart < MEETING_CLOCK_STOPWATCH_BELOW_SECONDS
        ? formatClockTime(clock.secondsToStart)
        : formatWait(clock.secondsToStart),
    );
  if (mode === 'elapsed')
    return reading(
      l.elapsed,
      formatClockTime(clock.elapsedSeconds + clock.overtimeSeconds),
    );
  return clock.phase === 'over'
    ? reading(l.overBy, formatClockTime(clock.overtimeSeconds))
    : reading(
        l.left,
        formatClockTime(clock.remainingSeconds),
        clock.remainingSeconds <= MEETING_CLOCK_URGENT_SECONDS,
      );
}

/** The other way of showing a running clock. */
export function otherMeetingClockMode(
  mode: MeetingClockMode,
): MeetingClockMode {
  return mode === 'remaining' ? 'elapsed' : 'remaining';
}
