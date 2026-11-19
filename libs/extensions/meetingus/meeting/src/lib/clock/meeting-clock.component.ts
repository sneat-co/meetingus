import {
  ChangeDetectionStrategy,
  Component,
  afterNextRender,
  computed,
  effect,
  input,
  model,
  signal,
} from '@angular/core';
import {
  IMeetingClockLabels,
  MEETING_CLOCK_LABELS,
  MeetingClockMode,
  meetingClock,
  otherMeetingClockMode,
  readMeetingClock,
} from './meeting-clock';

/**
 * A clock for a planned interval — a meeting, a turn, a stage: a countdown
 * to the start, then the time left or the time elapsed, then the overtime.
 *
 * The viewer can switch between counting down and counting up by pressing
 * the clock (two-way `mode`, so the host can remember the choice); set
 * `switchable` to false to fix it. By default it ticks on each second in
 * the browser; pass `now` to drive it from the host's clock instead (then
 * it runs no timer of its own). Set `pausedAt` to hold it still.
 *
 * Plain Angular and CSS, no UI kit. Colours and sizes come from the
 * `--sneat-meeting-clock-*` custom properties.
 */
@Component({
  selector: 'sneat-meeting-clock',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    role: 'timer',
    'aria-live': 'off',
    '[attr.data-phase]': 'clock().phase',
    '[class.sneat-meeting-clock-urgent]': 'reading().urgent',
    '[class.sneat-meeting-clock-paused]': 'reading().paused',
  },
  template: `
    <span class="sr-only">{{ reading().text }}</span>
    @if (canSwitch()) {
      <button
        type="button"
        class="reading"
        [attr.aria-label]="switchLabel()"
        (click)="switchMode($event)"
      >
        <span class="label">{{ reading().label }}</span
        >{{ ' ' }}
        <span class="value">{{ reading().value }}</span>
      </button>
    } @else {
      <span class="reading" aria-hidden="true">
        <span class="label">{{ reading().label }}</span
        >{{ ' ' }}
        <span class="value">{{ reading().value }}</span>
      </span>
    }
    @if (clock().phase !== 'upcoming') {
      <span class="track" aria-hidden="true"
        ><span class="fill" [style.width.%]="fill()"></span
      ></span>
    }
  `,
  styleUrl: './meeting-clock.component.scss',
})
export class MeetingClockComponent {
  /** When the interval starts: a Date or an ISO-8601 instant (with offset). */
  readonly startsAt = input.required<Date | string>();
  /** Its planned length, in seconds. */
  readonly plannedSeconds = input.required<number>();
  /** Count down what is left, or count up what has passed. */
  readonly mode = model<MeetingClockMode>('remaining');
  /** Whether pressing the clock switches between the two modes. */
  readonly switchable = input(true);
  /** The current time, from the host; left out, the clock ticks itself. */
  readonly now = input<Date | undefined>(undefined);
  /** When it was paused, if it is: the clock stands still there. */
  readonly pausedAt = input<Date | string | undefined>(undefined);
  /**
   * Seconds before the planned end at which the clock turns urgent.
   * Default: 60, or a fifth of a plan shorter than five minutes.
   */
  readonly urgentSeconds = input<number | undefined>(undefined);
  /** Words around the numbers, to translate or reword. */
  readonly labels = input<Partial<IMeetingClockLabels>>({});

  private readonly ticked = signal(new Date());
  private readonly inBrowser = signal(false);

  protected readonly clock = computed(() =>
    meetingClock(
      {
        startsAt: this.startsAt(),
        plannedSeconds: this.plannedSeconds(),
        pausedAt: this.pausedAt(),
        urgentSeconds: this.urgentSeconds(),
      },
      this.now() ?? this.ticked(),
    ),
  );
  protected readonly reading = computed(() =>
    readMeetingClock(this.clock(), this.mode(), this.labels()),
  );
  /** Counting down, the bar empties; counting up, it fills. */
  protected readonly fill = computed(() => {
    const used = this.clock().progress * 100;
    return this.mode() === 'remaining' ? 100 - used : used;
  });
  /** Before the start there is only one thing to show. */
  protected readonly canSwitch = computed(
    () => this.switchable() && this.clock().phase !== 'upcoming',
  );
  /**
   * The button's name: what it shows and what pressing does ("Time left,
   * show time elapsed"). It contains the visible label and, on purpose, not
   * the running time, which would be re-announced every second; the time is
   * in the visually hidden text beside the button.
   */
  protected readonly switchLabel = computed(() => {
    const l = { ...MEETING_CLOCK_LABELS, ...this.labels() };
    const hint = this.mode() === 'remaining' ? l.showElapsed : l.showLeft;
    return `${this.reading().label}, ${hint.charAt(0).toLowerCase()}${hint.slice(1)}`;
  });

  constructor() {
    // Tick only in the browser and only without a host clock, just after
    // each wall-clock second so ticks do not drift. (The effect must not
    // read anything derived from `ticked`, which it writes.)
    afterNextRender(() => this.inBrowser.set(true));
    effect((onCleanup) => {
      if (!this.inBrowser() || this.now()) return;
      let timer: ReturnType<typeof setTimeout>;
      const tick = () => {
        this.ticked.set(new Date());
        timer = setTimeout(tick, 1000 - (Date.now() % 1000) + 5);
      };
      tick();
      onCleanup(() => clearTimeout(timer));
    });
  }

  protected switchMode(event: Event): void {
    event.stopPropagation(); // a clock inside a clickable row
    this.mode.set(otherMeetingClockMode(this.mode()));
  }
}
