import { ChangeDetectionStrategy, Component, input } from '@angular/core';

/**
 * An on/off switch (`role="switch"`) with its state word; internal to the
 * room. Put it on a button: `<button type="button" sneatMeetingRoomSwitch
 * [on]="…" (click)="…">`. The button's name is `label`.
 */
@Component({
  selector: 'button[sneatMeetingRoomSwitch]',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    role: 'switch',
    '[attr.aria-checked]': 'on()',
    '[attr.aria-label]': 'label()',
  },
  template: `
    <span class="word">{{ on() ? onWord() : offWord() }}</span>
    <span class="track"><span class="knob"></span></span>
  `,
  styleUrl: './meeting-room-switch.component.scss',
})
export class MeetingRoomSwitchComponent {
  readonly on = input(false);
  readonly label = input('');
  readonly onWord = input('');
  readonly offWord = input('');
}
