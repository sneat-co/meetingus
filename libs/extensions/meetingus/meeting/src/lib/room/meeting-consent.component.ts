import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  viewChild,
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
  MeetingConsentNotice,
  consentChoiceResult,
  consentDismissLabel,
  consentNoticeText,
  consentDisclosureRef,
  consentFactsProblem,
  consentDecideLaterNote,
  consentProblem,
  consentProblemText,
  consentPrompt,
  consentText,
  consentYesInForce,
} from './meeting-consent';

let nextId = 0;

/**
 * How long the status lines stay empty after the element first renders.
 * A live region that appears already filled is not announced by every
 * screen reader (NVDA in particular): it must be in the accessibility tree,
 * empty, before its text arrives (WCAG ARIA22).
 */
export const MEETING_CONSENT_STATUS_PRIME_MS = 100;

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
 * before joining; in the call a column at the video's right (wide) or a
 * section under the controls (phones). The same element throughout, so
 * joining never dismisses it. Wide, the prompt fits its column or the
 * window and only its text scrolls: every answer, the reassurance and the
 * privacy link are always in view together. Too short for that (the title
 * and 3 lines of the text above the answers), it lies in the page's flow
 * as on a phone (`data-flow`): the whole text, then the answers.
 */
@Component({
  selector: 'sneat-meeting-consent',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '[attr.lang]': 'labels().locale',
    // Never [hidden] (that would take the status lines out of the
    // accessibility tree): with nothing to show it is visually hidden.
    '[attr.data-empty]': 'shown() || noticeText() || resultText() ? null : ""',
    '[attr.data-shows]': 'shown()',
    '[attr.data-flow]': 'flow() ? "" : null',
    '(keydown.escape)': 'escape()',
    '(window:resize)': 'measure()',
  },
  template: `
    <!-- Always there, empty until it has words: announced when filled. -->
    <p
      class="notice"
      role="status"
      data-status="notice"
      [class.blank]="!noticeSaid()"
      [attr.data-testid]="noticeSaid() ? 'consent-notice' : null"
    >
      {{ noticeSaid() }}
    </p>
    <!-- A result (a failure, a refusal): stays until the person closes it. -->
    <p
      class="notice result"
      role="status"
      data-status="result"
      tabindex="-1"
      [id]="id + '-r'"
      [class.blank]="!resultSaid()"
      [attr.data-testid]="resultSaid() ? 'consent-result' : null"
    >
      {{ resultSaid() }}
    </p>
    @if (resultSaid()) {
      <button
        type="button"
        class="quiet dismiss"
        data-testid="consent-result-dismiss"
        [attr.aria-describedby]="id + '-r'"
        (click)="dismissResult()"
      >
        {{ dismissLabel() }}
      </button>
    }
    <!-- Its own status; the room's live region leaves it out (one announcement). -->
    <p
      class="problem"
      role="status"
      data-status="problem"
      [class.blank]="!problemSaid()"
      [attr.data-testid]="problemSaid() ? 'consent-problem' : null"
    >
      {{ problemSaid() }}
    </p>
    @switch (shown()) {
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
            #panel
            role="dialog"
            data-testid="consent"
            [class.compact]="compact()"
            [style.max-height]="fitMax()"
            [attr.data-mode]="p.mode"
            [attr.aria-labelledby]="id + '-t'"
            [attr.aria-describedby]="
              (labels().draftNotice ? id + '-d ' : '') + id + '-b'
            "
          >
            <div class="read" [style.max-height]="readMax()">
              <div
                #text
                class="text"
                data-testid="consent-text"
                [attr.tabindex]="scrolls() ? 0 : null"
                (scroll)="measure()"
              >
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
              @if (more()) {
                <!-- A pointer shortcut only: the text itself takes the keyboard. -->
                <button
                  type="button"
                  class="more"
                  tabindex="-1"
                  aria-hidden="true"
                  data-testid="consent-more"
                  (click)="scrollMore()"
                >
                  {{ labels().scrollForMore }} ↓
                </button>
              }
            </div>
            <div class="foot">
              <p
                class="notice"
                role="status"
                data-status="foot-notice"
                [class.blank]="!footNoticeSaid()"
                [attr.data-testid]="footNoticeSaid() ? 'consent-notice' : null"
              >
                {{ footNoticeSaid() }}
              </p>
              <div
                class="choices"
                role="group"
                [attr.aria-label]="labels().answersLabel"
                [style.--smc-n]="p.choices.length"
              >
                @for (c of p.choices; track c.id) {
                  <button
                    type="button"
                    [attr.data-testid]="'consent-' + c.id"
                    [attr.aria-describedby]="c.note ? id + '-' + c.id : null"
                    [attr.aria-busy]="busy() === c.id ? 'true' : null"
                    [disabled]="
                      !!busy() || (pending() && c.id !== 'withdraw-series')
                    "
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
                  class="quiet"
                  [attr.data-testid]="
                    p.mode === 'ask' ? 'consent-later' : 'consent-keep'
                  "
                  [attr.aria-describedby]="
                    p.mode === 'ask' ? id + '-later' : null
                  "
                  [disabled]="!!busy()"
                  (click)="p.mode === 'ask' ? later() : close()"
                >
                  @if (p.mode === 'ask') {
                    <span class="c">{{ labels().decideLater }}</span>
                    <span class="n" [id]="id + '-later'">{{
                      decideLaterNote()
                    }}</span>
                  } @else {
                    <span class="c">{{ labels().keepAnswer }}</span>
                  }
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
  /** The viewer's own clock, if they chose one (`h23` "19:00", `h12`
   *  "7:00 PM"); left out, the locale's is used. Pass a full locale
   *  (`en-GB`) as `locale` so the day reads the viewer's way too. */
  readonly hourCycle = input<'h12' | 'h23' | undefined>(undefined);
  /**
   * What a running retry says now (`MeetingConsentClient.notice`): shown in
   * the prompt's foot, or alone when the prompt is closed.
   */
  readonly notice = input<MeetingConsentNotice | undefined>(undefined);
  /**
   * A failure or refusal the person has not closed yet
   * (`MeetingConsentClient.result`): its own line, beside the retry's,
   * with a close control (`resultDismissed`).
   */
  readonly result = input<MeetingConsentNotice | undefined>(undefined);
  /** The result line was closed: the host calls `MeetingConsentClient.dismissResult()`. */
  readonly resultDismissed = output<void>();
  /** An answer is on its way or being retried (`MeetingConsentClient.pending`): no choice can be pressed. */
  readonly pending = input(false);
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
  /** The text is longer than its box, and the part below is unread. */
  protected readonly scrolls = signal(false);
  protected readonly more = signal(false);
  /** Bounded (the wide call's column, a wide invitation): the text's box
   *  is never taller than the text, so the choices follow it. */
  protected readonly readMax = signal<string | null>(null);
  /** A wide invitation: the prompt fits the window, so its choices show. */
  protected readonly fitMax = signal<string | null>(null);
  /** Bounded and short: the answers side by side, label only. */
  protected readonly compact = signal(false);
  /** Bounded, but too short for the title and 3 lines of the text above
   *  the answers: in the page's flow instead, the whole text first. */
  protected readonly flow = signal(false);
  private readonly text = viewChild<ElementRef<HTMLElement>>('text');
  private readonly panel = viewChild<ElementRef<HTMLElement>>('panel');
  /** Where the keyboard was before the prompt took it. */
  private returnTo: HTMLElement | undefined;

  protected readonly noticeText = computed(() => {
    const n = this.notice();
    return n ? consentNoticeText(n, this.labels(), this.state().recording) : '';
  });

  /**
   * The result was closed. When it was the last one its OK goes away: the
   * keyboard moves to the prompt's title, or to the result line, never to
   * the page. With a next result the same OK keeps it.
   */
  protected dismissResult(): void {
    this.resultDismissed.emit();
    afterNextRender(
      () => {
        const doc = this.host.ownerDocument;
        const active = doc.activeElement;
        // Still on a control here (the next result's OK), or the host moved it.
        if (active && active !== doc.body) return;
        const to =
          this.host.querySelector<HTMLElement>('h2[tabindex="-1"]') ??
          this.host.querySelector<HTMLElement>('[data-status="result"]');
        to?.focus();
      },
      { injector: this.injector },
    );
  }

  protected readonly resultText = computed(() => {
    const n = this.result();
    return n ? consentNoticeText(n, this.labels(), this.state().recording) : '';
  });
  protected readonly dismissLabel = computed(() =>
    consentDismissLabel(this.labels()),
  );

  /** The status lines have been in the page, empty, long enough to be announced when filled. */
  private readonly primed = signal(false);
  /** The same for the prompt's foot line, which is new each time the prompt opens. */
  private readonly footPrimed = signal(false);
  /** The notice line outside the prompt (the prompt's foot has its own). */
  protected readonly noticeSaid = computed(() =>
    this.primed() && this.shown() !== 'prompt' ? this.noticeText() : '',
  );
  protected readonly footNoticeSaid = computed(() =>
    this.primed() && this.footPrimed() ? this.noticeText() : '',
  );
  protected readonly resultSaid = computed(() =>
    this.primed() ? this.resultText() : '',
  );
  protected readonly problemSaid = computed(() =>
    this.primed() && this.shown() === 'problem' ? this.problemText() : '',
  );

  protected readonly problem = computed(() => {
    const r = this.state().request;
    return r ? consentProblem(r, this.labels()) : undefined;
  });

  /** "Recording stays off until you answer." only while recording is known to be off. */
  protected readonly decideLaterNote = computed(() =>
    consentDecideLaterNote(this.labels(), this.state().recording),
  );

  /** "Recording stays off." only while recording is known to be off. */
  protected readonly problemText = computed(() => {
    const p = this.problem();
    return p
      ? consentProblemText(p, this.labels(), this.state().recording)
      : '';
  });

  protected readonly prompt = computed(() => {
    const s = this.state();
    if (!s.request) return undefined;
    // A request that cannot be shown never takes back a yes in force: only
    // the withdrawal is offered (it does not depend on the wording).
    const problem = !!this.problem();
    if (problem && !consentYesInForce(s.mine)) return undefined;
    const request = problem ? { ...s.request, withdrawOnly: true } : s.request;
    const t = consentText(
      request,
      {
        timeZone: this.timeZone(),
        locale: this.locale() ?? this.labels().locale ?? this.localeId,
        hourCycle: this.hourCycle(),
      },
      this.labels(),
    );
    return consentPrompt(
      problem ? { ...s, request } : s,
      this.changing(),
      this.labels(),
      t,
      this.inCall(),
    );
  });

  /** What the element shows: the problem, the prompt, its chip, or nothing. */
  protected readonly shown = computed(() => {
    const s = this.state();
    if (!s.request) return undefined;
    if (this.problem() && (s.mine ?? 'needed') === 'needed') return 'problem';
    const p = this.prompt();
    if (!p) return undefined;
    return p.mode === 'ask' && this.deferred() ? 'chip' : 'prompt';
  });

  constructor() {
    let busyTimer: ReturnType<typeof setTimeout> | undefined;
    let primeTimer: ReturnType<typeof setTimeout> | undefined;
    let footTimer: ReturnType<typeof setTimeout> | undefined;
    inject(DestroyRef).onDestroy(() => {
      clearTimeout(busyTimer);
      clearTimeout(primeTimer);
      clearTimeout(footTimer);
    });
    // The foot's status line is created with the prompt: empty first each
    // time it opens, then its words (never inserted already filled).
    effect(() => {
      const open = this.shown() === 'prompt';
      untracked(() => {
        clearTimeout(footTimer);
        this.footPrimed.set(false);
        if (open) {
          footTimer = setTimeout(
            () => this.footPrimed.set(true),
            MEETING_CONSENT_STATUS_PRIME_MS,
          );
        }
      });
    });
    // The status lines render empty first and get their words after.
    afterNextRender(() => {
      primeTimer = setTimeout(
        () => this.primed.set(true),
        MEETING_CONSENT_STATUS_PRIME_MS,
      );
    });
    // The buttons stay disabled until the server's answer arrives: the
    // person's own answer changes, or the request does. Anything else (the
    // recording state, someone else's answer) leaves them disabled. A
    // 15 s guard gives them back if no answer ever comes.
    // The first request is the one the host's `deferred` already speaks of.
    // A new notice (the press was refused, failed or is being retried) gives
    // them back too: the person reads it and decides again.
    let last: string | undefined;
    effect(() => {
      const s = this.state();
      const key = `${requestKey(s.request)}#${s.mine ?? 'needed'}#${this.notice() ?? ''}#${this.result() ?? ''}`;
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
      if (why === 'unverified') return;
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
    // Whether the text overflows its box (only in the wide call's column).
    let observer: ResizeObserver | undefined;
    // measure() changes what the observer watches (data-flow, the compact
    // class, max-height, the text's signals): run inside the callback, WebKit
    // reports "ResizeObserver loop completed with undelivered notifications".
    // The callback only asks for one measure in the next frame.
    let frame = 0;
    const view = this.host.ownerDocument.defaultView;
    const unschedule = () => {
      if (frame) view?.cancelAnimationFrame(frame);
      frame = 0;
    };
    inject(DestroyRef).onDestroy(() => {
      observer?.disconnect();
      unschedule();
    });
    effect(() => {
      const el = this.text()?.nativeElement;
      observer?.disconnect();
      observer = undefined;
      unschedule();
      if (!el) {
        untracked(() => {
          this.scrolls.set(false);
          this.more.set(false);
          this.readMax.set(null);
          this.fitMax.set(null);
          this.compact.set(false);
          this.flow.set(false);
        });
        return;
      }
      if (typeof ResizeObserver !== 'undefined') {
        observer = new ResizeObserver(() => {
          if (frame || !view) return;
          frame = view.requestAnimationFrame(() => {
            frame = 0;
            this.measure();
          });
        });
        observer.observe(el);
        const panel = this.panel()?.nativeElement;
        if (panel) observer.observe(panel);
        // A result or notice above the panel moves or squeezes it without
        // resizing it (and its going leaves the flow as it was): the
        // element itself changes size then.
        observer.observe(this.host);
      }
      untracked(() => this.measure());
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

  /**
   * Bounded, only the text scrolls: the choices, the reassurance and the
   * privacy link never do, so no answer is ever shown without the others.
   * The room bounds the prompt (`--smc-h`, the wide call's column) or asks
   * it to fit the window (`--smc-fit`, a wide invitation). Where that
   * leaves less than the title and 3 lines of the text above the answers
   * (a short or zoomed window), no answer is shown beside a hidden text:
   * the prompt goes into the page's flow (`data-flow`, the room lays it out
   * as on a phone), the whole text first, then the answers.
   */
  protected measure(): void {
    const el = this.text()?.nativeElement;
    const panel = this.panel()?.nativeElement;
    const win = this.host.ownerDocument.defaultView;
    if (!el || !panel || !win) return;
    // Decided bounded whatever shows now, so the answer never depends on
    // it: tried bounded and put back at once (nothing is painted between).
    const host = this.host;
    const flowed = host.hasAttribute('data-flow');
    const wasCompact = panel.classList.contains('compact');
    const wasMax = panel.style.maxHeight;
    if (flowed) host.removeAttribute('data-flow');
    const css = win.getComputedStyle(panel);
    const column = css.getPropertyValue('--smc-h').trim() !== '';
    const fit = !column && css.getPropertyValue('--smc-fit').trim() !== '';
    // The column's height, or from the prompt's top (in the page) to the
    // window's foot.
    const top = panel.getBoundingClientRect().top + win.scrollY;
    const room = column
      ? panel.clientHeight
      : Math.max(0, Math.floor(win.innerHeight - top - 40));
    // Under 640 px the answers go side by side, label only, wherever the
    // disclosure's points are shown (their notes repeat them and stay their
    // descriptions); a change from a full yes keeps its notes.
    const compact = room < 640 && !!this.prompt()?.points.length;
    const last = el.lastElementChild as HTMLElement | null;
    const whole = Math.ceil(last ? last.offsetTop + last.offsetHeight + 4 : 0);
    let fits = false;
    if (column || fit) {
      panel.classList.toggle('compact', compact);
      if (fit) panel.style.maxHeight = `${room}px`;
      // The title and 3 lines of the text, above the hint's fade.
      const title = el.querySelector('h2');
      const body = el.querySelector('.body') ?? el;
      const line = parseFloat(win.getComputedStyle(body).lineHeight) || 22;
      const least = title
        ? title.offsetTop + title.offsetHeight + 10 + 3 * line + 52
        : whole;
      fits =
        (el.parentElement?.clientHeight ?? 0) >= Math.min(whole, least) - 1 &&
        (panel.lastElementChild?.getBoundingClientRect().bottom ?? 0) <=
          panel.getBoundingClientRect().bottom + 1 &&
        top + panel.offsetHeight <= win.innerHeight + 1;
      panel.classList.toggle('compact', wasCompact);
      panel.style.maxHeight = wasMax;
    }
    if (flowed) host.setAttribute('data-flow', '');
    const bounded = (column || fit) && fits;
    this.flow.set((column || fit) && !fits);
    this.fitMax.set(bounded && fit ? `${room}px` : null);
    this.readMax.set(bounded ? `${whole}px` : null);
    this.compact.set(bounded && compact);
    // A few pixels over (a line's leading) is not more to read: no hint,
    // no scroll stop.
    this.scrolls.set(el.scrollHeight - el.clientHeight > 8);
    this.more.set(el.scrollHeight - el.clientHeight - el.scrollTop > 8);
  }

  /** "Scroll for more": most of the text's box further down. */
  protected scrollMore(): void {
    const el = this.text()?.nativeElement;
    el?.scrollBy({ top: el.clientHeight * 0.8, behavior: 'smooth' });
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
