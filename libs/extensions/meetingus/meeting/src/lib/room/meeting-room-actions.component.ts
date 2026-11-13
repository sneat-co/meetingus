import {
  ChangeDetectionStrategy,
  Component,
  input,
  output,
} from '@angular/core';
import { MeetingSpinnerComponent } from './meeting-spinner.component';

/** One button of the invitation or the ended notice; internal to the room. */
export interface IMeetingRoomButton {
  readonly kind: string;
  readonly label: string;
  readonly testId: string;
  readonly primary: boolean;
  readonly disabled?: boolean;
  readonly busy?: boolean;
  /** Toggle buttons say whether what they control is showing. */
  readonly expanded?: boolean;
}

/** The row of buttons outside the call (Join, Try again, Back…); internal to the room. */
@Component({
  imports: [MeetingSpinnerComponent],
  selector: 'sneat-meeting-room-actions',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @for (b of buttons(); track b.kind) {
      <button
        type="button"
        [class.primary]="b.primary"
        [attr.data-testid]="b.testId"
        [attr.data-kind]="b.kind"
        [attr.aria-busy]="b.busy ? 'true' : null"
        [attr.aria-expanded]="b.expanded ?? null"
        [disabled]="!!b.disabled"
        (click)="pressed.emit(b.kind)"
      >
        @if (b.busy) {
          <sneat-meeting-spinner />
        }
        {{ b.label }}
      </button>
      <!-- The countdown sits right by the button it is about. -->
      @if ($first && hint()) {
        <span class="hint" data-testid="hint">{{ hint() }}</span>
      }
    }
  `,
  styleUrl: './meeting-room-actions.component.scss',
})
export class MeetingRoomActionsComponent {
  readonly buttons = input.required<readonly IMeetingRoomButton[]>();
  readonly hint = input<string | undefined>(undefined);
  readonly pressed = output<string>();
}
