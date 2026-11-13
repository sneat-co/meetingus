/**
 * The agenda endpoints' wire format, mirrored field for field and in ONE file
 * because the backend (`meetingus` F16b, `roomagenda4meetingus` and
 * `agenda4meetingus`) is still under review: a change there is a change here
 * only. Names are the server's JSON names exactly (camelCase in the timeline,
 * the adjustment kinds in `allowed`). Instants are RFC 3339 UTC strings with
 * milliseconds (`null` when absent), durations integer milliseconds with an
 * `Ms` suffix, and lists are never null.
 *
 * Mirrors the backend's goldens (`roomagenda4meetingus/testdata` and
 * `agenda4meetingus/testdata`, copied to `./testdata` with the commit named
 * in its README, and checked by `meeting-agenda-wire.spec.ts`):
 * `room_agenda` `{viewer, planPinned, planUnavailable?, timeline, allowed,
 * etag}` | `{notModified, serverNow}` | `{reason, class}`;
 * `room_agenda_adjust` `{outcome, staleBecause?, reason?, retryAfter?,
 * view}`. The location (`{product, spaceID, meetingID}`) is the host's: it
 * is not part of these types.
 */

/** `agenda4meetingus.Phase`. */
export type MeetingAgendaPhase =
  | 'not_started'
  | 'structured'
  /** The agenda runs but nobody speaks: every remaining owner is absent or does not fit. */
  | 'waiting'
  /** The structured agenda is over (plan done or ended early), the scheduled end has not passed. */
  | 'informal'
  | 'extension'
  | 'closed';

/** `agenda4meetingus.SlotKind` (the well-known kinds). */
export type MeetingAgendaSlotKind =
  | 'opening'
  | 'turn'
  | 'closing'
  /**
   * A timeboxed agenda item (backend T1): a `title` and an optional owner
   * who presents it. It never waits for its owner and is never in `pending`;
   * `skip`, `extend_60` and `done` apply to it as to a turn.
   */
  | 'topic';

/** `agenda4meetingus.SlotStatus` at the server's `serverNow`. */
export type MeetingAgendaSlotStatus =
  | 'pending'
  | 'current'
  | 'done'
  /** Skipped and moved to the end: a later attempt exists. */
  | 'skipped'
  /** Never ran: `skipReason` is `master` (second skip) or `no_time`. */
  | 'dropped'
  /** Never started: the structured agenda ended first. */
  | 'cut';

export type MeetingAgendaWaitReason = '' | 'grace' | 'absent' | 'no_fit';
export type MeetingAgendaExpectedState = 'absent' | 'connected' | 'left';
export type MeetingAgendaEarlyEndOutcome =
  | 'pending'
  | 'approved'
  | 'lapsed'
  /** One voter declined: the request closed at once (who declined is never sent). */
  | 'declined'
  /** The request no longer matters (for example the agenda ended first). */
  | 'moot';

/**
 * One slot instance (`TimelineSlot`). Ids are `opening`, `closing`,
 * `turn-<contactId>`, `late-<contactId>` and, for a topic, the product's own
 * item id (`item-<id>` from the room); `(id, attempt)` is unique.
 */
export interface IMeetingAgendaSlot {
  readonly id: string;
  readonly kind: MeetingAgendaSlotKind;
  /**
   * The speaker of a turn (a contact id); who presents a topic, or empty;
   * empty for the opening and the closing.
   */
  readonly ownerId: string;
  /** The plan slot's title (a topic's), left out when empty. */
  readonly title?: string;
  /** 1, then 2 for a turn moved to the end. */
  readonly attempt: number;
  /** A late joiner's turn, appended after the others. */
  readonly late: boolean;
  readonly plannedMs: number;
  readonly extended: boolean;
  readonly status: MeetingAgendaSlotStatus;
  readonly start: string | null;
  readonly end: string | null;
  readonly truncated: boolean;
  /** `absent`, `master` or `no_time`. */
  readonly skipReason: string;
  readonly provisional: boolean;
  /** When a provisional slot becomes final. */
  readonly provisionalUntil: string | null;
  readonly final: boolean;
}

/**
 * A turn that has not started (`PendingTurnDTO`), in the server's order. As
 * the timeline's `next` it may also be a topic: then `kind` is `topic` and
 * `title` its title (both left out for a turn, so a turn's bytes are as
 * before; never set in `pending`, which lists turns only).
 */
export interface IMeetingAgendaPendingTurn {
  readonly slotId: string;
  readonly ownerId: string;
  readonly kind?: MeetingAgendaSlotKind;
  readonly title?: string;
}

/** An end-early request (`TimelineEarlyEnd`). */
export interface IMeetingAgendaEarlyEnd {
  readonly requestedAt: string;
  readonly requestedBy: string;
  readonly lapsesAt: string;
  readonly voters: readonly string[];
  readonly approvals: readonly string[];
  readonly outcome: MeetingAgendaEarlyEndOutcome;
  readonly approvedAt: string | null;
  readonly effectiveAt: string | null;
  /** Who declined, or empty. Mirrored only: the agenda never shows it. */
  readonly declinedBy: string;
  readonly declinedAt: string | null;
}

/** The agenda core's adjustment refusals (`agenda4meetingus.Error`). */
export type MeetingAgendaCoreError =
  | 'unknown_adjustment'
  | 'adjustment_before_start'
  | 'adjustment_after_end'
  | 'unknown_participant'
  | 'not_connected'
  | 'not_master'
  | 'master_already_set'
  | 'already_paused'
  | 'not_paused'
  | 'structured_ended'
  | 'no_current_slot'
  | 'not_a_turn'
  | 'already_extended'
  | 'reorder_mismatch'
  | 'no_end_early_request'
  | 'end_early_in_progress'
  | 'end_early_lapsed'
  | 'already_approved'
  | 'not_eligible'
  | 'not_voter'
  | 'not_speaker'
  /** `early_end_propose` too close to the scheduled end (Grace + 5 s). */
  | 'end_early_too_late'
  | 'invalid_plan';

/**
 * A rejected adjustment of the log (`RejectionDTO`), in the request
 * vocabulary: `kind` is an adjustment kind and `vote` says which answer an
 * `early_end_vote` was.
 */
export interface IMeetingAgendaRejection {
  readonly index: number;
  readonly seq: number;
  readonly kind: MeetingAgendaAdjustKind;
  readonly vote?: MeetingAgendaVoteChoice;
  readonly err: MeetingAgendaCoreError;
}

export interface IMeetingAgendaExpected {
  readonly id: string;
  readonly state: MeetingAgendaExpectedState;
}

/** The timeline (`agenda4meetingus.Timeline`), field for field. */
export interface IMeetingAgendaTimeline {
  readonly serverNow: string;
  /** While paused: `pausedAt`, where every projection is frozen. Else `serverNow`. */
  readonly effectiveNow: string;
  readonly phase: MeetingAgendaPhase;
  readonly provisional: boolean;
  /** A change detector of the timeline (not of the plan or `allowed`: see `etag`). */
  readonly timelineVersion: number;
  readonly needsReview: boolean;
  /** Why `needsReview` (e.g. `plan_changed`: the live plan differs from the pin). */
  readonly reviewReasons: readonly string[];
  readonly paused: boolean;
  readonly pausedAt: string | null;
  /** While paused, the latest instant the pause lasts. */
  readonly pauseEndsAt: string | null;
  /** The meeting master's contact id, or empty. */
  readonly master: string;
  readonly currentIndex: number;
  readonly speaker: string;
  readonly slotElapsedMs: number;
  readonly slotRemainingMs: number;
  readonly meetingElapsedMs: number;
  readonly meetingRemainingMs: number;
  readonly informal: boolean;
  /** The scheduled end of the session (the extension follows it). */
  readonly scheduledEnd: string;
  readonly structuredEnd: string | null;
  /** `plan`, `early_end` or `scheduled_end`. */
  readonly structuredEndedBy: string;
  readonly extensionEnd: string;
  /** The next turn or topic (the first pending one), or `null` when none. */
  readonly next: IMeetingAgendaPendingTurn | null;
  readonly slots: readonly IMeetingAgendaSlot[];
  readonly pending: readonly IMeetingAgendaPendingTurn[];
  readonly earlyEnds: readonly IMeetingAgendaEarlyEnd[];
  readonly unscheduled: readonly string[];
  readonly rejected: readonly IMeetingAgendaRejection[];
  readonly notYetEffective: readonly number[];
  /** Who the room waits for (participant ids), until `waitingUntil`, and why. */
  readonly waitingFor: readonly string[];
  readonly waitingUntil: string | null;
  readonly waitingReason: MeetingAgendaWaitReason;
  readonly expected: readonly IMeetingAgendaExpected[];
  /** Connected people with no turn (a mentor). */
  readonly observers: readonly string[];
}

/** The adjustment kinds of `room_agenda_adjust` (also the keys of `allowed`). */
export type MeetingAgendaAdjustKind =
  | 'extend_60'
  | 'done'
  | 'skip'
  | 'pause'
  | 'resume'
  | 'master_set'
  | 'master_release'
  | 'reorder'
  | 'early_end_propose'
  | 'early_end_vote';

/** Every adjustment kind, in the order the server lists them. */
export const MEETING_AGENDA_ADJUST_KINDS: readonly MeetingAgendaAdjustKind[] = [
  'extend_60',
  'done',
  'skip',
  'pause',
  'resume',
  'master_set',
  'master_release',
  'reorder',
  'early_end_propose',
  'early_end_vote',
];

/**
 * What the viewer could do at the view's instant: each flag is a trial of
 * that adjustment by the viewer through the agenda core. The client offers
 * an action only when its flag is `true` and derives none of them.
 */
export type IMeetingAgendaAllowed = Readonly<
  Record<MeetingAgendaAdjustKind, boolean>
>;

/** Nothing allowed: the state before the first view. */
export const MEETING_AGENDA_NOTHING_ALLOWED: IMeetingAgendaAllowed = {
  extend_60: false,
  done: false,
  skip: false,
  pause: false,
  resume: false,
  master_set: false,
  master_release: false,
  reorder: false,
  early_end_propose: false,
  early_end_vote: false,
};

/** Who is looking: the ids in the timeline are contact ids. */
export interface IMeetingAgendaViewer {
  readonly participantId: string;
}

/** The agenda as one viewer sees it (`room_agenda` 200). */
export interface IMeetingAgendaView {
  readonly viewer: IMeetingAgendaViewer;
  /**
   * The timeline is computed from the plan pinned on the epoch. `false`
   * before the start (the live plan) and after it while no pin exists (then
   * nothing is allowed).
   */
  readonly planPinned: boolean;
  /**
   * The plan source failed before the pin froze: the timeline is the last
   * pin's and every `allowed` flag is `false` (decision 16, R2-M1).
   */
  readonly planUnavailable?: true;
  readonly timeline: IMeetingAgendaTimeline;
  readonly allowed: IMeetingAgendaAllowed;
  /** Changes exactly when anything but the clock readings changes: compare it to skip a re-render. */
  readonly etag: string;
}

/** `room_agenda` when the request carried the current `etag`. */
export interface IMeetingAgendaNotModified {
  readonly notModified: true;
  readonly serverNow: string;
}

/**
 * Why there is no timeline: `not_found` (policy, uniform), or
 * `schedule_unavailable` (the plan is invalid) and `plan_unavailable` (the
 * plan source failed and nothing was pinned), both class `service`.
 */
export type MeetingAgendaViewReason =
  | 'not_found'
  | 'schedule_unavailable'
  | 'plan_unavailable'
  | (string & Record<never, never>);

export interface IMeetingAgendaReasonView {
  readonly reason: MeetingAgendaViewReason;
  /** `policy`, `service` or `retry`. */
  readonly class: 'policy' | 'service' | 'retry' | '';
}

/** A view, or why there is none (the `view` of an adjustment response). */
export type MeetingAgendaViewBody =
  IMeetingAgendaView | IMeetingAgendaReasonView;

/** Every 200 body of `room_agenda`. */
export type MeetingAgendaReadResponse =
  MeetingAgendaViewBody | IMeetingAgendaNotModified;

/** The read request, beside the host's location. */
export interface IMeetingAgendaReadRequest {
  /** The last `etag` seen: the server answers `notModified` when it still holds. */
  readonly etag?: string;
}

export type MeetingAgendaVoteChoice = 'approve' | 'decline';

/** The slot a slot action was meant for (`skip`, `extend_60`, `done`). */
export interface IMeetingAgendaSlotRef {
  readonly id: string;
  readonly attempt: number;
}

/**
 * One adjustment, beside the host's location. Staleness is per kind:
 * `basedOnSlot` for `skip | extend_60 | done`; nothing for
 * `pause | resume | master_set | master_release` (the server checks the
 * current state); `basedOnVersion` for `reorder | early_end_propose`;
 * `vote` and the open request's `requestedAt` for `early_end_vote`.
 */
export interface IMeetingAgendaAdjustRequest {
  /** The idempotency key, `[A-Za-z0-9_-]{16,64}`: a retry reuses it. */
  readonly requestID: string;
  readonly kind: MeetingAgendaAdjustKind;
  readonly basedOnSlot?: IMeetingAgendaSlotRef;
  readonly basedOnVersion?: number;
  readonly vote?: MeetingAgendaVoteChoice;
  readonly requestedAt?: string;
  /** A permutation of `pending[].ownerId` (reorder only). */
  readonly order?: readonly string[];
}

export type MeetingAgendaAdjustOutcome = 'applied' | 'refused' | 'stale';

/** Why a `stale` answer is stale (the view it carries is the fresh one). */
export type MeetingAgendaStaleBecause =
  /** `extend_60 | done | skip`: the current slot is not `basedOnSlot`. */
  | 'speaker_changed'
  /** `master_set | master_release`: the seat is taken / not the viewer's. */
  | 'master_changed'
  /** `pause | resume`: already paused / not paused. */
  | 'paused_changed'
  /** `early_end_propose | early_end_vote`: a proposal is open / not the one voted on. */
  | 'proposal_changed'
  /** `reorder` (`basedOnVersion`), or a proposal while the structured part is not running. */
  | 'timeline_changed';

/** Why an adjustment was refused: a core error, or the room's own reasons. */
export type MeetingAgendaRefusalReason =
  | MeetingAgendaCoreError
  | 'not_found'
  | 'schedule_unavailable'
  /** The plan source failed: nothing can be adjusted until it is back. */
  | 'plan_unavailable'
  /**
   * A budget of the person (or the log) is spent; with `retryAfter` for the
   * `master_set` and proposal cooldowns. Never retried automatically.
   */
  | 'adjustment_limit'
  /** The server could not stamp it in time: retry after `retryAfter`. */
  | 'retry';

/** `room_agenda_adjust` 200. */
export interface IMeetingAgendaAdjustResponse {
  readonly outcome: MeetingAgendaAdjustOutcome;
  /** With `stale` only. */
  readonly staleBecause?: MeetingAgendaStaleBecause;
  readonly reason?: MeetingAgendaRefusalReason;
  /** Whole seconds, at least 1: a `retry` refusal or an `adjustment_limit` cooldown. */
  readonly retryAfter?: number;
  /** The caller's fresh view, or why there is none (`{reason, class}`). */
  readonly view: MeetingAgendaViewBody;
}

/** The error codes of a non-200 answer of either endpoint. */
export type MeetingAgendaHttpError =
  'invalid_request' | 'rate_limited' | 'service_unavailable';

/**
 * What a host's transport throws for a non-200 answer, so the client can
 * back off: `status` (400, 429, 503) and the `Retry-After` header in
 * seconds. Any thrown value without these is a network failure.
 */
export interface IMeetingAgendaTransportError {
  readonly status?: number;
  readonly error?: MeetingAgendaHttpError;
  /** The `Retry-After` header, in seconds. */
  readonly retryAfter?: number;
}

export function isMeetingAgendaView(
  body: MeetingAgendaReadResponse | undefined | null,
): body is IMeetingAgendaView {
  return !!body && 'timeline' in body && !!body.timeline;
}

export function isMeetingAgendaNotModified(
  body: MeetingAgendaReadResponse | undefined | null,
): body is IMeetingAgendaNotModified {
  return !!body && 'notModified' in body && body.notModified === true;
}

/** A `{reason, class}` body: no timeline, and why. */
export function isMeetingAgendaReasonView(
  body: MeetingAgendaReadResponse | undefined | null,
): body is IMeetingAgendaReasonView {
  return (
    !!body &&
    !isMeetingAgendaView(body) &&
    !isMeetingAgendaNotModified(body) &&
    'reason' in body &&
    typeof body.reason === 'string' &&
    !!body.reason
  );
}

/**
 * The plan source failed (decision 16): a `plan_unavailable` body, or a view
 * with `planUnavailable` (the last pin's timeline, nothing allowed).
 */
export function isMeetingAgendaPlanUnavailable(
  body: MeetingAgendaReadResponse | undefined | null,
): boolean {
  if (isMeetingAgendaView(body)) return body.planUnavailable === true;
  return isMeetingAgendaReasonView(body) && body.reason === 'plan_unavailable';
}
