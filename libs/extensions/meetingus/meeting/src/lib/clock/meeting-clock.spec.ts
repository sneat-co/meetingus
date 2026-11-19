import {
  MEETING_CLOCK_LABELS,
  formatClockTime,
  formatWait,
  meetingClock,
  otherMeetingClockMode,
  readMeetingClock,
} from './meeting-clock';

const START = '2027-03-24T10:00:00Z';
const at = (
  iso: string,
  plannedSeconds = 25 * 60,
  startsAt: Date | string = START,
) => meetingClock({ startsAt, plannedSeconds }, new Date(iso));

describe('meetingClock', () => {
  it('counts down to the start', () => {
    expect(at('2027-03-24T09:59:00.400Z')).toEqual({
      phase: 'upcoming',
      plannedSeconds: 1500,
      paused: false,
      urgent: false,
      secondsToStart: 60, // rounded up: never "0" before the start
      elapsedSeconds: 0,
      remainingSeconds: 1500,
      overtimeSeconds: 0,
      progress: 0,
    });
  });

  it('runs from the start to the planned end, elapsed and remaining adding up', () => {
    expect(at(START)).toMatchObject({
      phase: 'running',
      elapsedSeconds: 0,
      remainingSeconds: 1500,
      progress: 0,
    });
    const mid = at('2027-03-24T10:07:26.900Z');
    expect(mid).toMatchObject({
      phase: 'running',
      secondsToStart: 0,
      elapsedSeconds: 446,
      remainingSeconds: 1054,
      overtimeSeconds: 0,
    });
    expect(mid.elapsedSeconds + mid.remainingSeconds).toBe(1500);
    expect(mid.progress).toBeCloseTo(446.9 / 1500, 6);
    // One millisecond before the end there is still a second left to show.
    expect(at('2027-03-24T10:24:59.999Z')).toMatchObject({
      phase: 'running',
      remainingSeconds: 1,
    });
  });

  it('is over at the planned end and counts the overtime', () => {
    expect(at('2027-03-24T10:25:00Z')).toEqual({
      phase: 'over',
      plannedSeconds: 1500,
      paused: false,
      urgent: true, // past the plan is urgent however it is shown
      secondsToStart: 0,
      elapsedSeconds: 1500,
      remainingSeconds: 0,
      overtimeSeconds: 0,
      progress: 1,
    });
    expect(at('2027-03-24T10:26:12.800Z').overtimeSeconds).toBe(72);
  });

  it('accepts a Date start and tolerates a bad plan or start', () => {
    expect(at('2027-03-24T10:00:05Z', 60, new Date(START)).elapsedSeconds).toBe(
      5,
    );
    for (const plan of [0, -5, Number.NaN, Number.POSITIVE_INFINITY])
      expect(at('2027-03-24T10:00:05Z', plan)).toMatchObject({
        phase: 'over',
        elapsedSeconds: 0,
        overtimeSeconds: 5,
      });
    expect(at('2027-03-24T10:00:05Z', 90.9).remainingSeconds).toBe(85);
    expect(at('2027-03-24T10:00:05Z', 60, 'not a date')).toMatchObject({
      phase: 'upcoming',
      secondsToStart: 0,
      remainingSeconds: 60,
    });
  });
});

describe('urgency and pausing', () => {
  const read = (iso: string, over: object = {}, planned = 1500) =>
    meetingClock(
      { startsAt: START, plannedSeconds: planned, ...over },
      new Date(iso),
    );

  it('turns urgent in the last minute, or the last fifth of a short plan', () => {
    expect(read('2027-03-24T10:23:59Z').urgent).toBe(false);
    expect(read('2027-03-24T10:24:00Z').urgent).toBe(true);
    // A 60-second turn is not urgent from its first second…
    expect(read('2027-03-24T10:00:00Z', {}, 60).urgent).toBe(false);
    expect(read('2027-03-24T10:00:47Z', {}, 60).urgent).toBe(false);
    // …only in its last 12 seconds.
    expect(read('2027-03-24T10:00:48Z', {}, 60).urgent).toBe(true);
    // The host can ask for an earlier warning.
    expect(read('2027-03-24T10:20:00Z', { urgentSeconds: 300 }).urgent).toBe(
      true,
    );
    expect(read('2027-03-24T10:19:59Z', { urgentSeconds: 300 }).urgent).toBe(
      false,
    );
    // …and a value given is used as is, even above a fifth of the plan.
    const short = (iso: string) =>
      read(iso, { urgentSeconds: 120 }, 300).urgent;
    expect(short('2027-03-24T10:03:00Z')).toBe(true);
    expect(short('2027-03-24T10:02:59Z')).toBe(false);
  });

  it('stands still while paused, and shows a server timer given as elapsed + stopped-at', () => {
    const paused = { pausedAt: '2027-03-24T10:05:00Z' };
    const a = read('2027-03-24T10:09:00Z', paused);
    expect(a).toMatchObject({
      phase: 'running',
      elapsedSeconds: 300,
      paused: true,
    });
    expect(read('2027-03-24T11:30:00Z', paused)).toEqual(a);
    // Server: 90 s elapsed, stopped at T → startsAt = T − 90 s.
    const t = new Date('2027-03-24T12:00:00Z');
    expect(
      meetingClock(
        {
          startsAt: new Date(t.getTime() - 90_000),
          plannedSeconds: 120,
          pausedAt: t,
        },
        new Date('2027-03-24T12:10:00Z'),
      ),
    ).toMatchObject({ elapsedSeconds: 90, remainingSeconds: 30, paused: true });
    // A pause that is still ahead (clock skew) is not a pause yet.
    expect(read('2027-03-24T10:04:00Z', paused)).toMatchObject({
      paused: false,
      elapsedSeconds: 240,
    });
    // A pause before the start, or an invalid one, is ignored.
    expect(
      read('2027-03-24T10:09:00Z', { pausedAt: '2027-03-24T09:00:00Z' }).paused,
    ).toBe(false);
    expect(read('2027-03-24T10:09:00Z', { pausedAt: 'nope' })).toMatchObject({
      paused: false,
      elapsedSeconds: 540,
    });
    expect(readMeetingClock(a)).toMatchObject({
      label: 'Paused · Time left',
      value: '20:00',
      paused: true,
    });
  });
});

describe('formatting', () => {
  it('reads seconds like a stopwatch', () => {
    expect(formatClockTime(7)).toBe('0:07');
    expect(formatClockTime(754)).toBe('12:34');
    expect(formatClockTime(3909)).toBe('1:05:09');
    expect(formatClockTime(-3)).toBe('0:00');
    expect(formatClockTime(Number.NaN)).toBe('0:00');
    expect(formatClockTime(Number.POSITIVE_INFINITY)).toBe('0:00');
  });

  it('puts a wait in words, to two units, never understating it', () => {
    expect(formatWait(45)).toBe('45 s');
    expect(formatWait(60)).toBe('1 min');
    expect(formatWait(61)).toBe('2 min');
    expect(formatWait(3600)).toBe('1 h');
    expect(formatWait(2 * 3600 + 15 * 60)).toBe('2 h 15 min');
    expect(formatWait(24 * 3600)).toBe('1 d');
    // Carries cleanly between units…
    expect(formatWait(3570)).toBe('1 h');
    expect(formatWait(86370)).toBe('1 d');
    // …and rounds the hours up from a day on: 1 d 4 h 30 min is "1 d 5 h".
    expect(formatWait(102600)).toBe('1 d 5 h');
    expect(formatWait(3 * 86400 + 4 * 3600 + 10)).toBe('3 d 5 h');
    expect(formatWait(3 * 86400 + 4 * 3600)).toBe('3 d 4 h');
    expect(formatWait(2 * 86400 - 10)).toBe('2 d');
    expect(formatWait(-1)).toBe('0 s');
    expect(formatWait(Number.NaN)).toBe('0 s');
    expect(formatWait(7260, { h: 'ч', min: 'мин' })).toBe('2 ч 1 мин');
  });
});

describe('readMeetingClock', () => {
  it('says how long until the start: words far out, a stopwatch in the last hour', () => {
    expect(readMeetingClock(at('2027-03-24T07:45:00Z'))).toEqual({
      label: 'Starts in',
      value: '2 h 15 min',
      text: 'Starts in 2 h 15 min',
      urgent: false,
      paused: false,
    });
    // The mode does not matter before the start.
    expect(readMeetingClock(at('2027-03-24T09:45:01Z'), 'elapsed').value).toBe(
      '14:59',
    );
  });

  it('counts down or up while running, and flags the last minute', () => {
    const mid = at('2027-03-24T10:07:26Z');
    expect(readMeetingClock(mid)).toMatchObject({
      label: 'Time left',
      value: '17:34',
      urgent: false,
    });
    expect(readMeetingClock(mid, 'elapsed')).toMatchObject({
      label: 'Elapsed',
      value: '7:26',
      urgent: false,
    });
    const last = at('2027-03-24T10:24:00Z');
    expect(readMeetingClock(last)).toMatchObject({
      value: '1:00',
      urgent: true,
    });
    // Urgency is about the time, not about how it is shown.
    expect(readMeetingClock(last, 'elapsed').urgent).toBe(true);
  });

  it('shows overtime after the end', () => {
    const late = at('2027-03-24T10:26:12Z');
    expect(readMeetingClock(late)).toMatchObject({
      label: 'Over by',
      value: '1:12',
      urgent: true,
    });
    expect(readMeetingClock(late, 'elapsed')).toMatchObject({
      label: 'Elapsed',
      value: '26:12',
    });
  });

  it('takes other words', () => {
    expect(
      readMeetingClock(at('2027-03-24T10:07:26Z'), 'remaining', {
        left: 'Осталось',
        phrase: (label, value) => `${value} — ${label}`,
      }).text,
    ).toBe('17:34 — Осталось');
    expect(
      readMeetingClock(at('2027-03-24T07:45:00Z'), 'remaining', {
        units: { h: 'ч', min: 'мин' },
      }).value,
    ).toBe('2 ч 15 мин');
    expect(MEETING_CLOCK_LABELS.startsIn).toBe('Starts in');
  });

  it('knows the other mode', () => {
    expect(otherMeetingClockMode('remaining')).toBe('elapsed');
    expect(otherMeetingClockMode('elapsed')).toBe('remaining');
  });
});
