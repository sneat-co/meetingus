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
import { IMeetingRoomLabels } from './meeting-room-view';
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
    @if (!ownControls()) {
      <button
        type="button"
        [class.off]="!micOn()"
        data-testid="mic-toggle"
        (click)="micToggle.emit()"
      >
        <svg aria-hidden="true" focusable="false">
          <use [attr.href]="micOn() ? '#smr-mic' : '#smr-mic-off'" />
        </svg>
        <span class="label">{{
          micOn() ? labels().mute : labels().unmute
        }}</span>
      </button>
      <button
        type="button"
        [class.off]="!cameraOn()"
        data-testid="camera-toggle"
        (click)="cameraToggle.emit()"
      >
        <svg aria-hidden="true" focusable="false">
          <use [attr.href]="cameraOn() ? '#smr-cam' : '#smr-cam-off'" />
        </svg>
        <span class="label">{{
          cameraOn() ? labels().stopVideo : labels().startVideo
        }}</span>
      </button>
    }
    @if (hasDeviceChoice()) {
      <button
        type="button"
        class="settings"
        data-testid="settings"
        [class.open]="settingsOpen()"
        [attr.aria-expanded]="settingsOpen()"
        [attr.aria-controls]="panelId"
        (click)="toggleSettings()"
      >
        <svg aria-hidden="true" focusable="false">
          <use href="#smr-gear" />
        </svg>
        <span class="label">{{ labels().settings }}</span>
      </button>
    }
    <button
      type="button"
      class="exit"
      data-testid="exit"
      [disabled]="exiting()"
      (click)="exit.emit()"
    >
      <svg aria-hidden="true" focusable="false"><use href="#smr-leave" /></svg>
      <span class="label">{{
        exiting() ? labels().leaving : labels().exit
      }}</span>
    </button>
    @if (settingsOpen() && hasDeviceChoice()) {
      <sneat-meeting-room-settings
        [id]="panelId"
        [devices]="devices()"
        [labels]="labels()"
        (selected)="selectDevice.emit($event)"
      />
    }
  `,
  styleUrl: './meeting-room-controls.component.scss',
})
export class MeetingRoomControlsComponent {
  private readonly host =
    inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  readonly labels = input.required<IMeetingRoomLabels>();
  readonly micOn = input.required<boolean>();
  readonly cameraOn = input.required<boolean>();
  readonly devices = input<IMeetingMediaDevices>({
    cameras: [],
    microphones: [],
    speakers: [],
  });
  readonly ownControls = input(false);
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
