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
  linkedSignal,
  output,
  signal,
  untracked,
} from '@angular/core';
import {
  IMeetingAgendaStep,
  IMeetingAgendaTimeline,
  agendaRows,
  agendaStep,
  agendaStepKey,
  formatAgendaClock,
  newerTimeline,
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

/** What the viewer pressed; the host sends it with `room_agenda_adjust`. */
export type MeetingAgendaActionKind =
  | 'extend'
  | 'done'
  | 'skip'
  | 'pause'
  | 'resume'
  | 'end_early_request'
  | 'end_early_approve'
  /** Not a server adjustment (a request lapses unless all approve): the host may ignore it. */
  | 'end_early_decline';

export interface IMeetingAgendaAction {
  readonly kind: MeetingAgendaActionKind;
  /** The timeline the person was looking at. */
  readonly timelineVersion: number;
  /** The slot it is about (extend, done, skip). */
  readonly slotId?: string;
  readonly attempt?: number;
  /** The end-early request it answers. */
  readonly requestedAt?: string;
}

interface IAgendaButton {
  kind: MeetingAgendaActionKind;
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
 * · 1:45 left", always visible). It renders the server's timeline as it is:
 * it never computes an order or a duration (see `agendaStep`). Actions are
 * outputs only, offered only where the timeline's `allowed` says so; the
 * host sends them with `room_agenda_adjust`. It never touches the legacy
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
    '[attr.data-in-room]': 'inRoom ? "" : null',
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
      <!-- Phones: the one line that stays when the list is folded;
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
              [attr.aria-busy]="busy() === b.kind ? 'true' : null"
              [disabled]="!!busy()"
              (click)="act(b.kind)"
            >
              {{ b.short }}
            </button>
          }
        </div>
      }
      @if (vote()) {
        <sneat-meeting-agenda-vote
          [vote]="vote()!"
          [labels]="labels()"
          [by]="name(vote()!.requestedBy)"
          [mine]="vote()!.requestedBy === me()"
          [canVote]="!!allowed().endEarlyVote"
          [declined]="declinedKey() === vote()!.key"
          [busy]="busy()"
          (answer)="voteAnswer($event)"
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
      @if (allowed().endEarlyRequest && !vote() && structured()) {
        <button
          type="button"
          class="propose"
          data-testid="agenda-end_early_request"
          [disabled]="!!busy()"
          (click)="act('end_early_request')"
        >
          {{ labels().proposeEnd }}
        </button>
      }
    </section>
    <p class="sr" role="status" data-testid="agenda-live">{{ said() }}</p>
  `,
  styleUrl: './meeting-agenda.component.scss',
})
export class MeetingAgendaComponent {
  /** The latest `room_agenda` response; an older one (lower version) is ignored. */
  readonly timeline = input.required<IMeetingAgendaTimeline>();
  readonly labels = input.required<IMeetingAgendaLabels>();
  /** The viewer's participant id, as the timeline names people. */
  readonly me = input<string | undefined>(undefined);
  /** Display names by participant id (the host's alias map). */
  readonly names = input<Readonly<Record<string, string>>>({});
  /** Add to the device clock to read the server's (`meetingClockOffset`). */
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
  /** An action the person pressed; send it with `room_agenda_adjust`. */
  readonly action = output<IMeetingAgendaAction>();

  private readonly host =
    inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly injector = inject(Injector);
  private readonly localeId = inject(LOCALE_ID);
  protected readonly inRoom = !!this.host.closest?.('sneat-meeting-room');
  protected readonly titleId = `sma-title-${nextId}`;
  protected readonly listId = `sma-list-${nextId++}`;
  protected readonly open = signal(false);
  protected readonly said = signal('');
  protected readonly busy = signal<MeetingAgendaActionKind | undefined>(
    undefined,
  );
  protected readonly declinedKey = signal<string | undefined>(undefined);
  private readonly ticked = signal(Date.now());
  private busyVersion = -1;
  private pressed = false;

  /** The newest timeline seen: a late answer to an older poll never rewinds it. */
  protected readonly accepted = linkedSignal<
    IMeetingAgendaTimeline,
    IMeetingAgendaTimeline
  >({
    source: this.timeline,
    computation: (incoming, previous) =>
      newerTimeline(previous?.value, incoming) ?? incoming,
  });
  private readonly clockNow = computed(
    () => this.now()?.getTime() ?? this.ticked(),
  );
  protected readonly step = computed(() =>
    agendaStep(
      this.accepted(),
      this.clockNow(),
      this.clockOffsetMs(),
      this.me(),
    ),
  );
  protected readonly allowed = computed(() => this.accepted().allowed ?? {});
  protected readonly rows = computed(() =>
    agendaRows(this.accepted(), this.step()),
  );
  private readonly startTime = computed(() => {
    const first = this.accepted().slots.find((s) => s.start)?.start;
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
    const m = this.accepted().master;
    return m ? this.labels().master(this.name(m)) : '';
  });
  protected readonly structured = computed(() =>
    ['opening', 'turn', 'closing', 'waiting'].includes(this.step().kind),
  );
  protected readonly vote = computed(() => this.step().vote);

  /** The buttons the server allows now, in a fixed order. */
  protected readonly buttons = computed<IAgendaButton[]>(() => {
    const s = this.step();
    const a = this.allowed();
    const l = this.labels();
    const list: IAgendaButton[] = [];
    const add = (kind: MeetingAgendaActionKind, short: string, full: string) =>
      list.push({
        kind,
        short,
        full,
        name: agendaButtonName(short, full, l.lang),
      });
    const turn = s.kind === 'turn';
    if (turn && a.extend) add('extend', l.extendShort, l.extend);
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

  constructor() {
    const destroyRef = inject(DestroyRef);
    // One tick per second while a clock or a vote runs, landing just after
    // the shown second changes (never a timer on a server or with `now`).
    let timer: ReturnType<typeof setTimeout> | undefined;
    destroyRef.onDestroy(() => clearTimeout(timer));
    afterNextRender(() => {
      const arm = () => {
        clearTimeout(timer);
        const s = untracked(() => this.step());
        const running =
          !s.paused &&
          (agendaHasClock(s) ||
            s.vote?.status === 'open' ||
            s.kind === 'before');
        const left = agendaHasClock(s) ? s.remainingMs % 1000 : 0;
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

    // A pressed action stays busy until the server's answer arrives.
    effect(() => {
      const version = this.accepted().timelineVersion;
      untracked(() => {
        if (this.busy() && version !== this.busyVersion) {
          this.busy.set(undefined);
          this.keepFocus();
        }
      });
    });
  }

  protected name(id: string | undefined): string {
    return agendaName(id, this.names(), this.me(), this.labels());
  }

  protected act(kind: MeetingAgendaActionKind): void {
    const tl = this.accepted();
    const s = this.step();
    const slot = s.index >= 0 ? tl.slots[s.index] : undefined;
    const vote = s.vote;
    this.pressed = true;
    if (kind !== 'end_early_decline') {
      this.busy.set(kind);
      this.busyVersion = tl.timelineVersion;
      // Never stuck: give the button back if no answer comes.
      setTimeout(() => {
        if (this.busyVersion === tl.timelineVersion) this.busy.set(undefined);
      }, 10000);
    }
    this.action.emit({
      kind,
      timelineVersion: tl.timelineVersion,
      ...(slot && ['extend', 'done', 'skip'].includes(kind)
        ? { slotId: slot.id, attempt: slot.attempt }
        : {}),
      ...(vote && kind.startsWith('end_early_') && kind !== 'end_early_request'
        ? { requestedAt: vote.key }
        : {}),
    });
  }

  protected voteAnswer(approve: boolean): void {
    if (!approve) this.declinedKey.set(this.vote()?.key);
    this.act(approve ? 'end_early_approve' : 'end_early_decline');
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
