import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  afterRenderEffect,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { IMeetingTile } from './meeting-room-view';

/** The strip's inline padding: chips end this far inside its edge. */
const STRIP_PAD = 6;
/**
 * A chip shortened to fit keeps at least this many `em` of its name;
 * with less room it shows its initials only.
 */
const MIN_NAME_EM = 2.5;

const reducedMotion = () =>
  typeof matchMedia === 'function' &&
  matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * The people in the room: one horizontal strip (fading at the edge it
 * scrolls to, with a "+N" chip that opens the full list), or that full list.
 * A name is never cut by the strip's edge: the chip at the edge shortens its
 * name to end there (the full name stays in its title), or, with too little
 * room for a few letters, shows its initials only. Internal to the room.
 */
@Component({
  selector: 'sneat-meeting-room-people',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '[attr.data-layout]': 'layout()',
    '[class.ring]': 'speakingRing()',
  },
  template: `
    <ul
      #list
      [attr.aria-label]="label()"
      [class.fade-start]="fadeStart()"
      [class.fade-end]="fadeEnd()"
      (scroll)="measure()"
    >
      @for (tile of tiles(); track tile.alias) {
        <li [attr.data-alias]="tile.alias">
          <button
            type="button"
            [class.speaking]="tile.isActiveSpeaker"
            [attr.aria-label]="tile.description"
            [attr.aria-pressed]="tile.pinned"
            [title]="tile.name"
            (click)="pin.emit(tile.alias)"
          >
            @if (tile.initials) {
              <span class="initials" aria-hidden="true">{{
                tile.initials
              }}</span>
            }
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
    @if (layout() === 'strip' && hidden() > 0) {
      <button
        type="button"
        class="more"
        data-testid="people-more"
        [attr.aria-label]="moreLabel()"
        [attr.aria-expanded]="expanded()"
        [attr.aria-controls]="listId()"
        (click)="showAll.emit()"
      >
        +{{ hidden() }}
      </button>
    }
  `,
  styleUrl: './meeting-room-people.component.scss',
})
export class MeetingRoomPeopleComponent {
  readonly tiles = input.required<readonly IMeetingTile[]>();
  readonly label = input.required<string>();
  /** `strip`: one scrolling row; `list`: everyone, one per line. */
  readonly layout = input<'strip' | 'list'>('strip');
  /** Accessible name of the "+N" chip, given the total. */
  readonly moreLabel = input('');
  /** The full list the "+N" chip opens is showing. */
  readonly expanded = input(false);
  readonly listId = input<string | undefined>(undefined);
  readonly speakingRing = input(true);
  /** Chips slide to their new places when someone joins or leaves. */
  readonly animate = input(true);
  readonly pin = output<string>();
  readonly showAll = output<void>();

  /** People not (fully) in view in the strip. */
  protected readonly hidden = signal(0);
  protected readonly fadeStart = signal(false);
  protected readonly fadeEnd = signal(false);
  private readonly list = viewChild.required<ElementRef<HTMLElement>>('list');
  /** Where each chip was at the last measurement, for the slide. */
  private placed = new Map<string, number>();

  constructor() {
    const destroyRef = inject(DestroyRef);
    afterNextRender(() => {
      const ul = this.list().nativeElement;
      if (typeof ResizeObserver === 'undefined') return;
      const ro = new ResizeObserver(() => {
        this.fit();
        this.measure();
      });
      ro.observe(ul);
      destroyRef.onDestroy(() => ro.disconnect());
    });
    // After the people change: note the new places, then slide those who
    // stayed from their old places and fade in who came.
    afterRenderEffect(() => {
      this.tiles();
      const before = this.placed;
      this.fit();
      this.measure();
      this.slide(before);
    });
  }

  /**
   * Shortens the chip that runs past the strip's end so it ends at the edge,
   * when its name keeps a few letters, or else drops its name (initials
   * only), so no name is cut by the edge; the chips after it are then out
   * of view and counted by "+N". Positions are measured with the strip at
   * rest (scroll does not move `offsetLeft`), so a scroll never refits.
   */
  private fit(): void {
    const ul = this.list().nativeElement;
    const items = Array.from(ul.children) as HTMLElement[];
    for (const li of items) {
      li.style.removeProperty('--smr-chip-max');
      li.classList.remove('bare');
    }
    if (this.layout() !== 'strip') return;
    const edge = ul.clientWidth - STRIP_PAD;
    for (const li of items) {
      if (li.offsetLeft + li.offsetWidth <= edge + 0.5) continue;
      const name = li.querySelector<HTMLElement>('.name');
      const room = edge - li.offsetLeft;
      const rest = li.offsetWidth - (name?.offsetWidth ?? 0);
      const fontSize = name ? parseFloat(getComputedStyle(name).fontSize) : 0;
      if (name && room >= rest + MIN_NAME_EM * (fontSize || 16)) {
        li.style.setProperty('--smr-chip-max', `${Math.floor(room)}px`);
      } else if (room > 0) {
        li.classList.add('bare');
      }
      break;
    }
  }

  /**
   * Counts who is out of view and which edges fade; notes every chip's
   * place. Reads layout positions (`offsetLeft`), which a running slide's
   * transform does not change.
   */
  measure(): void {
    const ul = this.list().nativeElement;
    const view = ul.clientWidth;
    let hidden = 0;
    const placed = new Map<string, number>();
    for (const li of Array.from(ul.children) as HTMLElement[]) {
      placed.set(li.dataset['alias'] ?? '', li.offsetLeft);
      // A chip counts as shown while its middle is in view.
      const middle = li.offsetLeft - ul.scrollLeft + li.offsetWidth / 2;
      if (middle < 0 || middle > view) hidden++;
    }
    this.placed = placed;
    const strip = this.layout() === 'strip';
    this.hidden.set(strip ? hidden : 0);
    this.fadeStart.set(strip && ul.scrollLeft > 1);
    // The end fades only where a chip runs under it; a strip that ends
    // between chips (the last one shortened to fit) has "+N" to say more.
    const right = ul.scrollLeft + view;
    const cut = (Array.from(ul.children) as HTMLElement[]).some(
      (li) =>
        li.offsetLeft < right - 0.5 &&
        li.offsetLeft + li.offsetWidth > right + 0.5,
    );
    this.fadeEnd.set(strip && ul.scrollLeft + view < ul.scrollWidth - 1 && cut);
  }

  private slide(before: Map<string, number>): void {
    if (!before.size || !this.animate() || reducedMotion()) return;
    const ul = this.list().nativeElement;
    for (const li of Array.from(ul.children) as HTMLElement[]) {
      if (typeof li.animate !== 'function') return;
      const alias = li.dataset['alias'] ?? '';
      const was = before.get(alias);
      const now = this.placed.get(alias) ?? 0;
      if (was === undefined) {
        li.animate(
          [
            { opacity: 0, transform: 'scale(0.85)' },
            { opacity: 1, transform: 'none' },
          ],
          { duration: 260, easing: 'ease-out' },
        );
      } else if (Math.abs(was - now) > 0.5) {
        li.animate(
          [{ transform: `translateX(${was - now}px)` }, { transform: 'none' }],
          { duration: 260, easing: 'ease-out' },
        );
      }
    }
  }
}
