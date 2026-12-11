import { Inject, Injectable, Signal, inject, signal } from '@angular/core';

import { takeUntil } from 'rxjs/operators';
import {
  interval,
  Observable,
  ReplaySubject,
  Subject,
  Subscription,
  throwError,
} from 'rxjs';
import { ErrorLogger, IErrorLogger } from '@sneat/core';

import {
  IMeetingTimerRequest,
  IMemberTimerRequest,
  ITimerResponse,
  ITimerState,
  TimerOperation,
  TimerOperationEnum,
  TimerStatusEnum,
} from './timer-models';

export interface IMeetingTimerService {
  readonly meetingType: string;

  toggleMemberTimer(request: IMemberTimerRequest): Observable<ITimerResponse>;

  toggleMeetingTimer(request: IMeetingTimerRequest): Observable<ITimerResponse>;
}

/** Milliseconds since the epoch of a timer's `at`: an ISO string or a Firestore Timestamp. */
export function timerAtToMillis(at: ITimerState['at']): number | undefined {
  if (!at) {
    return undefined;
  }
  if (typeof at === 'string') {
    const ms = Date.parse(at);
    return isNaN(ms) ? undefined : ms;
  }
  if (typeof at.toMillis === 'function') {
    return at.toMillis();
  }
  if (Number.isFinite(at.seconds)) {
    const nanos = Number.isFinite(at.nanoseconds) ? at.nanoseconds : 0;
    return at.seconds * 1000 + Math.floor(nanos / 1e6);
  }
  return undefined;
}

/** Whole seconds elapsed since `at`, never negative (clock skew). */
function secondsSince(at: ITimerState['at']): number {
  const ms = timerAtToMillis(at);
  return ms === undefined
    ? 0
    : Math.max(0, Math.round((Date.now() - ms) / 1000));
}

export class Timer {
  private tick = new ReplaySubject<ITimerState>(1);

  public readonly onTick = this.tick.asObservable();

  private readonly $tickState = signal<ITimerState>({});

  /** The same states as onTick, as a signal: for zoneless consumers. */
  public readonly tickState: Signal<ITimerState> = this.$tickState.asReadonly();

  private state?: ITimerState;
  private prevState?: ITimerState;

  private intervalSubscription?: Subscription;
  private destroyed = new Subject<boolean>();

  private lastTick?: ITimerState;

  constructor(
    @Inject(ErrorLogger) private readonly errorLogger: IErrorLogger,
    private readonly timerService: IMeetingTimerService,
    private readonly released: () => void,
    public readonly spaceID: string,
    public readonly meetingId: string,
  ) {}

  public releaseTimer(): void {
    if (this.intervalSubscription) {
      this.intervalSubscription.unsubscribe();
      this.intervalSubscription = undefined;
    }
    this.destroyed.next(true);
    this.released();
  }

  /**
   * Applies the server's timer state: the `timer` of a toggle response or of
   * the meeting record (e.g. a scrum document). `at` is when the server last
   * changed the timer, an ISO string (JSON) or a Firestore Timestamp
   * ({seconds, nanoseconds}); while the timer is active the seconds since
   * then are added to the stored elapsed seconds. While a local toggle is in
   * flight the optimistic state is kept: the toggle response settles it.
   * No state (a meeting whose timer never ran) reads as stopped.
   */
  public updateTimerState(timerState?: ITimerState): ITimerState {
    if (this.state?.isToggling) {
      return this.state;
    }
    if (!timerState) {
      this.state = {};
    } else {
      const sinceAt =
        timerState.status === TimerStatusEnum.active
          ? secondsSince(timerState.at)
          : 0;
      const { activeMemberId } = timerState;
      let { secondsByMember } = timerState;
      if (activeMemberId && sinceAt) {
        secondsByMember = {
          ...secondsByMember,
          [activeMemberId]: (secondsByMember?.[activeMemberId] ?? 0) + sinceAt,
        };
      }
      this.state = {
        ...timerState,
        isToggling: false,
        elapsedSeconds: (timerState.elapsedSeconds ?? 0) + sinceAt,
        secondsByMember,
      };
    }
    if (this.state.status === TimerStatusEnum.active) {
      if (this.intervalSubscription && !this.intervalSubscription.closed) {
        this.emitTick();
      } else {
        this.startTicking();
      }
    } else {
      this.unsubscribeInterval();
      this.emitTick();
    }
    return this.state;
  }

  public startTimer(member?: string): Observable<never> {
    return this.setTimerState(TimerOperationEnum.start, member);
  }

  public pauseTimer(member?: string): Observable<never> {
    return this.setTimerState(TimerOperationEnum.pause, member);
  }

  public stopTimer(member?: string): Observable<never> {
    return this.setTimerState(TimerOperationEnum.stop, member);
  }

  public toggleTimer(member?: string): Observable<never> {
    let operation: TimerOperation;
    switch (this.state?.status) {
      case undefined: // a timer that never ran is stopped
      case TimerStatusEnum.stopped:
      case TimerStatusEnum.paused:
        operation = TimerOperationEnum.start;
        break;
      case TimerStatusEnum.active:
        operation =
          !member || member === this.state.activeMemberId
            ? TimerOperationEnum.stop
            : TimerOperationEnum.start;
        break;
      default:
        return throwError(
          () => `Unexpected timer status: ${this.state?.status}`,
        );
    }
    return this.setTimerState(operation, member);
  }

  public setTimerState(
    operation: TimerOperation,
    member?: string,
  ): Observable<never> {
    const result = new Subject<never>();
    try {
      this.prevState = this.state;

      this.state = {
        ...this.state,
        isToggling: true,
        status:
          operation === TimerOperationEnum.start
            ? TimerStatusEnum.active
            : operation === TimerOperationEnum.stop
              ? TimerStatusEnum.stopped
              : undefined,
        activeMemberId: member,
      };
      this.emitTick();

      switch (operation) {
        case TimerOperationEnum.start:
          this.startTicking();
          break;
        case TimerOperationEnum.pause:
        case TimerOperationEnum.stop:
          this.stopTicking();
          break;
        default:
          return throwError(() => 'Unknown operation: ' + operation);
      }
      let toggleTimerMethod: () => Observable<ITimerResponse>;
      if (member) {
        toggleTimerMethod = () =>
          this.timerService.toggleMemberTimer({
            spaceID: this.spaceID,
            meeting: this.meetingId,
            operation,
            member,
          });
      } else {
        toggleTimerMethod = () =>
          this.timerService.toggleMeetingTimer({
            spaceID: this.spaceID,
            meeting: this.meetingId,
            operation,
          });
      }

      toggleTimerMethod()
        .pipe(takeUntil(this.destroyed))
        .subscribe({
          next: (response) => {
            try {
              this.onTimerResponse(response);
              if (!result.closed) {
                result.complete();
              }
            } catch (e) {
              this.errorLogger.logError(
                e,
                'toggleTimer() => failed to process API response',
              );
            }
          },
          error: (err) => {
            try {
              this.onTimerToggleFailed(operation);
              if (!result.closed) {
                result.error(err);
              }
            } catch (e) {
              this.errorLogger.logError(
                e,
                'toggleTimer() => failed to process observable error',
              );
            }
          },
        });
    } catch (e) {
      this.errorLogger.logError(e, 'toggleTimer() => failed to execute');
      try {
        this.onTimerToggleFailed(operation);
        if (!result.closed) {
          result.error(e);
        }
      } catch (ee) {
        this.errorLogger.logError(
          ee,
          'toggleTimer() => failed to process error',
        );
      }
    }
    return result.asObservable();
  }

  private onTimerToggleFailed = (operation: TimerOperation): void => {
    this.state = {
      ...this.prevState,
      isToggling: false,
    };
    if (operation === TimerOperationEnum.start) {
      this.unsubscribeInterval();
    }
    this.emitTick();
  };

  private onTimerResponse = (response: ITimerResponse): ITimerState => {
    this.prevState = undefined;
    this.state = {
      ...this.state,
      isToggling: false,
    };
    return this.updateTimerState(response.timer);
  };

  private unsubscribeInterval(): void {
    if (this.intervalSubscription) {
      this.intervalSubscription.unsubscribe();
    }
  }

  private startTicking(): void {
    if (this.state?.status !== TimerStatusEnum.active) {
      this.state = {
        ...this.state,
        status: TimerStatusEnum.active,
      };
    }
    this.unsubscribeInterval();
    this.emitTick();
    this.intervalSubscription = interval(1000).subscribe({
      next: this.nextSecond,
    });
  }

  private stopTicking(): void {
    this.unsubscribeInterval();
    if (this.state?.status !== TimerStatusEnum.stopped) {
      this.state = {
        ...this.state,
        status: TimerStatusEnum.stopped,
      };
    }
    this.emitTick();
  }

  private nextSecond = (): void => {
    this.state = {
      ...this.state,
      elapsedSeconds: (this.state?.elapsedSeconds || 0) + 1,
    };
    if (this.state?.activeMemberId) {
      if (!this.state.secondsByMember) {
        this.state.secondsByMember = {};
      }
      this.state.secondsByMember = {
        ...this.state.secondsByMember,
        [this.state.activeMemberId]:
          (this.state.secondsByMember[this.state.activeMemberId] ?? 0) + 1,
      };
    }
    this.emitTick();
  };

  private emitTick(): void {
    const state = this.state || {},
      lastTick = this.lastTick;
    if (
      !lastTick ||
      state.status !== lastTick.status ||
      state.activeMemberId !== lastTick.activeMemberId ||
      state.elapsedSeconds !== lastTick.elapsedSeconds ||
      state.isToggling !== lastTick.isToggling
    ) {
      this.lastTick = state;
      this.$tickState.set(state);
      this.tick.next(state);
    }
  }
}

@Injectable()
export class TimerFactory {
  private readonly errorLogger = inject<IErrorLogger>(ErrorLogger);

  private readonly timers: Record<string, Timer> = {};

  public getTimer(
    timerService: IMeetingTimerService,
    spaceID: string,
    meetingID: string,
  ): Timer {
    if (!spaceID) {
      throw new Error('spaceID is required');
    }
    if (!meetingID) {
      throw new Error('meetingId is required');
    }
    const { meetingType } = timerService;
    if (!meetingType) {
      throw new Error('timerService.meetingType is required');
    }
    const k = `${spaceID}/${meetingType}/${meetingID}`;
    return (
      this.timers[k] ??
      (this.timers[k] = this.newTimer(k, timerService, spaceID, meetingID))
    );
  }

  private newTimer = (
    k: string,
    timerService: IMeetingTimerService,
    spaceID: string,
    meetingId: string,
  ) =>
    new Timer(
      this.errorLogger,
      timerService,
      this.onTimerReleased(k),
      spaceID,
      meetingId,
    );

  private onTimerReleased = (k: string) => () => {
    delete this.timers[k];
  };
}
