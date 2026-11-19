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
  /**
   * When it starts: a Date or an ISO-8601 instant. Give ISO strings an
   * offset or "Z"; without one they are read in the device's time zone.
   */
  readonly startsAt: Date | string;
  /**
   * Its planned length, in seconds. Not a positive finite number (also
   * `Infinity`): zero length, so the clock reads "over" from the start;
   * use the elapsed mode for open-ended meetings.
   */
  readonly plannedSeconds: number;
  /**
   * When it was paused, if it is: the clock stands still at this instant.
   * A server timer that reports "N seconds elapsed, stopped at T" is
   * `{ startsAt: T - N seconds, pausedAt: T }`. To resume, drop `pausedAt`
   * and set `startsAt` to now minus the elapsed time. A pause before the
   * start, or later than `now`, is ignored.
   */
  readonly pausedAt?: Date | string;
  /**
   * How close to the planned end the clock becomes urgent, in seconds.
   * Left out: 60, or a fifth of the plan when that is less, so a short
   * turn is not urgent from its first second. A value given is used as is.
   */
  readonly urgentSeconds?: number;
}

/** Where an interval stands at one instant. All values are whole seconds. */
export interface IMeetingClock {
  readonly phase: MeetingClockPhase;
  /** The plan the other numbers are measured against. */
  readonly plannedSeconds: number;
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
  /** Standing still: paused after it started. */
  readonly paused: boolean;
  /** Nearly out of planned time, or past it. Does not depend on the mode. */
  readonly urgent: boolean;
}

export const MEETING_CLOCK_URGENT_SECONDS = 60;

const wholeSeconds = (n: number | undefined, fallback: number) =>
  typeof n === 'number' && Number.isFinite(n)
    ? Math.max(0, Math.floor(n))
    : fallback;

/**
 * Reads an interval at `now`. Elapsed is rounded down and remaining up, so
 * the two always add up to the plan and "0:00 left" shows only at the end.
 * A plan that is not a positive finite number is treated as zero length;
 * a start that is not a valid instant reads as upcoming with nothing to
 * count.
 */
export function meetingClock(
  interval: IMeetingInterval,
  now: Date,
): IMeetingClock {
  const planned = wholeSeconds(interval.plannedSeconds, 0);
  const start = new Date(interval.startsAt).getTime();
  const pausedAt =
    interval.pausedAt === undefined
      ? Number.NaN
      : new Date(interval.pausedAt).getTime();
  // False when either is not a valid instant, or the pause is still ahead.
  const paused = pausedAt >= start && pausedAt <= now.getTime();
  const at = paused ? pausedAt : now.getTime();
  const sinceStart = (at - start) / 1000;
  if (!(sinceStart >= 0)) {
    return {
      phase: 'upcoming',
      plannedSeconds: planned,
      secondsToStart: Number.isFinite(sinceStart) ? Math.ceil(-sinceStart) : 0,
      elapsedSeconds: 0,
      remainingSeconds: planned,
      overtimeSeconds: 0,
      progress: 0,
      paused: false,
      urgent: false,
    };
  }
  if (sinceStart >= planned)
    return {
      phase: 'over',
      plannedSeconds: planned,
      secondsToStart: 0,
      elapsedSeconds: planned,
      remainingSeconds: 0,
      overtimeSeconds: Math.floor(sinceStart - planned),
      progress: 1,
      paused,
      urgent: true,
    };
  const elapsed = Math.floor(sinceStart);
  const remaining = planned - elapsed;
  const threshold =
    interval.urgentSeconds === undefined
      ? Math.min(MEETING_CLOCK_URGENT_SECONDS, Math.floor(planned / 5))
      : wholeSeconds(interval.urgentSeconds, 0);
  return {
    phase: 'running',
    plannedSeconds: planned,
    secondsToStart: 0,
    elapsedSeconds: elapsed,
    remainingSeconds: remaining,
    overtimeSeconds: 0,
    progress: sinceStart / planned,
    paused,
    urgent: remaining <= threshold,
  };
}

const pad = (n: number) => String(n).padStart(2, '0');

/** Seconds as a stopwatch reads them: "0:07", "12:34", "1:05:09". */
export function formatClockTime(totalSeconds: number): string {
  const s = wholeSeconds(totalSeconds, 0);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
}

/** The unit words `formatWait` uses. */
export interface IMeetingClockUnits {
  readonly s: string;
  readonly min: string;
  readonly h: string;
  readonly d: string;
}

export const MEETING_CLOCK_UNITS: IMeetingClockUnits = {
  s: 's',
  min: 'min',
  h: 'h',
  d: 'd',
};

/**
 * A wait in words, to the two largest units: "3 d 4 h", "2 h 15 min",
 * "12 min", "45 s". The smaller unit is rounded up, so the wait shown is
 * never shorter than the real one.
 */
export function formatWait(
  totalSeconds: number,
  units: Partial<IMeetingClockUnits> = {},
): string {
  const u = { ...MEETING_CLOCK_UNITS, ...units };
  const s = Number.isFinite(totalSeconds)
    ? Math.max(0, Math.ceil(totalSeconds))
    : 0;
  if (s < 60) return `${s} ${u.s}`;
  const minutes = Math.ceil(s / 60);
  if (minutes < 60) return `${minutes} ${u.min}`;
  if (minutes < 24 * 60) {
    const h = Math.floor(minutes / 60);
    return minutes % 60
      ? `${h} ${u.h} ${minutes % 60} ${u.min}`
      : `${h} ${u.h}`;
  }
  const hours = Math.ceil(s / 3600);
  const d = Math.floor(hours / 24);
  return hours % 24 ? `${d} ${u.d} ${hours % 24} ${u.h}` : `${d} ${u.d}`;
}

/**
 * Every word the clock says; override any of them to translate or reword.
 * `phrase` joins a label and a value for assistive technology, for
 * languages that order them differently.
 */
export interface IMeetingClockLabels {
  readonly startsIn: string;
  readonly left: string;
  readonly elapsed: string;
  readonly overBy: string;
  readonly paused: string;
  /** What pressing the clock does, in each direction. */
  readonly showElapsed: string;
  readonly showLeft: string;
  readonly units: Partial<IMeetingClockUnits>;
  readonly phrase: (label: string, value: string) => string;
}

export const MEETING_CLOCK_LABELS: IMeetingClockLabels = {
  startsIn: 'Starts in',
  left: 'Time left',
  elapsed: 'Elapsed',
  overBy: 'Over by',
  paused: 'Paused',
  showElapsed: 'Show time elapsed',
  showLeft: 'Show time left',
  units: MEETING_CLOCK_UNITS,
  phrase: (label, value) => `${label} ${value}`,
};

/** Below this many seconds an upcoming start is shown as a stopwatch. */
export const MEETING_CLOCK_STOPWATCH_BELOW_SECONDS = 3600;

/** A clock as a person reads it. */
export interface IMeetingClockReading {
  readonly label: string;
  readonly value: string;
  /** Label and value as one phrase, for assistive technology. */
  readonly text: string;
  /** Nearly out of time or over it: worth emphasising. */
  readonly urgent: boolean;
  /** Standing still. */
  readonly paused: boolean;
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
  const reading = (label: string, value: string): IMeetingClockReading => {
    const shown = clock.paused ? `${l.paused} · ${label}` : label;
    return {
      label: shown,
      value,
      text: l.phrase(shown, value),
      urgent: clock.urgent,
      paused: clock.paused,
    };
  };
  if (clock.phase === 'upcoming')
    return reading(
      l.startsIn,
      clock.secondsToStart < MEETING_CLOCK_STOPWATCH_BELOW_SECONDS
        ? formatClockTime(clock.secondsToStart)
        : formatWait(clock.secondsToStart, l.units),
    );
  if (mode === 'elapsed')
    return reading(
      l.elapsed,
      formatClockTime(clock.elapsedSeconds + clock.overtimeSeconds),
    );
  return clock.phase === 'over'
    ? reading(l.overBy, formatClockTime(clock.overtimeSeconds))
    : reading(l.left, formatClockTime(clock.remainingSeconds));
}

/** The other way of showing a running clock. */
export function otherMeetingClockMode(
  mode: MeetingClockMode,
): MeetingClockMode {
  return mode === 'remaining' ? 'elapsed' : 'remaining';
}
