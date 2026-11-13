import {
  ChangeDetectionStrategy,
  Component,
  effect,
  input,
  signal,
} from '@angular/core';

/** The recording and TEST pills over the stage; internal to the room. */
@Component({
  selector: 'sneat-meeting-room-badges',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (recording()) {
      <p
        class="pill rec"
        data-testid="recording"
        [attr.data-state]="state()"
        [class.pulse]="pulsing()"
        (animationend)="pulsing.set(false)"
      >
        <span class="dot" aria-hidden="true"></span>{{ recording() }}
      </p>
    }
    @if (test()) {
      <p class="pill test" data-testid="test-label">{{ test() }}</p>
    }
  `,
  styleUrl: './meeting-room-badges.component.scss',
})
export class MeetingRoomBadgesComponent {
  readonly recording = input('');
  readonly state = input<string | undefined>(undefined);
  readonly test = input<string | undefined>(undefined);
  /** Pulse the pill once when recording starts. */
  readonly pulse = input(true);
  protected readonly pulsing = signal(false);
  private before: string | undefined;

  constructor() {
    effect(() => {
      const state = this.state();
      const started = state === 'recording' && this.before !== 'recording';
      this.before = state;
      if (!started || !this.pulse()) return;
      this.pulsing.set(true);
      // Where no animation runs (reduced motion), the pulse still ends.
      setTimeout(() => this.pulsing.set(false), 1500);
    });
  }
}
