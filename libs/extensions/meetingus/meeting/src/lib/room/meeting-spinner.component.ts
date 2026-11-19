import { ChangeDetectionStrategy, Component, input } from '@angular/core';

/**
 * The one busy mark of the room and its pieces (a button that waits,
 * "Joining…"); decorative, so hidden from assistive tech. Size it with
 * `--sms-size` (default 16 px, `big` 32 px).
 */
@Component({
  selector: 'sneat-meeting-spinner',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { 'aria-hidden': 'true', '[class.big]': 'big()' },
  template: '',
  styleUrl: './meeting-spinner.component.scss',
})
export class MeetingSpinnerComponent {
  readonly big = input(false);
}
