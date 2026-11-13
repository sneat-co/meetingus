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
  output,
  signal,
  untracked,
} from '@angular/core';
import {
  IMeetingAgendaIntent,
  IMeetingAgendaPending,
  IMeetingAgendaStep,
  IMeetingAgendaView,
  MeetingAgendaAdjustKind,
  MeetingAgendaVoteChoice,
  agendaIntent,
  agendaRows,
  agendaStep,
  agendaStepKey,
  formatAgendaClock,
} from './meeting-agenda-timeline';
import {
  IMeetingAgendaLabels,
  agendaAnnouncement,
  agendaHasClock,
  agendaHeadline,
  agendaName,
  agendaSummary,
} from './meeting-agenda-labels';
import { MeetingAgendaListComponent } from './meeting-agenda-list.component';
import { MeetingAgendaNowComponent } from './meeting-agenda-now.component';
import {
  MeetingAgendaVoteComponent,
  agendaVoteAnnouncement,
} from './meeting-agenda-vote.component';
import { formatMeetingTime } from './meeting-room-view';

let nextId = 0;

interface IAgendaButton {
  kind: MeetingAgendaAdjustKind;
  short: string;
  full: string;
  name: string | null;
}

/** The accessible name: the full phrase, starting with the visible word when the phrase lacks it. */
export function agendaButtonName(
  short: string,
  full: string,
  lang: string,
): string | null {
  if (short === full) return null;
  return full.toLocaleLowerCase(lang).includes(short.toLocaleLowerCase(lang))
    ? full
    : `${short}, ${full}`;
}

/**
 * The agenda of a structured session, beside the video on wide screens and
 * as a sheet under the controls on phones (one summary line, "Maria's turn
 * · 1:45 left", and who is next, always visible). Presentational: it renders
 * the server's view as it is (it never computes an order or a duration, see
 * `agendaStep`) and offers an action only where `view.allowed` says so. A
 * press emits `(adjust)` with the wire kind and the staleness fields of what
 * was on screen; the host sends it (`MeetingAgendaClient.adjust`) and passes
 * the action in flight back as `pending`, which keeps the buttons busy until
 * that action's own outcome arrives. It never touches the legacy
 * `TimerService`.
 */
@Component({
  selector: 'sneat-meeting-agenda',
  imports: [
    MeetingAgendaListComponent,
    MeetingAgendaNowComponent,
    MeetingAgendaVoteComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '[attr.lang]': 'labels().lang',
    '[attr.data-layout]': 'layout()',
    '[attr.data-in-room]': 'inRoom() ? "" : null',
    '[attr.data-open]': 'open() ? "" : null',
    '[attr.data-kind]': 'step().kind',
    '[attr.data-plain]': 'plain() ? "" : null',
  },
  template: `
    <section [attr.aria-labelledby]="titleId">
      <div class="top">
        <h2 [id]="titleId" tabindex="-1">{{ labels().agenda }}</h2>
        @if (masterName()) {
          <p class="master">{{ masterName() }}</p>
        }
      </div>
      <!-- Phones: the summary that stays when the list is folded;
           wide: the current step in full. -->
      <sneat-meeting-agenda-now
        [summary]="summary()"
        [headline]="headline()"
        [clock]="clock()"
        [progress]="progress()"
        [sub]="sub()"
        [mine]="mine()"
        [soon]="nextIsMe()"
        [open]="open()"
        [paused]="step().paused && clock() ? labels().paused : ''"
        [controls]="listId"
        (toggle)="open.set(!open())"
      />
      @if (buttons().length) {
        <div class="acts" role="group" [attr.aria-label]="headline()">
          @for (b of buttons(); track b.kind === 'resume' ? 'pause' : b.kind) {
            <button
              type="button"
              [attr.data-testid]="'agenda-' + b.kind"
              [attr.aria-label]="b.name"
              [attr.aria-busy]="pending()?.kind === b.kind ? 'true' : null"
              [disabled]="!!pending()"
              (click)="act(b.kind)"
            >
              {{ b.short }}
            </button>
          }
        </div>
      }
      @if (vote(); as v) {
        <sneat-meeting-agenda-vote
          [vote]="v"
          [labels]="labels()"
          [by]="name(v.requestedBy)"
          [mine]="v.requestedBy === me()"
          [canVote]="allowed().early_end_vote"
          [pending]="pending()"
          (answer)="act('early_end_vote', $event)"
        />
      }
      <sneat-meeting-agenda-list
        [id]="listId"
        [rows]="rows()"
        [names]="names()"
        [me]="me()"
        [next]="step().next"
        [labels]="labels()"
      />
      @if (more().length) {
        <div class="more">
          @for (b of more(); track b.kind) {
            <button
              type="button"
              [attr.data-testid]="'agenda-' + b.kind"
              [attr.aria-busy]="pending()?.kind === b.kind ? 'true' : null"
              [disabled]="!!pending()"
              (click)="act(b.kind)"
            >
              {{ b.full }}
            </button>
          }
        </div>
      }
    </section>
    <p class="sr" role="status" data-testid="agenda-live">{{ said() }}</p>
  `,
  styleUrl: './meeting-agenda.component.scss',
})
export class MeetingAgendaComponent {
  /** The viewer's `room_agenda` view (`MeetingAgendaClient.view`), shown as it is. */
  readonly view = input.required<IMeetingAgendaView>();
  /** The action in flight (`MeetingAgendaClient.pending`): every button waits for its outcome. */
  readonly pending = input<IMeetingAgendaPending | undefined>(undefined);
  readonly labels = input.required<IMeetingAgendaLabels>();
  /** Display names by contact id (the host's alias map). */
  readonly names = input<Readonly<Record<string, string>>>({});
  /** Add to the device clock to read the server's (`MeetingAgendaClient.offsetMs`). */
  readonly clockOffsetMs = input(0);
  /** The host's clock (tests, demos); left out, it ticks each second while something runs. */
  readonly now = input<Date | undefined>(undefined);
  /** `auto`: a panel beside the video when the room is wide, a sheet under it on phones. */
  readonly layout = input<'auto' | 'panel' | 'sheet'>('auto');
  /** No border or background of its own, for a host that puts it in its own card. */
  readonly plain = input(false);
  readonly timeZone = input<string | undefined>(undefined);
  readonly locale = input<string | undefined>(undefined);
  readonly hourCycle = input<'h12' | 'h23' | undefined>(undefined);
  /** What the person pressed, in wire kinds; send it with `MeetingAgendaClient.adjust`. */
  readonly adjust = output<IMeetingAgendaIntent>();

  private readonly host =
    inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly injector = inject(Injector);
  private readonly localeId = inject(LOCALE_ID);
  /** Inside a room (its container query decides the layout); read once rendered. */
  protected readonly inRoom = signal(false);
  protected readonly titleId = `sma-title-${nextId}`;
  protected readonly listId = `sma-list-${nextId++}`;
  protected readonly open = signal(false);
  protected readonly said = signal('');
  private readonly ticked = signal(Date.now());
  private pressed = false;

  protected readonly timeline = computed(() => this.view().timeline);
  protected readonly allowed = computed(() => this.view().allowed);
  protected readonly me = computed(
    () => this.view().viewer.participantId || undefined,
  );
  private readonly clockNow = computed(
    () => this.now()?.getTime() ?? this.ticked(),
  );
  protected readonly step = computed(() =>
    agendaStep(
      this.timeline(),
      this.clockNow(),
      this.clockOffsetMs(),
      this.me(),
    ),
  );
  protected readonly rows = computed(() =>
    agendaRows(this.timeline(), this.step()),
  );
  private readonly startTime = computed(() => {
    const first = this.timeline().slots.find((s) => s.start)?.start;
    if (!first) return undefined;
    return formatMeetingTime(first, {
      timeZone: this.timeZone(),
      locale: this.locale() ?? this.labels().lang ?? this.localeId,
      hourCycle: this.hourCycle(),
    });
  });
  private readonly textInput = computed(() => ({
    names: this.names(),
    me: this.me(),
    labels: this.labels(),
    startTime: this.startTime(),
  }));
  protected readonly headline = computed(() =>
    agendaHeadline({ ...this.textInput(), step: this.step() }),
  );
  protected readonly summary = computed(() =>
    agendaSummary({ ...this.textInput(), step: this.step() }),
  );
  protected readonly clock = computed(() => {
    const s = this.step();
    return agendaHasClock(s)
      ? this.labels().timeLeft(formatAgendaClock(s.remainingMs))
      : '';
  });
  protected readonly progress = computed(() => {
    const s = this.step();
    const total = s.elapsedMs + s.remainingMs;
    return total > 0 ? Math.round((s.remainingMs / total) * 1000) / 10 : 0;
  });
  protected readonly mine = computed(
    () => this.step().kind === 'turn' && this.step().speaker === this.me(),
  );
  protected readonly nextIsMe = computed(
    () => !!this.me() && this.step().next === this.me() && !this.mine(),
  );
  protected readonly sub = computed(() => {
    const s = this.step();
    const l = this.labels();
    if (s.kind === 'informal' && s.endedEarly) return l.endedEarly;
    if (!s.next || s.kind === 'informal' || s.kind === 'ended') return '';
    return this.nextIsMe() ? l.youAreNext : l.nextUp(this.name(s.next));
  });
  protected readonly masterName = computed(() => {
    const m = this.timeline().master;
    return m ? this.labels().master(this.name(m)) : '';
  });
  protected readonly vote = computed(() => this.step().vote);

  /** The turn's buttons the server allows now, in a fixed order. */
  protected readonly buttons = computed<IAgendaButton[]>(() => {
    const s = this.step();
    const a = this.allowed();
    const l = this.labels();
    const list: IAgendaButton[] = [];
    const add = (kind: MeetingAgendaAdjustKind, short: string, full: string) =>
      list.push({
        kind,
        short,
        full,
        name: agendaButtonName(short, full, l.lang),
      });
    const turn = s.kind === 'turn';
    if (turn && a.extend_60) add('extend_60', l.extendShort, l.extend);
    if (turn && a.done) add('done', l.doneShort, l.done);
    if (turn && a.skip) {
      add(
        'skip',
        l.skipShort,
        s.speaker === this.me() ? l.skipOwn : l.skip(this.name(s.speaker)),
      );
    }
    if (s.paused && a.resume) add('resume', l.resumeShort, l.resume);
    else if (!s.paused && a.pause) add('pause', l.pauseShort, l.pause);
    return list;
  });

  /** The secondary actions under the list: propose an early end, the master seat. */
  protected readonly more = computed<IAgendaButton[]>(() => {
    const a = this.allowed();
    const l = this.labels();
    const list: IAgendaButton[] = [];
    const add = (kind: MeetingAgendaAdjustKind, full: string) =>
      list.push({ kind, short: full, full, name: null });
    if (a.early_end_propose && !this.vote()) {
      add('early_end_propose', l.proposeEnd);
    }
    if (a.master_set) add('master_set', l.becomeMaster);
    if (a.master_release) add('master_release', l.releaseMaster);
    return list;
  });

  constructor() {
    const destroyRef = inject(DestroyRef);
    // One tick per second while a clock or a vote runs, landing just after
    // the shown second changes (never a timer on a server or with `now`).
    let timer: ReturnType<typeof setTimeout> | undefined;
    let destroyed = false;
    destroyRef.onDestroy(() => {
      destroyed = true;
      clearTimeout(timer);
    });
    afterNextRender(() => {
      this.inRoom.set(!!this.host.closest?.('sneat-meeting-room'));
      const arm = () => {
        clearTimeout(timer);
        if (destroyed) return;
        const s = untracked(() => this.step());
        const clock = !s.paused && agendaHasClock(s);
        // A vote runs on wall time, also while the agenda is paused.
        const running =
          clock || s.vote?.status === 'open' || s.kind === 'before';
        const left = clock ? s.remainingMs % 1000 : 0;
        timer = setTimeout(
          () => {
            this.ticked.set(Date.now());
            arm();
          },
          running ? (left || 1000) + 15 : 5000,
        );
      };
      if (!this.now()) arm();
    });

    // Speak only at turn changes, pause/resume, the speaker's own one-minute
    // and ten-second marks, and the vote opening or closing.
    let prev: IMeetingAgendaStep | undefined;
    effect(() => {
      const next = this.step();
      const text = this.textInput();
      const name = (id: string) => this.name(id);
      untracked(() => {
        const words = [
          agendaAnnouncement(prev, next, agendaStepKey, text),
          agendaVoteAnnouncement(prev?.vote, next.vote, name, text),
        ].filter(Boolean);
        prev = next;
        if (words.length) this.said.set(words.join(' '));
      });
    });

    // The pressed action's own outcome arrived: keep the keyboard in the agenda.
    let wasPending = false;
    effect(() => {
      const busy = !!this.pending();
      untracked(() => {
        if (wasPending && !busy) this.keepFocus();
        wasPending = busy;
      });
    });
  }

  protected name(id: string | undefined): string {
    return agendaName(id, this.names(), this.me(), this.labels());
  }

  protected act(
    kind: MeetingAgendaAdjustKind,
    vote?: MeetingAgendaVoteChoice,
  ): void {
    if (this.pending()) return;
    this.pressed = true;
    this.adjust.emit(agendaIntent(kind, this.timeline(), this.step(), vote));
  }

  /** The pressed button went away with the answer: keep the keyboard in the agenda. */
  private keepFocus(): void {
    if (!this.pressed) return;
    this.pressed = false;
    afterNextRender(
      () => {
        const doc = this.host.ownerDocument;
        const active = doc.activeElement;
        if (active && active !== doc.body) return;
        // The heading in the panel; the summary line in the sheet.
        for (const el of this.host.querySelectorAll<HTMLElement>(
          'h2, .summary',
        )) {
          el.focus();
          if (doc.activeElement === el) return;
        }
      },
      { injector: this.injector },
    );
  }
}
