import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  LOCALE_ID,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  model,
  output,
  signal,
  untracked,
} from '@angular/core';
import {
  IMeetingConsentAnswer,
  IMeetingConsentChoice,
  IMeetingConsentContext,
  IMeetingConsentLabels,
  IMeetingConsentState,
  IMeetingConsentWithdrawal,
  consentChoiceResult,
  consentPrompt,
  consentText,
} from './meeting-consent';

let nextId = 0;

/**
 * The recording-consent prompt: a dialog-like region (not a browser modal)
 * that asks the viewer whether a series of calls, or one call, may be
 * recorded. Nothing is pre-selected and nothing answers for the person:
 * joining, Escape, a tap elsewhere or time passing never do. It stays until
 * a choice is pressed. Project it into the room with `roomConsent`: it sits
 * in the invitation before joining and over the stage in the call, the same
 * element, so joining never dismisses it. All its words come from the
 * label set; the disclosure goes back unchanged with the answer.
 */
@Component({
  selector: 'sneat-meeting-consent',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '[attr.lang]': 'labels().lang',
    '[attr.hidden]': 'prompt() ? null : ""',
    '(keydown.escape)': 'escape()',
  },
  template: `
    @if (prompt(); as p) {
      <section
        role="dialog"
        data-testid="consent"
        [attr.data-mode]="p.mode"
        [attr.aria-labelledby]="id + '-t'"
        [attr.aria-describedby]="id + '-b'"
      >
        @if (labels().draftNotice) {
          <p class="draft">{{ labels().draftNotice }}</p>
        }
        <h2 [id]="id + '-t'" tabindex="-1">{{ p.title }}</h2>
        <p class="body" [id]="id + '-b'">{{ p.body }}</p>
        @if (p.points.length) {
          <ul>
            @for (point of p.points; track $index) {
              <li>{{ point }}</li>
            }
          </ul>
        }
        <div
          class="choices"
          role="group"
          [attr.aria-label]="labels().answersLabel"
        >
          @for (c of p.choices; track c.id) {
            <button
              type="button"
              [attr.data-testid]="'consent-' + c.id"
              [attr.aria-describedby]="c.note ? id + '-' + c.id : null"
              [attr.aria-busy]="busy() === c.id ? 'true' : null"
              [disabled]="!!busy()"
              (click)="choose(c)"
            >
              <span class="c">{{ c.label }}</span>
              @if (c.note) {
                <span class="n" [id]="id + '-' + c.id">{{ c.note }}</span>
              }
            </button>
          }
          @if (p.keep) {
            <button
              type="button"
              class="keep"
              data-testid="consent-keep"
              (click)="close()"
            >
              {{ labels().keepAnswer }}
            </button>
          }
        </div>
        @if (p.mode === 'ask') {
          <p class="small">
            {{ p.reassurance }}
            <button
              type="button"
              class="link"
              data-testid="consent-privacy"
              (click)="privacy.emit()"
            >
              {{ labels().privacyNotice }}</button
            >.
          </p>
        }
      </section>
    }
  `,
  styleUrl: './meeting-consent.component.scss',
})
export class MeetingConsentComponent {
  readonly state = input.required<IMeetingConsentState>();
  readonly labels = input.required<IMeetingConsentLabels>();
  /** The product's facts the wording needs (moderators, operator, group). */
  readonly context = input<IMeetingConsentContext>({ moderators: '' });
  /** The viewer asked to change their answer (two-way; "Change my answer" sets it). */
  readonly changing = model(false);
  readonly timeZone = input<string | undefined>(undefined);
  readonly locale = input<string | undefined>(undefined);
  readonly hourCycle = input<'h12' | 'h23' | undefined>(undefined);
  /** A "yes" or a "no" to the request, with its disclosure as it came. */
  readonly answered = output<IMeetingConsentAnswer>();
  /** A "yes" taken back: the host stops recording at once; the person stays. */
  readonly withdrawn = output<IMeetingConsentWithdrawal>();
  /** "See the Privacy Notice" was pressed. */
  readonly privacy = output<void>();

  protected readonly id = `smc-${nextId++}`;
  private readonly host =
    inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly injector = inject(Injector);
  private readonly localeId = inject(LOCALE_ID);
  protected readonly busy = signal<string | undefined>(undefined);
  /** Where the keyboard was before the prompt took it. */
  private returnTo: HTMLElement | undefined;

  protected readonly prompt = computed(() => {
    const s = this.state();
    if (!s.request) return undefined;
    const t = consentText(s.request, this.context(), {
      timeZone: this.timeZone(),
      locale: this.locale() ?? this.labels().lang ?? this.localeId,
      hourCycle: this.hourCycle(),
    });
    return consentPrompt(s, this.changing(), this.labels(), t);
  });

  constructor() {
    let busyTimer: ReturnType<typeof setTimeout> | undefined;
    inject(DestroyRef).onDestroy(() => clearTimeout(busyTimer));
    // A newer state answers the press (or not): give the buttons back.
    effect(() => {
      this.state();
      untracked(() => this.busy.set(undefined));
    });
    effect(() => {
      if (this.busy()) {
        clearTimeout(busyTimer);
        busyTimer = setTimeout(() => this.busy.set(undefined), 10000);
      }
    });
    // Focus: into the prompt when the person asked for it, or when nothing
    // else had the keyboard; back where it was when it goes.
    let shown: string | undefined;
    effect(() => {
      const p = this.prompt();
      const key = p ? `${p.mode}|${p.title}` : undefined;
      if (key === shown) return;
      const was = shown;
      shown = key;
      const asked = untracked(() => this.changing());
      afterNextRender(
        () => {
          const doc = this.host.ownerDocument;
          const active = doc.activeElement as HTMLElement | null;
          const idle = !active || active === doc.body;
          if (key) {
            if (!asked && !idle && !this.host.contains(active)) return;
            if (!this.host.contains(active)) {
              this.returnTo = idle ? undefined : (active ?? undefined);
            }
            this.host.querySelector<HTMLElement>('h2')?.focus();
          } else if (was && (idle || this.host.contains(active))) {
            this.giveBack();
          }
        },
        { injector: this.injector },
      );
    });
  }

  protected choose(c: IMeetingConsentChoice): void {
    const request = this.state().request;
    if (!request || this.busy()) return;
    this.busy.set(c.id);
    const result = consentChoiceResult(request, c.id);
    if ('withdrawn' in result) this.withdrawn.emit(result.withdrawn);
    else this.answered.emit(result.answered);
    if (this.changing()) this.changing.set(false);
  }

  /** "Keep my answer" closes the change without sending anything. */
  protected close(): void {
    this.changing.set(false);
  }

  /** Escape never answers. In a change it keeps the answer, like "Keep my answer". */
  protected escape(): void {
    if (this.prompt()?.mode === 'change') this.close();
  }

  private giveBack(): void {
    const target = this.returnTo;
    this.returnTo = undefined;
    if (target?.isConnected) return target.focus();
    // Else the room's main control: the microphone in the call, the entry before.
    this.host
      .closest('sneat-meeting-room')
      ?.querySelector<HTMLElement>(
        '[data-testid="mic-toggle"], [data-testid="exit"], [data-testid="entry"]',
      )
      ?.focus();
  }
}
