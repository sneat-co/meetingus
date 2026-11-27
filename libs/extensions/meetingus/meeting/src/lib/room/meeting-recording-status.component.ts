import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  output,
} from '@angular/core';
import {
  IMeetingConsentLabels,
  IMeetingConsentState,
  consentControl,
  consentMineText,
  consentProblem,
  consentSaidNo,
  consentStatusText,
  consentText,
} from './meeting-consent';
import { MeetingSpinnerComponent } from './meeting-spinner.component';

/**
 * The recording line of the call: where recording stands in one sentence
 * (never who, never how many), the viewer's own answer with a "Change my
 * answer" button as easy to reach as the answer was, and Start / Stop
 * recording when the host says the viewer may. It draws no indicator of its
 * own and says nothing aloud: the room's recording pill and live region
 * speak for the same state (give the room `meetingConsentRecording(state,
 * labels)`), so there is one source of truth. Put it with the agenda,
 * beside the video or under the controls.
 */
@Component({
  imports: [MeetingSpinnerComponent],
  selector: 'sneat-meeting-recording-status',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '[attr.lang]': 'labels().locale',
    '[attr.hidden]': 'empty() ? "" : null',
    '[attr.data-recording]': 'state().recording',
  },
  template: `
    @if (status()) {
      <!-- No dot of its own: the room's pill is the one indicator. -->
      <p
        class="status"
        [class.calm]="calm()"
        [attr.data-tone]="calm() ? 'calm' : null"
        data-testid="recording-line"
      >
        {{ status() }}
      </p>
    }
    @if (mine()) {
      <div class="mine">
        <span data-testid="recording-mine">{{ mine() }}</span>
        <button
          type="button"
          class="btn"
          data-testid="consent-change"
          (click)="changeAnswer.emit()"
        >
          {{ labels().changeAnswer }}
        </button>
      </div>
    }
    @if (withdrawnNote(); as n) {
      <p class="note" data-testid="withdrawn-note">
        {{ n.before }}<a [href]="'mailto:' + n.email">{{ n.email }}</a
        >{{ n.after }}
      </p>
    }
    @if (control(); as c) {
      <button
        type="button"
        class="btn"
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
  /** "You said no.": a settled answer, nothing pending, so not bold. */
  protected readonly calm = computed(() => consentSaidNo(this.state()));
  protected readonly mine = computed(() =>
    consentMineText(this.state(), this.labels()),
  );
  /** After a series withdrawal only; the privacy address is a mail link. */
  protected readonly withdrawnNote = computed(() => {
    const s = this.state();
    const r = s.request;
    if (s.mine !== 'withdrawn' || !r || consentProblem(r, this.labels())) {
      return undefined;
    }
    const t = consentText(r);
    const text = this.labels().withdrawnNote(t);
    const at = text.lastIndexOf(t.privacyEmail);
    return at < 0
      ? { before: text, email: t.privacyEmail, after: '' }
      : {
          before: text.slice(0, at),
          email: t.privacyEmail,
          after: text.slice(at + t.privacyEmail.length),
        };
  });
  protected readonly empty = computed(
    () => !this.status() && !this.mine() && !this.control(),
  );
}
