import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import {
  IMeetingMediaDevice,
  IMeetingMediaDevices,
  MeetingDeviceKind,
} from './meeting-media-adapter';
import { IMeetingRoomLabels } from './meeting-room-view';

let nextId = 0;

/** The Settings button and the device pickers behind it; internal to the room. */
@Component({
  selector: 'sneat-meeting-room-settings',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '(keydown.escape)': 'close()',
    '(document:pointerdown)': 'outside($event)',
  },
  template: `
    <button
      type="button"
      class="toggle"
      data-testid="settings"
      [attr.aria-expanded]="open()"
      [attr.aria-controls]="panelId"
      (click)="open.set(!open())"
    >
      <svg class="icon" aria-hidden="true" focusable="false">
        <use href="#smr-gear" />
      </svg>
      {{ labels().settings }}
    </button>
    @if (open()) {
      <div
        [id]="panelId"
        class="panel"
        role="group"
        [attr.aria-label]="labels().settings"
      >
        @for (g of groups(); track g.kind) {
          <label>
            {{ g.label }}
            <select
              [attr.data-testid]="g.kind + '-select'"
              (change)="pick(g.kind, $event)"
            >
              @for (d of g.items; track d.id) {
                <option [value]="d.id" [selected]="d.id === g.selected">
                  {{ d.label }}
                </option>
              }
            </select>
          </label>
        }
      </div>
    }
  `,
  styleUrl: './meeting-room-settings.component.scss',
})
export class MeetingRoomSettingsComponent {
  private readonly host =
    inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  readonly devices = input.required<IMeetingMediaDevices>();
  readonly labels = input.required<IMeetingRoomLabels>();
  readonly selected = output<{ kind: MeetingDeviceKind; id: string }>();
  protected readonly open = signal(false);
  /** Unique per instance, so two rooms on a page never share an id. */
  protected readonly panelId = `smr-settings-${nextId++}`;

  protected readonly groups = computed(() => {
    const d = this.devices();
    const l = this.labels();
    const g = (
      kind: MeetingDeviceKind,
      label: string,
      items: readonly IMeetingMediaDevice[],
      selected?: string,
    ) => ({ kind, label, items, selected });
    return [
      g('camera', l.camera, d.cameras, d.selectedCameraId),
      g('microphone', l.microphone, d.microphones, d.selectedMicrophoneId),
      g('speaker', l.speakers, d.speakers, d.selectedSpeakerId),
    ].filter((x) => x.items.length > 1);
  });

  protected pick(kind: MeetingDeviceKind, event: Event): void {
    this.selected.emit({ kind, id: (event.target as HTMLSelectElement).value });
  }

  /** A tap or click anywhere outside the room's settings closes them. */
  protected outside(event: Event): void {
    if (this.open() && !this.host.contains(event.target as Node)) {
      this.open.set(false);
    }
  }

  protected close(): void {
    if (!this.open()) return;
    this.open.set(false);
    this.host.querySelector<HTMLElement>('.toggle')?.focus();
  }
}
