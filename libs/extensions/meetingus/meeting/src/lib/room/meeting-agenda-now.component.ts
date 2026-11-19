import {
  ChangeDetectionStrategy,
  Component,
  input,
  output,
} from '@angular/core';

/**
 * The current step: on phones the summary (and who is next) that opens the list, on
 * wide screens the step in full (who, time left, a calm bar, who is next).
 * Internal to `<sneat-meeting-agenda>`, whose layout variables pick the form.
 */
@Component({
  selector: 'sneat-meeting-agenda-now',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[attr.data-open]': 'open() ? "" : null' },
  template: `
    <button
      type="button"
      class="summary"
      data-testid="agenda-summary"
      [attr.aria-expanded]="open()"
      [attr.aria-controls]="controls()"
      (click)="toggle.emit()"
    >
      <span class="txt">
        <span class="line" [class.mine]="mine()">{{ summary() }}</span>
        @if (sub()) {
          <!-- Folded, it still says who is next. -->
          <span class="subl" [class.soon]="soon()"> {{ sub() }}</span>
        }
      </span>
      <svg
        class="chev"
        viewBox="0 0 24 24"
        aria-hidden="true"
        focusable="false"
      >
        <path d="m6 9 6 6 6-6" />
      </svg>
      @if (clock()) {
        <span class="bar" aria-hidden="true"
          ><span [style.inline-size.%]="progress()"></span
        ></span>
      }
    </button>
    <div class="now" data-testid="agenda-now">
      <p class="head">
        <span class="who" [class.mine]="mine()">{{ headline() }}</span>
        @if (clock()) {
          <span class="clock" data-testid="agenda-clock">{{ clock() }}</span>
        }
      </p>
      @if (clock()) {
        <span class="bar" aria-hidden="true"
          ><span [style.inline-size.%]="progress()"></span
        ></span>
      }
      @if (sub()) {
        <p class="sub" [class.soon]="soon()">{{ sub() }}</p>
      }
    </div>
    @if (paused()) {
      <!-- Wide only: the sheet's summary already starts with "Paused". -->
      <p class="chip" data-testid="agenda-paused">{{ paused() }}</p>
    }
  `,
  styleUrl: './meeting-agenda-now.component.scss',
})
export class MeetingAgendaNowComponent {
  readonly summary = input('');
  readonly headline = input('');
  readonly clock = input('');
  /** Share of the step still to go, 0..100. */
  readonly progress = input(0);
  readonly sub = input('');
  readonly mine = input(false);
  readonly soon = input(false);
  readonly open = input(false);
  /** "Paused", while the clock is held. */
  readonly paused = input('');
  /** The id of the list the summary opens. */
  readonly controls = input('');
  // Kept as published (0.2.0); renaming it would break hosts binding (toggle).
  // eslint-disable-next-line @angular-eslint/no-output-native
  readonly toggle = output<void>();
}
