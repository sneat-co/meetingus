import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  effect,
  inject,
  input,
  output,
  signal,
} from '@angular/core';

/** The recording and TEST pills over the stage; internal to the room. */
@Component({
  selector: 'sneat-meeting-room-badges',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (recording()) {
      @if (action()) {
        <!-- Pressing the pill opens "Change my answer": withdrawing is one
             tap from wherever recording is shown. -->
        <button
          type="button"
          class="pill rec"
          data-testid="recording"
          [attr.data-state]="state()"
          [attr.aria-label]="recording() + ', ' + action()"
          [class.pulse]="pulsing()"
          (animationend)="pulsing.set(false)"
          (click)="pressed.emit()"
        >
          <span class="dot" aria-hidden="true"></span>{{ recording() }}
        </button>
      } @else {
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
  /** When set, the pill is a button with this action ("Change my answer"). */
  readonly action = input('');
  readonly pressed = output<void>();
  protected readonly pulsing = signal(false);
  private before: string | undefined;

  constructor() {
    let timer: ReturnType<typeof setTimeout> | undefined;
    inject(DestroyRef).onDestroy(() => clearTimeout(timer));
    effect(() => {
      const state = this.state();
      const started = state === 'recording' && this.before !== 'recording';
      this.before = state;
      if (!started || !this.pulse()) return;
      this.pulsing.set(true);
      // Where no animation runs (reduced motion), the pulse still ends.
      clearTimeout(timer);
      timer = setTimeout(() => this.pulsing.set(false), 1500);
    });
  }
}
