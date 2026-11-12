import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  input,
  model,
  signal,
} from '@angular/core';
import {
  IMeetingClockLabels,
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
 * `switchable` to false to fix it. By default it ticks every second on its
 * own; pass `now` to drive it from the host's clock instead.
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
    '[attr.aria-label]': 'reading().text',
    '[attr.data-phase]': 'clock().phase',
    '[class.sneat-meeting-clock-urgent]': 'reading().urgent',
  },
  template: `
    @if (canSwitch()) {
      <button
        type="button"
        class="reading"
        [attr.aria-label]="switchLabel()"
        [title]="switchLabel()"
        (click)="mode.set(otherMode())"
      >
        <span class="label">{{ reading().label }}</span
        >{{ ' ' }}
        <span class="value">{{ reading().value }}</span>
      </button>
    } @else {
      <span class="reading">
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
  styleUrl: './meeting-clock.component.css',
})
export class MeetingClockComponent {
  /** When the interval starts: a Date or an ISO-8601 instant. */
  readonly startsAt = input.required<Date | string>();
  /** Its planned length, in seconds. */
  readonly plannedSeconds = input.required<number>();
  /** Count down what is left, or count up what has passed. */
  readonly mode = model<MeetingClockMode>('remaining');
  /** Whether pressing the clock switches between the two modes. */
  readonly switchable = input(true);
  /** The current time, from the host; left out, the clock ticks itself. */
  readonly now = input<Date | undefined>(undefined);
  /** Words around the numbers, to translate or reword. */
  readonly labels = input<Partial<IMeetingClockLabels>>({});

  private readonly ticked = signal(new Date());

  protected readonly clock = computed(() =>
    meetingClock(
      { startsAt: this.startsAt(), plannedSeconds: this.plannedSeconds() },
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
  protected readonly otherMode = computed(() =>
    otherMeetingClockMode(this.mode()),
  );
  protected readonly switchLabel = computed(
    () =>
      `${this.reading().text}. ${
        this.otherMode() === 'elapsed' ? 'Show time elapsed' : 'Show time left'
      }`,
  );

  constructor() {
    const timer = setInterval(() => this.ticked.set(new Date()), 1000);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }
}
