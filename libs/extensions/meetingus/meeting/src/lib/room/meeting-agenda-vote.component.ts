import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  output,
} from '@angular/core';
import {
  IMeetingAgendaPending,
  IMeetingAgendaVote,
  MeetingAgendaVoteChoice,
  formatAgendaClock,
} from './meeting-agenda-timeline';
import { IMeetingAgendaLabels } from './meeting-agenda-labels';

/**
 * What the live region says when the end-early vote opens or closes, or ''.
 * Counts change silently: who has answered is never read out.
 */
export function agendaVoteAnnouncement(
  prev: IMeetingAgendaVote | undefined,
  next: IMeetingAgendaVote | undefined,
  name: (id: string) => string,
  i: { me?: string; labels: IMeetingAgendaLabels },
): string {
  if (!next) return '';
  const l = i.labels;
  if (prev?.key === next.key && prev.status === next.status) return '';
  if (next.status === 'open') {
    if (prev?.key === next.key) return '';
    return next.requestedBy === i.me
      ? l.voteMine
      : l.voteTitle(name(next.requestedBy));
  }
  return next.status === 'approved' ? l.voteApproved : l.voteLapsed;
}

/**
 * The end-early vote, or its result; internal to `<sneat-meeting-agenda>`.
 * Both answers are real adjustments (`early_end_vote` approve / decline) and
 * look alike: the agenda never leans on a vote. Who declined is never shown.
 */
@Component({
  selector: 'sneat-meeting-agenda-vote',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[attr.data-status]': 'vote().status' },
  template: `
    @if (vote().status === 'open') {
      <div role="group" [attr.aria-label]="question()">
        <p class="q">{{ question() }}</p>
        <p class="meta">
          <span data-testid="vote-count">{{
            labels().voteCount(vote().approvals, vote().voters)
          }}</span>
          <span aria-hidden="true"> · {{ labels().voteCloses(closes()) }}</span>
        </p>
        @if (vote().iApproved) {
          @if (!mine()) {
            <p class="mine" data-testid="vote-mine">
              {{ labels().youApproved }}
            </p>
          }
        } @else if (canVote()) {
          <div class="acts">
            @for (c of choices; track c) {
              <button
                type="button"
                [attr.data-testid]="'agenda-vote-' + c"
                [disabled]="!!pending()"
                [attr.aria-busy]="
                  pending()?.kind === 'early_end_vote' && pending()?.vote === c
                    ? 'true'
                    : null
                "
                (click)="answer.emit(c)"
              >
                {{ c === 'approve' ? labels().approve : labels().decline }}
              </button>
            }
          </div>
        }
      </div>
    } @else {
      <p class="result" data-testid="vote-result">
        {{
          vote().status === 'approved'
            ? labels().voteApproved
            : labels().voteLapsed
        }}
      </p>
    }
  `,
  styleUrl: './meeting-agenda-vote.component.scss',
})
export class MeetingAgendaVoteComponent {
  readonly vote = input.required<IMeetingAgendaVote>();
  readonly labels = input.required<IMeetingAgendaLabels>();
  /** The requester's display name. */
  readonly by = input('');
  /** The viewer asked. */
  readonly mine = input(false);
  /** The server's `allowed.early_end_vote` for the viewer. */
  readonly canVote = input(false);
  /** The action in flight. */
  readonly pending = input<IMeetingAgendaPending | undefined>(undefined);
  readonly answer = output<MeetingAgendaVoteChoice>();

  protected readonly choices: readonly MeetingAgendaVoteChoice[] = [
    'approve',
    'decline',
  ];
  protected readonly question = computed(() =>
    this.mine() ? this.labels().voteMine : this.labels().voteTitle(this.by()),
  );
  protected readonly closes = computed(() =>
    formatAgendaClock(this.vote().lapsesInMs),
  );
}
