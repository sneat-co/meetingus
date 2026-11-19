import { ChangeDetectionStrategy, Component } from '@angular/core';

/**
 * Where the room puts the projected consent prompt; internal to the room.
 * Before joining the invitation's last section; in a wide call a column
 * at the right of the stage, its full height, with the video reflowed to
 * its left (the text scrolls inside it, the choices stay in view); in a
 * narrow call a section under the controls.
 */
@Component({
  selector: 'sneat-meeting-room-consent-slot',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: '<ng-content />',
  styleUrl: './meeting-room-consent-slot.component.scss',
})
export class MeetingRoomConsentSlotComponent {}
