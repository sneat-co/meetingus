import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  input,
  signal,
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
    // One timer, armed only while a countdown is shown: it stops as soon
    // as the flow is not waiting, and never runs when the host owns the clock.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      clearTimeout(timer);
      timer = undefined;
    };
    inject(DestroyRef).onDestroy(stop);
    effect(() => {
      const s = this.state();
      stop();
      if (this.now() || s.step !== 'waiting') return;
      const arm = () => {
        const left = (s.retryAt - Date.now()) % 1000;
        timer = setTimeout(
          () => {
            this.ticked.set(Date.now());
            if (Date.now() < s.retryAt) arm();
            else timer = undefined;
          },
          (left > 0 ? left : 1000) + 15,
        );
      };
      arm();
    });
  }
}
