import { ChangeDetectionStrategy, Component, input } from '@angular/core';

/**
 * The setup check's "All set" line, a polite status that keeps its place
 * from the start (two lines high), so its words never move what is below;
 * a tick draws itself when they appear. Internal to the room.
 */
@Component({
  selector: 'p[sneatMeetingRoomCheckDone]',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { role: 'status' },
  template: `
    @if (text()) {
      <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24">
        <circle cx="12" cy="12" r="10" />
        <path d="m7.5 12.5 3 3 6-6.5" />
      </svg>
      <span>{{ text() }}</span>
    }
  `,
  styleUrl: './meeting-room-check-done.component.scss',
})
export class MeetingRoomCheckDoneComponent {
  /** Shown when set; '' keeps the line empty (and its height). */
  readonly text = input('');
}
