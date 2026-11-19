import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
} from '@angular/core';
import {
  IMeetingAgendaRow,
  formatAgendaClock,
  meetingAgendaIsItem,
} from './meeting-agenda-timeline';
import {
  IMeetingAgendaLabels,
  agendaName,
  agendaRowNote,
  agendaTopicName,
} from './meeting-agenda-labels';

/** The phases of the agenda as a compact list; internal to `<sneat-meeting-agenda>`. */
@Component({
  selector: 'sneat-meeting-agenda-list',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ol>
      @for (r of items(); track r.key) {
        <li
          [attr.data-state]="r.state"
          [class.me]="r.me"
          [attr.aria-current]="r.state === 'current' ? 'step' : null"
          [attr.data-testid]="'agenda-row-' + r.key"
        >
          <span class="mark" aria-hidden="true"></span>
          <span class="who">
            {{ r.name }}
            @if (r.by) {
              <!-- Who presents a topic. -->
              <span class="tag">{{ r.by }}</span>
            }
            @if (r.late) {
              <span class="tag">{{ labels().rowLate }}</span>
            }
            @if (r.soon) {
              <span class="tag soon">{{ labels().youAreNext }}</span>
            }
          </span>
          @if (r.clock) {
            <span class="dur" aria-hidden="true">{{ r.clock }}</span>
            <span class="sr">{{ r.spoken }}</span>
          }
          @if (r.note) {
            <!-- "Done" is said, not shown: the check mark shows it. -->
            <span class="note" [class.sr]="r.state === 'done'">{{
              r.note
            }}</span>
          }
        </li>
      }
    </ol>
  `,
  styleUrl: './meeting-agenda-list.component.scss',
})
export class MeetingAgendaListComponent {
  readonly rows = input.required<readonly IMeetingAgendaRow[]>();
  readonly names = input<Readonly<Record<string, string>>>({});
  readonly me = input<string | undefined>(undefined);
  readonly next = input<string | undefined>(undefined);
  readonly labels = input.required<IMeetingAgendaLabels>();

  protected readonly items = computed(() => {
    const l = this.labels();
    const me = this.me();
    let soonShown = false;
    return this.rows().map((r) => {
      const s = r.slot;
      const name =
        s.kind === 'opening'
          ? l.opening
          : s.kind === 'closing'
            ? l.closing
            : meetingAgendaIsItem(s.kind)
              ? agendaTopicName(s.title, l)
              : agendaName(s.ownerId, this.names(), me, l);
      const by =
        meetingAgendaIsItem(s.kind) && s.ownerId
          ? agendaName(s.ownerId, this.names(), me, l)
          : '';
      const ended = r.state === 'dropped' || r.state === 'cut';
      const planned = Math.max(0, s.plannedMs);
      const secs = Math.round(planned / 1000);
      const soon =
        !soonShown &&
        r.state === 'upcoming' &&
        s.kind === 'turn' &&
        !!me &&
        s.ownerId === me &&
        this.next() === me;
      if (soon) soonShown = true;
      return {
        key: `${s.id}-${s.attempt}`,
        state: r.state,
        name,
        by,
        me: s.kind === 'turn' && !!me && s.ownerId === me,
        late: s.late && s.kind === 'turn',
        soon,
        clock:
          ended || r.state === 'skipped' || !planned
            ? ''
            : formatAgendaClock(planned),
        spoken: l.duration(Math.floor(secs / 60), secs % 60),
        note: agendaRowNote(r.state, s.skipReason, l),
      };
    });
  });
}
