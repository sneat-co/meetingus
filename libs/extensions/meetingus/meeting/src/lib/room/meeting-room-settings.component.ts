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
    '[class.quiet]': 'quiet()',
  },
  template: `
    @for (g of groups(); track g.kind) {
      <label>
        @if (!only()) {
          {{ g.label }}
        }
        <select
          [attr.data-testid]="g.kind + '-select'"
          [attr.aria-label]="only() ? g.label : null"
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
   * Also list a kind with a single device (the setup check: it names the
   * microphone that will be used). Default: only where there is a choice.
   */
  readonly all = input(false);
  /** Only this kind's picker, its name said to screen readers only (it sits in its own row). */
  readonly only = input<MeetingDeviceKind | undefined>(undefined);
  /**
   * Pickers that recede (the setup check): a faint, blurred fill and a
   * fine line instead of a solid panel, a smaller chevron.
   */
  readonly quiet = input(false);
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
        x.items.length > (this.all() ? 0 : 1) &&
        (!this.only() || x.kind === this.only()),
    );
  });

  protected pick(kind: MeetingDeviceKind, event: Event): void {
    this.selected.emit({ kind, id: (event.target as HTMLSelectElement).value });
  }
}
