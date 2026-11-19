import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  output,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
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
  /** A line under the button saying what it does; it describes the button. */
  readonly note?: string;
}

let nextNote = 0;

/** The row of buttons outside the call (Join, Try again, Back…); internal to the room. */
@Component({
  imports: [MeetingSpinnerComponent, NgTemplateOutlet],
  selector: 'sneat-meeting-room-actions',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[class.noted]': 'noted()' },
  template: `
    <ng-template #button let-b let-note="note">
      <button
        type="button"
        [class.primary]="b.primary"
        [attr.data-testid]="b.testId"
        [attr.data-kind]="b.kind"
        [attr.aria-busy]="b.busy ? 'true' : null"
        [attr.aria-expanded]="b.expanded ?? null"
        [attr.aria-describedby]="note ?? null"
        [disabled]="!!b.disabled"
        (click)="pressed.emit(b.kind)"
      >
        @if (b.busy) {
          <sneat-meeting-spinner />
        }
        {{ b.label }}
      </button>
    </ng-template>
    @for (b of buttons(); track b.kind) {
      @if (b.note) {
        <!-- The note stays with its button, under it, at every width. -->
        <span class="with-note">
          <ng-container
            *ngTemplateOutlet="button; context: { $implicit: b, note: noteId }"
          />
          <span class="hint" [id]="noteId" data-testid="button-note">{{
            b.note
          }}</span>
        </span>
      } @else {
        <ng-container *ngTemplateOutlet="button; context: { $implicit: b }" />
      }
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
  protected readonly noteId = `smr-note-${nextNote++}`;
  /** Some button carries a note: buttons line up at the top, not centred. */
  protected readonly noted = computed(() => this.buttons().some((b) => b.note));
}
