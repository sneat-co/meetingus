import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  afterNextRender,
  computed,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import {
  IMeetingEntryLabels,
  MeetingEntryFlowState,
  entryWaitText,
} from './meeting-entry-flow';

/**
 * The calm line under the busy Join while the entry waits to ask again
 * ("Checking your other devices… retrying in 4 s"). The reason is said once;
 * the countdown is only shown. The room's Cancel stops the wait. Project it
 * with `roomPrejoin`.
 */
@Component({
  selector: 'sneat-meeting-entry-wait',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '[attr.lang]': 'labels().lang',
    // Idle it stays in the accessibility tree (collapsed), so its status
    // region exists before it speaks; hidden, many readers would miss it.
    '[class.idle]': '!text().reason',
  },
  template: `
    <p data-testid="entry-wait">
      <span role="status">{{ text().reason }}</span>
      @if (text().countdown) {
        <span class="count" aria-hidden="true">{{ text().countdown }}</span>
      }
    </p>
  `,
  styleUrl: './meeting-entry-wait.component.scss',
})
export class MeetingEntryWaitComponent {
  readonly state = input.required<MeetingEntryFlowState>();
  readonly labels = input.required<IMeetingEntryLabels>();
  /** The host's clock (tests); left out, it ticks each second while waiting. */
  readonly now = input<Date | undefined>(undefined);

  private readonly ticked = signal(Date.now());
  protected readonly text = computed(() =>
    entryWaitText(
      this.state(),
      // A new state reads the clock afresh; the tick only repaints.
      this.now()?.getTime() ?? (this.ticked() && Date.now()),
      this.labels(),
    ),
  );

  constructor() {
    let timer: ReturnType<typeof setTimeout> | undefined;
    inject(DestroyRef).onDestroy(() => clearTimeout(timer));
    afterNextRender(() => {
      const arm = () => {
        const s = untracked(() => this.state());
        const left = s.step === 'waiting' ? (s.retryAt - Date.now()) % 1000 : 0;
        timer = setTimeout(
          () => {
            this.ticked.set(Date.now());
            arm();
          },
          s.step === 'waiting' ? (left > 0 ? left : 1000) + 15 : 1000,
        );
      };
      if (!this.now()) arm();
    });
  }
}
