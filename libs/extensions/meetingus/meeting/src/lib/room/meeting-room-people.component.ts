import {
  ChangeDetectionStrategy,
  Component,
  input,
  output,
} from '@angular/core';
import { IMeetingTile } from './meeting-room-view';

/** One horizontal strip of the people in the room; internal to the room. */
@Component({
  selector: 'sneat-meeting-room-people',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ul [attr.aria-label]="label()">
      @for (tile of tiles(); track tile.alias) {
        <li>
          <button
            type="button"
            [class.speaking]="tile.isActiveSpeaker"
            [attr.aria-label]="tile.description"
            [attr.aria-pressed]="tile.pinned"
            [title]="tile.name"
            (click)="pin.emit(tile.alias)"
          >
            <span class="initials" aria-hidden="true">{{ tile.initials }}</span>
            <span class="name">{{ tile.name }}</span>
            @if (!tile.audioOn) {
              <svg class="icon flag" aria-hidden="true" focusable="false">
                <use href="#smr-mic-off" />
              </svg>
            }
            @if (!tile.videoOn) {
              <svg class="icon flag" aria-hidden="true" focusable="false">
                <use href="#smr-cam-off" />
              </svg>
            }
            @if (tile.pinned) {
              <svg class="icon flag pin" aria-hidden="true" focusable="false">
                <use href="#smr-pin" />
              </svg>
            }
          </button>
        </li>
      }
    </ul>
  `,
  styleUrl: './meeting-room-people.component.scss',
})
export class MeetingRoomPeopleComponent {
  readonly tiles = input.required<readonly IMeetingTile[]>();
  readonly label = input.required<string>();
  readonly pin = output<string>();
}
