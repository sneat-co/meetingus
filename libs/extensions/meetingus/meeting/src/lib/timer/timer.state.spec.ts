import { of, Subject } from 'rxjs';

import { IErrorLogger } from '@sneat/core';
import { IMeetingTimerService, Timer, timerAtToMillis } from './timer.service';
import {
  ITimerResponse,
  ITimerState,
  TimerOperationEnum,
  TimerStatusEnum,
} from './timer-models';

// Regression specs for the standup "Start timer" bug on sneat.work
// (2026-12-11): a fresh Timer has no state, toggleTimer() threw
// "Unexpected timer status: undefined", and updateTimerState() was a stub that
// threw, so even a successful toggle failed while applying the response.

const NOW = Date.parse('2026-12-11T10:00:00Z');

const response = (timer: ITimerState): ITimerResponse => ({
  timer,
  by: { uid: 'u1' },
});

describe('Timer state', () => {
  let timer: Timer;
  let errorLogger: IErrorLogger;
  let service: IMeetingTimerService;
  let ticks: ITimerState[];

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    errorLogger = { logError: vi.fn(), logErrorHandler: () => vi.fn() };
    service = {
      meetingType: 'scrum',
      toggleMeetingTimer: vi.fn(),
      toggleMemberTimer: vi.fn(),
    };
    timer = new Timer(errorLogger, service, vi.fn(), 'space1', '2026-12-11');
    ticks = [];
    timer.onTick.subscribe((s) => ticks.push(s));
  });

  afterEach(() => {
    timer.releaseTimer();
    vi.useRealTimers();
  });

  const last = () => ticks[ticks.length - 1];

  it('starts on the first toggle of a timer that has no state', () => {
    const toggled = new Subject<ITimerResponse>();
    vi.mocked(service.toggleMeetingTimer).mockReturnValue(toggled);

    let failed: unknown;
    timer.toggleTimer().subscribe({ error: (e) => (failed = e) });

    expect(failed).toBeUndefined();
    expect(service.toggleMeetingTimer).toHaveBeenCalledWith({
      spaceID: 'space1',
      meeting: '2026-12-11',
      operation: TimerOperationEnum.start,
    });
    expect(last()).toMatchObject({
      status: TimerStatusEnum.active,
      isToggling: true,
    });
  });

  it('applies the toggle response, then stops on the next toggle', () => {
    vi.mocked(service.toggleMeetingTimer).mockReturnValueOnce(
      of(
        response({
          status: TimerStatusEnum.active,
          at: new Date(NOW).toISOString(),
          elapsedSeconds: 0,
        }),
      ),
    );
    let completed = false;
    timer.toggleTimer().subscribe({ complete: () => (completed = true) });

    expect(completed).toBe(true);
    expect(errorLogger.logError).not.toHaveBeenCalled();
    expect(last()).toMatchObject({
      status: TimerStatusEnum.active,
      isToggling: false,
      elapsedSeconds: 0,
    });
    expect(timer.tickState()).toBe(last());

    vi.advanceTimersByTime(3000);
    expect(last().elapsedSeconds).toBe(3);

    vi.mocked(service.toggleMeetingTimer).mockReturnValueOnce(
      of(
        response({
          status: TimerStatusEnum.stopped,
          at: new Date(NOW + 3000).toISOString(),
          elapsedSeconds: 3,
        }),
      ),
    );
    timer.toggleTimer().subscribe();

    expect(service.toggleMeetingTimer).toHaveBeenLastCalledWith(
      expect.objectContaining({ operation: TimerOperationEnum.stop }),
    );
    expect(last()).toMatchObject({
      status: TimerStatusEnum.stopped,
      isToggling: false,
      elapsedSeconds: 3,
    });
    vi.advanceTimersByTime(5000);
    expect(last().elapsedSeconds).toBe(3); // no longer ticking
  });

  it('reads a response without a timer as stopped', () => {
    vi.mocked(service.toggleMeetingTimer).mockReturnValue(
      of({ by: { uid: 'u1' } } as ITimerResponse),
    );
    timer.stopTimer().subscribe();
    expect(last()).toEqual({});
    expect(errorLogger.logError).not.toHaveBeenCalled();
  });

  describe('updateTimerState', () => {
    it('counts the seconds since an ISO-string `at` of an active timer', () => {
      const state = timer.updateTimerState({
        status: TimerStatusEnum.active,
        at: new Date(NOW - 90_000).toISOString(),
        elapsedSeconds: 30,
      });
      expect(state.elapsedSeconds).toBe(120);
      vi.advanceTimersByTime(1000);
      expect(last().elapsedSeconds).toBe(121);
    });

    it('counts the seconds since a Firestore Timestamp `at`', () => {
      const at = { seconds: (NOW - 60_000) / 1000, nanoseconds: 500_000_000 };
      expect(
        timer.updateTimerState({ status: TimerStatusEnum.active, at })
          .elapsedSeconds,
      ).toBe(60);
    });

    it('uses toMillis() of a Timestamp object', () => {
      const at = {
        seconds: 0,
        nanoseconds: 0,
        toMillis: () => NOW - 10_000,
      };
      expect(
        timer.updateTimerState({ status: TimerStatusEnum.active, at })
          .elapsedSeconds,
      ).toBe(10);
    });

    it("adds the active member's running seconds", () => {
      const state = timer.updateTimerState({
        status: TimerStatusEnum.active,
        activeMemberId: 'm1',
        secondsByMember: { m1: 5, m2: 7 },
        at: new Date(NOW - 20_000).toISOString(),
      });
      expect(state.secondsByMember).toEqual({ m1: 25, m2: 7 });
    });

    it('starts counting an active member with no seconds yet', () => {
      const state = timer.updateTimerState({
        status: TimerStatusEnum.active,
        activeMemberId: 'm1',
        at: new Date(NOW - 4_000).toISOString(),
      });
      expect(state.secondsByMember).toEqual({ m1: 4 });
    });

    it('never counts negative seconds for an `at` in the future (clock skew)', () => {
      expect(
        timer.updateTimerState({
          status: TimerStatusEnum.active,
          at: new Date(NOW + 5_000).toISOString(),
          elapsedSeconds: 2,
        }).elapsedSeconds,
      ).toBe(2);
    });

    it('keeps the stored seconds of a stopped timer and does not tick', () => {
      timer.updateTimerState({
        status: TimerStatusEnum.stopped,
        at: new Date(NOW - 90_000).toISOString(),
        elapsedSeconds: 42,
      });
      vi.advanceTimersByTime(3000);
      expect(last()).toMatchObject({
        status: TimerStatusEnum.stopped,
        elapsedSeconds: 42,
      });
    });

    it('stops ticking when an active timer is stopped elsewhere', () => {
      timer.updateTimerState({
        status: TimerStatusEnum.active,
        at: new Date(NOW).toISOString(),
      });
      vi.advanceTimersByTime(2000);
      expect(last().elapsedSeconds).toBe(2);
      timer.updateTimerState({
        status: TimerStatusEnum.paused,
        elapsedSeconds: 2,
      });
      vi.advanceTimersByTime(2000);
      expect(last()).toMatchObject({
        status: TimerStatusEnum.paused,
        elapsedSeconds: 2,
      });
    });

    it('keeps one interval when an active state is applied again', () => {
      const active = {
        status: TimerStatusEnum.active,
        at: new Date(NOW).toISOString(),
      };
      timer.updateTimerState(active);
      timer.updateTimerState(active);
      vi.advanceTimersByTime(1000);
      expect(last().elapsedSeconds).toBe(1);
    });

    it('treats a missing or unparsable `at` as no running time', () => {
      expect(
        timer.updateTimerState({
          status: TimerStatusEnum.active,
          elapsedSeconds: 3,
        }).elapsedSeconds,
      ).toBe(3);
      expect(
        timer.updateTimerState({
          status: TimerStatusEnum.active,
          at: 'not a date',
        }).elapsedSeconds,
      ).toBe(0);
    });

    it('reads no state as stopped', () => {
      timer.updateTimerState({
        status: TimerStatusEnum.active,
        at: new Date(NOW).toISOString(),
      });
      expect(timer.updateTimerState(undefined)).toEqual({});
      vi.advanceTimersByTime(2000);
      expect(last()).toEqual({});
    });

    it('keeps the optimistic state while a toggle is in flight', () => {
      vi.mocked(service.toggleMeetingTimer).mockReturnValue(
        new Subject<ITimerResponse>(),
      );
      timer.toggleTimer().subscribe();
      const state = timer.updateTimerState({
        status: TimerStatusEnum.stopped,
        elapsedSeconds: 9,
      });
      expect(state).toMatchObject({
        status: TimerStatusEnum.active,
        isToggling: true,
      });
    });
  });

  describe('timerAtToMillis', () => {
    it.each([
      [undefined, undefined],
      ['', undefined],
      ['2026-12-11T10:00:00Z', NOW],
      ['garbage', undefined],
      [{ seconds: NOW / 1000, nanoseconds: 0 }, NOW],
      [{ seconds: NOW / 1000 }, NOW],
      [{ nanoseconds: 1 }, undefined],
      [{ seconds: NaN, nanoseconds: 0 }, undefined],
      [{ seconds: NOW / 1000, nanoseconds: NaN }, NOW],
    ])('%j -> %s', (at, expected) => {
      expect(timerAtToMillis(at as ITimerState['at'])).toBe(expected);
    });
  });
});
