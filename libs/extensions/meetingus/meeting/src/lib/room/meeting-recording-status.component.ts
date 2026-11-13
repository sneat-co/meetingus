import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  output,
} from '@angular/core';
import {
  IMeetingConsentContext,
  IMeetingConsentLabels,
  IMeetingConsentState,
  consentControl,
  consentMineText,
  consentStatusText,
  consentText,
} from './meeting-consent';
import { MeetingSpinnerComponent } from './meeting-spinner.component';

/**
 * The recording line of the call: where recording stands in one sentence
 * (counts only, never who), the viewer's own answer with "Change my
 * answer", and Start / Stop recording when the host says the viewer may.
 * It draws no indicator of its own and says nothing aloud: the room's
 * recording pill and live region speak for the same state (give the room
 * `meetingConsentRecording(state, labels)`), so there is one source of
 * truth. Put it with the agenda, beside the video or under the controls.
 */
@Component({
  imports: [MeetingSpinnerComponent],
  selector: 'sneat-meeting-recording-status',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '[attr.lang]': 'labels().lang',
    '[attr.hidden]': 'empty() ? "" : null',
    '[attr.data-recording]': 'state().recording',
  },
  template: `
    @if (status()) {
      <!-- No dot of its own: the room's pill is the one indicator. -->
      <p class="status" data-testid="recording-line">{{ status() }}</p>
    }
    @if (mine()) {
      <p class="mine">
        <span data-testid="recording-mine">{{ mine() }}</span>
        <button
          type="button"
          class="link"
          data-testid="consent-change"
          (click)="changeAnswer.emit()"
        >
          {{ labels().changeAnswer }}
        </button>
      </p>
    }
    @if (withdrawnNote()) {
      <p class="note" data-testid="withdrawn-note">{{ withdrawnNote() }}</p>
    }
    @if (control(); as c) {
      <button
        type="button"
        class="control"
        [class.stop]="c === 'stop'"
        data-testid="recording-control"
        [attr.data-control]="c"
        [attr.aria-busy]="c === 'stopping' || c === 'starting' ? 'true' : null"
        [disabled]="c === 'stopping' || c === 'starting'"
        (click)="c === 'stop' ? stopRecording.emit() : startRecording.emit()"
      >
        @if (c === 'stopping' || c === 'starting') {
          <sneat-meeting-spinner />
        }
        {{
          c === 'stop'
            ? labels().stopRecording
            : c === 'start'
              ? labels().startRecording
              : c === 'starting'
                ? labels().starting
                : labels().stopping
        }}
      </button>
    }
  `,
  styleUrl: './meeting-recording-status.component.scss',
})
export class MeetingRecordingStatusComponent {
  readonly state = input.required<IMeetingConsentState>();
  readonly labels = input.required<IMeetingConsentLabels>();
  readonly context = input<IMeetingConsentContext>({ moderators: '' });
  /** "Change my answer": open the prompt (`[(changing)]` of `<sneat-meeting-consent>`). */
  readonly changeAnswer = output<void>();
  readonly startRecording = output<void>();
  readonly stopRecording = output<void>();

  protected readonly control = computed(() => consentControl(this.state()));
  /** Left out while the button itself says "Stopping…" or "Starting…". */
  protected readonly status = computed(() => {
    const c = this.control();
    return c === 'stopping' || c === 'starting'
      ? ''
      : consentStatusText(this.state(), this.labels());
  });
  protected readonly mine = computed(() =>
    consentMineText(this.state(), this.labels()),
  );
  protected readonly withdrawnNote = computed(() => {
    const s = this.state();
    return s.mine === 'withdrawn' && s.request
      ? this.labels().withdrawnNote(consentText(s.request, this.context()))
      : '';
  });
  protected readonly empty = computed(
    () => !this.status() && !this.mine() && !this.control(),
  );
}
