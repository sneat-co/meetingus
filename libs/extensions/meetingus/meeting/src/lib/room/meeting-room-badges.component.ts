import { ChangeDetectionStrategy, Component, input } from '@angular/core';

/** The recording and TEST pills over the stage; internal to the room. */
@Component({
  selector: 'sneat-meeting-room-badges',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (recording()) {
      <p class="pill rec" data-testid="recording" [attr.data-state]="state()">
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
}
