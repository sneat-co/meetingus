import { ChangeDetectionStrategy, Component } from '@angular/core';

/**
 * Where the room puts the projected consent prompt; internal to the room.
 * Before joining the invitation's last section; in a wide call a panel
 * over the lower part of the video (at most 60 % of it, text scrolling
 * inside, choices in view); in a narrow call a section under the controls.
 */
@Component({
  selector: 'sneat-meeting-room-consent-slot',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: '<ng-content />',
  styleUrl: './meeting-room-consent-slot.component.scss',
})
export class MeetingRoomConsentSlotComponent {}
