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
  isDevMode,
  model,
  output,
  signal,
  untracked,
} from '@angular/core';
import {
  IMeetingConsentAnswer,
  IMeetingConsentChoice,
  IMeetingConsentDisclosureRef,
  IMeetingConsentLabels,
  IMeetingConsentRequest,
  IMeetingConsentState,
  IMeetingConsentWithdrawal,
  consentChoiceResult,
  consentDisclosureRef,
  consentFactsProblem,
  consentProblem,
  consentPrompt,
  consentText,
} from './meeting-consent';

let nextId = 0;

/** What a request is: a new one resets "Decide later" and the busy press. */
function requestKey(r: IMeetingConsentRequest | undefined): string {
  return r
    ? `${r.requestId ?? ''}|${r.scope}|${r.occurrenceId}|${r.disclosure.hash}`
    : '';
}

/**
 * The recording-consent prompt: a dialog-like region (not a browser modal)
 * that asks the viewer whether a series of calls, or one call, may be
 * recorded. Nothing is pre-selected and nothing answers for the person:
 * joining, Escape, a tap elsewhere or time passing never do. "Decide later"
 * (equal weight) puts it away without answering, which counts as not agreed;
 * a small "Recording request · Answer" chip brings it back.
 *
 * It renders a request only when its label set is the wording the
 * disclosure names (`wordingId`, `locale`) and the disclosure carries every
 * fact; otherwise it says so, offers no answer and emits `wordingMismatch`.
 *
 * Project it into the room with `roomConsent`: a section of the invitation
 * before joining; in the call a panel over the lower part of the video
 * (wide) or a section under the controls (phones). The same element
 * throughout, so joining never dismisses it.
 */
@Component({
  selector: 'sneat-meeting-consent',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '[attr.lang]': 'labels().locale',
    '[attr.hidden]': 'shown() ? null : ""',
    '[attr.data-shows]': 'shown()',
    '(keydown.escape)': 'escape()',
  },
  template: `
    @switch (shown()) {
      @case ('problem') {
        <p class="problem" role="status" data-testid="consent-problem">
          {{ labels().wordingMismatch }}
        </p>
      }
      @case ('chip') {
        <button
          type="button"
          class="chip"
          data-testid="consent-reopen"
          (click)="deferred.set(false)"
        >
          <span class="dot" aria-hidden="true"></span>
          {{ labels().deferredChip }} ·
          <span class="a">{{ labels().deferredAnswer }}</span>
        </button>
      }
      @case ('prompt') {
        @if (prompt(); as p) {
          <section
            role="dialog"
            data-testid="consent"
            [attr.data-mode]="p.mode"
            [attr.aria-labelledby]="id + '-t'"
            [attr.aria-describedby]="
              (labels().draftNotice ? id + '-d ' : '') + id + '-b'
            "
          >
            <div class="text" data-testid="consent-text">
              @if (labels().draftNotice) {
                <p class="draft" [id]="id + '-d'">
                  {{ labels().draftNotice }}
                </p>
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
            </div>
            <div class="foot">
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
                <button
                  type="button"
                  [attr.data-testid]="
                    p.mode === 'ask' ? 'consent-later' : 'consent-keep'
                  "
                  [disabled]="!!busy()"
                  (click)="p.mode === 'ask' ? later() : close()"
                >
                  <span class="c">{{
                    p.mode === 'ask'
                      ? labels().decideLater
                      : labels().keepAnswer
                  }}</span>
                </button>
              </div>
              <p class="small">
                @if (p.reassurance) {
                  {{ p.reassurance }}
                }
                <button
                  type="button"
                  class="link"
                  data-testid="consent-privacy"
                  (click)="privacy.emit()"
                >
                  {{ labels().privacyNotice }}
                </button>
              </p>
            </div>
          </section>
        }
      }
    }
  `,
  styleUrl: './meeting-consent.component.scss',
})
export class MeetingConsentComponent {
  readonly state = input.required<IMeetingConsentState>();
  /** The set for the disclosure's wording (see `consentLabelsFor`). */
  readonly labels = input.required<IMeetingConsentLabels>();
  /** The viewer is in the call (a change then says "You stay in the call"). */
  readonly inCall = input(false);
  /** The viewer asked to change their answer (two-way; "Change my answer" and the pill set it). */
  readonly changing = model(false);
  /** "Decide later" was pressed: only the chip shows (two-way, so the host may keep it). */
  readonly deferred = model(false);
  readonly timeZone = input<string | undefined>(undefined);
  readonly locale = input<string | undefined>(undefined);
  /** `h23` "19:00" or `h12` "7:00 PM"; left out, the locale decides. */
  readonly hourCycle = input<'h12' | 'h23' | undefined>(undefined);
  /** A "yes" or a "no" to the request, with the wording's identity as it came. */
  readonly answered = output<IMeetingConsentAnswer>();
  /** A "yes" taken back: the host stops recording at once; the person stays. */
  readonly withdrawn = output<IMeetingConsentWithdrawal>();
  /** "See the Privacy Notice" was pressed. */
  readonly privacy = output<void>();
  /** The request names a wording this label set is not: nothing was shown or answered. */
  readonly wordingMismatch = output<{
    readonly disclosure: IMeetingConsentDisclosureRef;
    readonly labels: { readonly wordingId: string; readonly locale: string };
  }>();

  protected readonly id = `smc-${nextId++}`;
  private readonly host =
    inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly injector = inject(Injector);
  private readonly localeId = inject(LOCALE_ID);
  protected readonly busy = signal<string | undefined>(undefined);
  /** Where the keyboard was before the prompt took it. */
  private returnTo: HTMLElement | undefined;

  private readonly problem = computed(() => {
    const r = this.state().request;
    return r ? consentProblem(r, this.labels()) : undefined;
  });

  protected readonly prompt = computed(() => {
    const s = this.state();
    if (!s.request || this.problem()) return undefined;
    const t = consentText(s.request, {
      timeZone: this.timeZone(),
      locale: this.locale() ?? this.labels().locale ?? this.localeId,
      hourCycle: this.hourCycle(),
    });
    return consentPrompt(s, this.changing(), this.labels(), t, this.inCall());
  });

  /** What the element shows: the problem, the prompt, its chip, or nothing. */
  protected readonly shown = computed(() => {
    const s = this.state();
    if (!s.request) return undefined;
    if (this.problem())
      return (s.mine ?? 'needed') === 'needed' ? 'problem' : undefined;
    const p = this.prompt();
    if (!p) return undefined;
    return p.mode === 'ask' && this.deferred() ? 'chip' : 'prompt';
  });

  constructor() {
    let busyTimer: ReturnType<typeof setTimeout> | undefined;
    inject(DestroyRef).onDestroy(() => clearTimeout(busyTimer));
    // The buttons stay disabled until the server's answer arrives: the
    // person's own answer changes, or the request does. Anything else (the
    // recording state, someone else's answer) leaves them disabled. A
    // 15 s guard gives them back if no answer ever comes.
    // The first request is the one the host's `deferred` already speaks of.
    let last: string | undefined;
    effect(() => {
      const s = this.state();
      const key = `${requestKey(s.request)}#${s.mine ?? 'needed'}`;
      if (key === last) return;
      const newRequest =
        last !== undefined && last.split('#')[0] !== key.split('#')[0];
      last = key;
      untracked(() => {
        this.busy.set(undefined);
        if (newRequest) this.deferred.set(false);
      });
    });
    effect(() => {
      clearTimeout(busyTimer);
      if (this.busy()) {
        busyTimer = setTimeout(() => this.busy.set(undefined), 15000);
      }
    });
    // A request this app cannot show: said once per request.
    let reported = '';
    effect(() => {
      const r = this.state().request;
      const why = this.problem();
      const key = `${requestKey(r)}|${why}`;
      if (!r || !why || key === reported) return;
      reported = key;
      const l = untracked(() => this.labels());
      if (why === 'facts') {
        if (isDevMode()) {
          console.error(
            `sneat-meeting-consent: the disclosure lacks "${consentFactsProblem(r.disclosure)}"; the request is not shown.`,
          );
        }
        return;
      }
      this.wordingMismatch.emit({
        disclosure: consentDisclosureRef(r.disclosure),
        labels: { wordingId: l.wordingId, locale: l.locale },
      });
    });
    // Focus: into the prompt when the person asked for it, or when nothing
    // else had the keyboard; to the chip after "Decide later"; back where
    // it was when it goes.
    let shown: string | undefined;
    effect(() => {
      const what = this.shown();
      const p = this.prompt();
      const key = what === 'prompt' && p ? `${p.mode}|${p.title}` : what;
      if (key === shown) return;
      const was = shown;
      shown = key;
      const asked = untracked(
        () => this.changing() || (was === 'chip' && what === 'prompt'),
      );
      afterNextRender(
        () => {
          const doc = this.host.ownerDocument;
          const active = doc.activeElement as HTMLElement | null;
          const idle = !active || active === doc.body;
          const inside = !!active && this.host.contains(active);
          if (what === 'prompt') {
            if (!asked && !idle && !inside) return;
            if (!inside)
              this.returnTo = idle ? undefined : (active ?? undefined);
            this.host.querySelector<HTMLElement>('h2')?.focus();
          } else if (what === 'chip') {
            if (idle || inside) {
              this.host.querySelector<HTMLElement>('.chip')?.focus();
            }
          } else if (was && (idle || inside)) {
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

  /** "Decide later": nothing is sent; the person stays counted as not agreed. */
  protected later(): void {
    this.deferred.set(true);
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
