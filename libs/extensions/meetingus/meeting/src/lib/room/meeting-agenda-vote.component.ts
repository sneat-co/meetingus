import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  output,
} from '@angular/core';
import {
  IMeetingAgendaVote,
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

/** The end-early vote, or its result; internal to `<sneat-meeting-agenda>`. */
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
        @if (answered()) {
          <p class="mine" data-testid="vote-mine">{{ answered() }}</p>
        } @else if (canVote() && vote().iAmVoter) {
          <div class="acts">
            <button
              type="button"
              data-testid="agenda-end_early_approve"
              [disabled]="!!busy()"
              [attr.aria-busy]="busy() === 'end_early_approve' ? 'true' : null"
              (click)="answer.emit(true)"
            >
              {{ labels().approve }}
            </button>
            <button
              type="button"
              data-testid="agenda-end_early_decline"
              [disabled]="!!busy()"
              (click)="answer.emit(false)"
            >
              {{ labels().decline }}
            </button>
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
  readonly canVote = input(false);
  /** The viewer chose to continue (kept locally: the server records approvals only). */
  readonly declined = input(false);
  readonly busy = input<string | undefined>(undefined);
  readonly answer = output<boolean>();

  protected readonly question = computed(() =>
    this.mine() ? this.labels().voteMine : this.labels().voteTitle(this.by()),
  );
  protected readonly closes = computed(() =>
    formatAgendaClock(this.vote().lapsesInMs),
  );
  protected readonly answered = computed(() => {
    const l = this.labels();
    if (this.vote().iApproved && !this.mine()) return l.youApproved;
    if (this.declined()) return l.youDeclined;
    return '';
  });
}
