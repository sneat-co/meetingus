import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  output,
} from '@angular/core';
import {
  IMeetingMediaDevice,
  IMeetingMediaDevices,
  MeetingDeviceKind,
} from './meeting-media-adapter';
import { IMeetingRoomLabels } from './meeting-room-view';

/** The device pickers that the Settings control opens; internal to the room. */
@Component({
  selector: 'sneat-meeting-room-settings',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    role: 'group',
    '[attr.aria-label]': 'labels().settings',
  },
  template: `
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
  `,
  styleUrl: './meeting-room-settings.component.scss',
})
export class MeetingRoomSettingsComponent {
  readonly devices = input.required<IMeetingMediaDevices>();
  readonly labels = input.required<IMeetingRoomLabels>();
  /**
   * Also lists a single camera: a cut-off device's Settings shows the
   * camera it has, never an empty panel. Other kinds still need a choice.
   */
  readonly withSingle = input(false);
  readonly selected = output<{ kind: MeetingDeviceKind; id: string }>();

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
    ].filter(
      (x) =>
        x.items.length > 1 ||
        (this.withSingle() && x.kind === 'camera' && x.items.length > 0),
    );
  });

  protected pick(kind: MeetingDeviceKind, event: Event): void {
    this.selected.emit({ kind, id: (event.target as HTMLSelectElement).value });
  }
}
