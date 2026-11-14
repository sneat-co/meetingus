import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import {
  IMeetingMediaDevices,
  MeetingDeviceKind,
} from './meeting-media-adapter';
import { IMeetingRoomLabelsResolved } from './meeting-room-view';
import { MeetingRoomSettingsComponent } from './meeting-room-settings.component';

let nextId = 0;

/**
 * The one row of Mute, Stop video, Settings and Exit, and the device panel
 * Settings opens (upward over the stage on wide screens, inline under the
 * row on phones; never over the row itself). Internal to the room.
 */
@Component({
  selector: 'sneat-meeting-room-controls',
  imports: [MeetingRoomSettingsComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '(keydown.escape)': 'closeSettings(true)',
    '(document:pointerdown)': 'outside($event)',
  },
  template: `
    @for (c of row(); track c.kind) {
      <button
        type="button"
        [class]="c.kind"
        [class.off]="c.off"
        [class.open]="c.kind === 'settings' && settingsOpen()"
        [class.has-short]="c.short !== c.full"
        [attr.data-testid]="c.testId"
        [attr.aria-label]="c.name"
        [attr.aria-expanded]="c.kind === 'settings' ? settingsOpen() : null"
        [attr.aria-controls]="c.kind === 'settings' ? panelId : null"
        [disabled]="c.kind === 'exit' && exiting()"
        (click)="press(c.kind)"
      >
        <svg aria-hidden="true" focusable="false">
          <use [attr.href]="c.icon" />
        </svg>
        <!-- One cell: the other state's words, unseen, keep the width. -->
        <span class="labels">
          <span class="label full">{{ c.full }}</span>
          @if (c.alt) {
            <span class="label full alt" aria-hidden="true">{{ c.alt }}</span>
          }
          @if (c.short !== c.full) {
            <!-- The tooltip only where the short word stands for the phrase. -->
            <span class="label short" aria-hidden="true" [title]="c.full">{{
              c.short
            }}</span>
          }
        </span>
      </button>
      <!-- The panel follows its button: Settings, the pickers, then Exit. -->
      @if (c.kind === 'settings' && settingsOpen()) {
        <sneat-meeting-room-settings
          [id]="panelId"
          [devices]="devices()"
          [labels]="labels()"
          (selected)="selectDevice.emit($event)"
        />
      }
    }
  `,
  styleUrl: './meeting-room-controls.component.scss',
})
export class MeetingRoomControlsComponent {
  private readonly host =
    inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  readonly labels = input.required<IMeetingRoomLabelsResolved>();
  readonly micOn = input.required<boolean>();
  readonly cameraOn = input.required<boolean>();
  readonly devices = input<IMeetingMediaDevices>({
    cameras: [],
    microphones: [],
    speakers: [],
  });
  readonly ownControls = input(false);
  /**
   * A cut-off device of a video-required call: no Mute and no Stop video
   * (Turn camera on, over the stage, is the way back), and Settings always,
   * to pick a working camera.
   */
  readonly cutOff = input(false);
  readonly exiting = input(false);
  readonly micToggle = output<void>();
  readonly cameraToggle = output<void>();
  readonly exit = output<void>();
  readonly selectDevice = output<{ kind: MeetingDeviceKind; id: string }>();

  protected readonly settingsOpen = signal(false);
  /** Unique per instance, so two rooms on a page never share an id. */
  protected readonly panelId = `smr-settings-${nextId++}`;
  /** Settings is offered only when there is something to choose. */
  protected readonly hasDeviceChoice = computed(() => {
    const d = this.devices();
    return (
      d.cameras.length > 1 || d.microphones.length > 1 || d.speakers.length > 1
    );
  });

  private readonly injector = inject(Injector);

  /**
   * The buttons of the row. On phones the short word shows (when the set has
   * one), with the full action phrase as its tooltip; the phrase is also the
   * name, which keeps the short word when it is not part of the phrase, so
   * what is seen can be said (voice control). `alt`: the words of the other
   * state, which size the button so a toggle never moves the row.
   */
  protected readonly row = computed(() => {
    const l = this.labels();
    const mic = this.micOn();
    const cam = this.cameraOn();
    const exiting = this.exiting();
    const button = (
      kind: string,
      testId: string,
      icon: string,
      full: string,
      short: string,
      alt: string,
      off = false,
    ) => ({
      kind,
      testId,
      icon,
      full,
      short,
      alt,
      off,
      name:
        short === full
          ? null
          : full
                .toLocaleLowerCase(l.lang)
                .includes(short.toLocaleLowerCase(l.lang))
            ? full
            : `${short}, ${full}`,
    });
    const list = [];
    if (!this.ownControls() && !this.cutOff()) {
      list.push(
        mic
          ? button(
              'mic',
              'mic-toggle',
              '#smr-mic',
              l.mute,
              l.muteShort,
              l.unmute,
            )
          : button(
              'mic',
              'mic-toggle',
              '#smr-mic-off',
              l.unmute,
              l.unmuteShort,
              l.mute,
              true,
            ),
        cam
          ? button(
              'camera',
              'camera-toggle',
              '#smr-cam',
              l.stopVideo,
              l.stopVideoShort,
              l.startVideo,
            )
          : button(
              'camera',
              'camera-toggle',
              '#smr-cam-off',
              l.startVideo,
              l.startVideoShort,
              l.stopVideo,
              true,
            ),
      );
    }
    if (this.hasDeviceChoice() || this.cutOff()) {
      list.push(
        button(
          'settings',
          'settings',
          '#smr-gear',
          l.settings,
          l.settingsShort,
          '',
        ),
      );
    }
    list.push(
      exiting
        ? button('exit', 'exit', '#smr-leave', l.leaving, l.leaving, l.exit)
        : button('exit', 'exit', '#smr-leave', l.exit, l.exitShort, l.leaving),
    );
    return list;
  });

  protected press(kind: string): void {
    switch (kind) {
      case 'mic':
        return this.micToggle.emit();
      case 'camera':
        return this.cameraToggle.emit();
      case 'settings':
        return this.toggleSettings();
      default:
        return this.exit.emit();
    }
  }

  protected toggleSettings(): void {
    this.settingsOpen.update((open) => !open);
    if (!this.settingsOpen()) return;
    // On a phone the panel opens under the row: bring it into view.
    afterNextRender(
      () => {
        const panel = this.host.querySelector('sneat-meeting-room-settings');
        if (typeof panel?.scrollIntoView !== 'function') return;
        const reduce =
          typeof matchMedia === 'function' &&
          matchMedia('(prefers-reduced-motion: reduce)').matches;
        panel.scrollIntoView({
          block: 'nearest',
          behavior: reduce ? 'auto' : 'smooth',
        });
      },
      { injector: this.injector },
    );
  }

  /** A tap or click anywhere outside the row and its panel closes Settings. */
  protected outside(event: Event): void {
    if (this.settingsOpen() && !this.host.contains(event.target as Node)) {
      this.closeSettings(false);
    }
  }

  /** Escape closes the panel and gives the keyboard back to Settings. */
  protected closeSettings(refocus: boolean): void {
    if (!this.settingsOpen()) return;
    this.settingsOpen.set(false);
    if (refocus) {
      this.host.querySelector<HTMLElement>('[data-testid="settings"]')?.focus();
    }
  }
}
