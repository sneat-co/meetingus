import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  afterNextRender,
  inject,
  input,
  output,
} from '@angular/core';
import { IMeetingTile } from './meeting-room-view';
import { MeetingRoomPeopleComponent } from './meeting-room-people.component';

/**
 * Everyone in the room, as a list over the stage (opened by the "+N" chip).
 * Non-modal: focus moves into it, Escape or a tap outside closes it. Internal
 * to the room.
 */
@Component({
  selector: 'sneat-meeting-room-roster',
  imports: [MeetingRoomPeopleComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    role: 'group',
    '[attr.aria-label]': 'label()',
    'data-testid': 'roster',
    '(keydown.escape)': 'closed.emit(true)',
    '(document:pointerdown)': 'outside($event)',
  },
  template: `
    <div class="head">
      <h2 aria-hidden="true">{{ label() }} · {{ tiles().length }}</h2>
      <button
        type="button"
        class="close"
        data-testid="roster-close"
        [attr.aria-label]="closeLabel()"
        (click)="closed.emit(true)"
      >
        <svg aria-hidden="true" focusable="false">
          <use href="#smr-close" />
        </svg>
      </button>
    </div>
    <sneat-meeting-room-people
      layout="list"
      [tiles]="tiles()"
      [label]="label()"
      [speakingRing]="speakingRing()"
      [animate]="false"
      (pin)="pin.emit($event)"
    />
  `,
  styleUrl: './meeting-room-roster.component.scss',
})
export class MeetingRoomRosterComponent {
  private readonly host =
    inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  readonly tiles = input.required<readonly IMeetingTile[]>();
  readonly label = input.required<string>();
  readonly closeLabel = input.required<string>();
  readonly speakingRing = input(true);
  readonly pin = output<string>();
  /** `true`: give the keyboard back to the chip that opened the list. */
  readonly closed = output<boolean>();

  constructor() {
    afterNextRender(() => {
      this.host
        .querySelector<HTMLElement>('sneat-meeting-room-people button')
        ?.focus();
    });
  }

  /** A tap outside closes the list; the chip that toggles it handles itself. */
  protected outside(event: Event): void {
    const target = event.target as Element | null;
    if (
      target &&
      !this.host.contains(target) &&
      !target.closest?.('[data-testid="people-more"]')
    ) {
      this.closed.emit(false);
    }
  }
}
