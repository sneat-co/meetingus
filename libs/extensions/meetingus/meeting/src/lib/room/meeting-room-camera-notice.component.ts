import {
  ChangeDetectionStrategy,
  Component,
  input,
  output,
} from '@angular/core';
import {
  IMeetingRoomButton,
  MeetingRoomActionsComponent,
} from './meeting-room-actions.component';

/**
 * Video required, over the stage: the cut-off screen of a group call
 * (`cut-off`: it covers the stage, nothing of the call shows) or the
 * one-to-one notice (`one-to-one`: a band over the foot of the stage; the
 * call stays in view). Internal to the room.
 */
@Component({
  selector: 'sneat-meeting-room-camera-notice',
  imports: [MeetingRoomActionsComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[attr.data-mode]': 'mode()' },
  template: `
    @if (mode() === 'cut-off') {
      <svg class="icon" aria-hidden="true" focusable="false">
        <use href="#smr-cam-off" />
      </svg>
    }
    <p class="message" data-testid="camera-notice-message">{{ message() }}</p>
    @if (hint()) {
      <p class="note" data-testid="camera-hint">{{ hint() }}</p>
    }
    @if (buttons().length) {
      <sneat-meeting-room-actions
        [buttons]="buttons()"
        (pressed)="pressed.emit($event)"
      />
    }
    @if (problem()) {
      <p class="note" data-testid="camera-start-failed">{{ problem() }}</p>
    }
  `,
  styleUrl: './meeting-room-camera-notice.component.scss',
})
export class MeetingRoomCameraNoticeComponent {
  readonly mode = input.required<'cut-off' | 'one-to-one'>();
  readonly message = input.required<string>();
  readonly hint = input('');
  readonly problem = input('');
  readonly buttons = input<readonly IMeetingRoomButton[]>([]);
  readonly pressed = output<string>();
}
