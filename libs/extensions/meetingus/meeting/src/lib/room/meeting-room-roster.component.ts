import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  afterNextRender,
  afterRenderEffect,
  inject,
  input,
  output,
  signal,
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
    '[class.more-below]': 'moreBelow()',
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
      (scroll)="measure()"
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
  /** There are more people below the visible part of the list: fade its foot. */
  protected readonly moreBelow = signal(false);

  constructor() {
    afterRenderEffect(() => {
      this.tiles();
      this.measure();
    });
    afterNextRender(() => {
      this.host
        .querySelector<HTMLElement>('sneat-meeting-room-people button')
        ?.focus();
    });
  }

  protected measure(): void {
    const list = this.host.querySelector('sneat-meeting-room-people');
    if (!list) return;
    this.moreBelow.set(
      list.scrollTop + list.clientHeight < list.scrollHeight - 1,
    );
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
