import {
  ChangeDetectionStrategy,
  Component,
  input,
  output,
} from '@angular/core';
import { IMeetingRoomLabels } from './meeting-room-view';

/** The Mute, Stop video and Exit row; internal to the room. */
@Component({
  selector: 'sneat-meeting-room-controls',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (!ownControls()) {
      <button
        type="button"
        [class.off]="!micOn()"
        [attr.aria-pressed]="!micOn()"
        data-testid="mic-toggle"
        (click)="micToggle.emit()"
      >
        <svg aria-hidden="true" focusable="false">
          <use [attr.href]="micOn() ? '#smr-mic' : '#smr-mic-off'" />
        </svg>
        <span>{{ micOn() ? labels().mute : labels().unmute }}</span>
      </button>
      <button
        type="button"
        [class.off]="!cameraOn()"
        [attr.aria-pressed]="!cameraOn()"
        data-testid="camera-toggle"
        (click)="cameraToggle.emit()"
      >
        <svg aria-hidden="true" focusable="false">
          <use [attr.href]="cameraOn() ? '#smr-cam' : '#smr-cam-off'" />
        </svg>
        <span>{{ cameraOn() ? labels().stopVideo : labels().startVideo }}</span>
      </button>
    }
    <button
      type="button"
      class="exit"
      data-testid="exit"
      [disabled]="exiting()"
      (click)="exit.emit()"
    >
      <svg aria-hidden="true" focusable="false"><use href="#smr-leave" /></svg>
      <span>{{ exiting() ? labels().leaving : labels().exit }}</span>
    </button>
  `,
  styleUrl: './meeting-room-controls.component.scss',
})
export class MeetingRoomControlsComponent {
  readonly labels = input.required<IMeetingRoomLabels>();
  readonly micOn = input.required<boolean>();
  readonly cameraOn = input.required<boolean>();
  readonly ownControls = input(false);
  readonly exiting = input(false);
  readonly micToggle = output<void>();
  readonly cameraToggle = output<void>();
  readonly exit = output<void>();
}
