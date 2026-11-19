/**
 * The mirror against the backend's goldens (`./testdata`, copied byte for
 * byte from sneat-work `roomagenda4meetingus/testdata` and
 * `agenda4meetingus/testdata`, see its README): every body
 * classifies with the guards, every key and value is declared by the mirror
 * (a structural walk that fails on any key the mirror lacks), and the step
 * function runs on the golden timelines. The key and value lists below are
 * typed so that they must equal the mirror's types exactly: a field added to
 * or removed from a type without updating its list fails to compile.
 */
import adjustGolden from './testdata/agenda-adjust-wire.json';
import itemsGolden from './testdata/agenda-view-items-wire.json';
import viewGolden from './testdata/agenda-view-wire.json';
import timelineGolden from './testdata/timeline-wire.json';
import topicsGolden from './testdata/timeline-wire-topics.json';
import { agendaRows, agendaStep } from './meeting-agenda-timeline';
import {
  IMeetingAgendaAdjustResponse,
  IMeetingAgendaEarlyEnd,
  IMeetingAgendaExpected,
  IMeetingAgendaNotModified,
  IMeetingAgendaPendingTurn,
  IMeetingAgendaReasonView,
  IMeetingAgendaRejection,
  IMeetingAgendaSlot,
  IMeetingAgendaTimeline,
  IMeetingAgendaView,
  IMeetingAgendaViewer,
  MEETING_AGENDA_ADJUST_KINDS,
  MeetingAgendaAdjustKind,
  MeetingAgendaAdjustOutcome,
  MeetingAgendaCoreError,
  MeetingAgendaEarlyEndOutcome,
  MeetingAgendaExpectedState,
  MeetingAgendaPhase,
  MeetingAgendaReadResponse,
  MeetingAgendaRefusalReason,
  MeetingAgendaSlotKind,
  MeetingAgendaSlotStatus,
  MeetingAgendaStaleBecause,
  MeetingAgendaViewReason,
  MeetingAgendaVoteChoice,
  MeetingAgendaWaitReason,
  isMeetingAgendaNotModified,
  isMeetingAgendaPlanUnavailable,
  isMeetingAgendaReasonView,
  isMeetingAgendaView,
} from './meeting-agenda-wire';

/** Every member of a string union, exactly (a missing or extra one fails to compile). */
const members = <U extends string>(all: Record<U, true>): readonly U[] =>
  Object.keys(all) as U[];

const PHASES = members<MeetingAgendaPhase>({
  not_started: true,
  structured: true,
  waiting: true,
  informal: true,
  extension: true,
  closed: true,
});
const SLOT_KINDS = members<MeetingAgendaSlotKind>({
  opening: true,
  turn: true,
  closing: true,
  topic: true,
});
const SLOT_STATUSES = members<MeetingAgendaSlotStatus>({
  pending: true,
  current: true,
  done: true,
  skipped: true,
  dropped: true,
  cut: true,
});
const WAIT_REASONS = members<MeetingAgendaWaitReason>({
  '': true,
  grace: true,
  absent: true,
  no_fit: true,
});
const EXPECTED_STATES = members<MeetingAgendaExpectedState>({
  absent: true,
  connected: true,
  left: true,
});
const EARLY_END_OUTCOMES = members<MeetingAgendaEarlyEndOutcome>({
  pending: true,
  approved: true,
  lapsed: true,
  declined: true,
  moot: true,
});
const ADJUST_KINDS = members<MeetingAgendaAdjustKind>({
  extend_60: true,
  done: true,
  skip: true,
  pause: true,
  resume: true,
  master_set: true,
  master_release: true,
  reorder: true,
  early_end_propose: true,
  early_end_vote: true,
});
const VOTES = members<MeetingAgendaVoteChoice>({
  approve: true,
  decline: true,
});
const CORE_ERRORS = members<MeetingAgendaCoreError>({
  unknown_adjustment: true,
  adjustment_before_start: true,
  adjustment_after_end: true,
  unknown_participant: true,
  not_connected: true,
  not_master: true,
  master_already_set: true,
  already_paused: true,
  not_paused: true,
  structured_ended: true,
  no_current_slot: true,
  not_a_turn: true,
  already_extended: true,
  reorder_mismatch: true,
  no_end_early_request: true,
  end_early_in_progress: true,
  end_early_lapsed: true,
  already_approved: true,
  not_eligible: true,
  not_voter: true,
  not_speaker: true,
  end_early_too_late: true,
  invalid_plan: true,
});
const OUTCOMES = members<MeetingAgendaAdjustOutcome>({
  applied: true,
  refused: true,
  stale: true,
});
const STALE_BECAUSE = members<MeetingAgendaStaleBecause>({
  speaker_changed: true,
  master_changed: true,
  paused_changed: true,
  proposal_changed: true,
  timeline_changed: true,
});
/** The room's own refusals, beside the core's errors. */
const ROOM_REFUSALS = members<
  Exclude<MeetingAgendaRefusalReason, MeetingAgendaCoreError>
>({
  not_found: true,
  schedule_unavailable: true,
  plan_unavailable: true,
  adjustment_limit: true,
  retry: true,
});
const REFUSALS: readonly MeetingAgendaRefusalReason[] = [
  ...CORE_ERRORS,
  ...ROOM_REFUSALS,
];
/** The reasons the backend documents (`MeetingAgendaViewReason` stays open). */
const VIEW_REASONS: readonly MeetingAgendaViewReason[] = [
  'not_found',
  'schedule_unavailable',
  'plan_unavailable',
];
const CLASSES = members<IMeetingAgendaReasonView['class']>({
  policy: true,
  service: true,
  retry: true,
  '': true,
});

/** What a value must be. */
type Field =
  | 'string'
  | 'number'
  | 'boolean'
  | 'true'
  | { readonly enum: readonly string[] }
  | { readonly nullable: Field }
  | { readonly array: Field }
  | { readonly oneOf: readonly Field[] }
  | IObj;

interface IObj {
  readonly obj: Readonly<Record<string, readonly [Field, boolean]>>;
}

/**
 * The fields of `T`, each with whether it is optional: the keys and their
 * optionality must equal `T`'s exactly, or this fails to compile.
 */
type Shape<T> = {
  readonly [K in keyof T]-?: readonly [
    Field,
    Record<never, never> extends Pick<T, K> ? true : false,
  ];
};
const obj = <T>(fields: Shape<T>): IObj => ({ obj: fields });

const instant: Field = { nullable: 'string' };
const strings: Field = { array: 'string' };
const oneOf = (list: readonly string[]): Field => ({ enum: list });

const VIEWER = obj<IMeetingAgendaViewer>({ participantId: ['string', false] });
const PENDING_TURN = obj<IMeetingAgendaPendingTurn>({
  slotId: ['string', false],
  ownerId: ['string', false],
  kind: [oneOf(SLOT_KINDS), true],
  title: ['string', true],
});
const SLOT = obj<IMeetingAgendaSlot>({
  id: ['string', false],
  kind: [oneOf(SLOT_KINDS), false],
  ownerId: ['string', false],
  title: ['string', true],
  attempt: ['number', false],
  late: ['boolean', false],
  plannedMs: ['number', false],
  extended: ['boolean', false],
  status: [oneOf(SLOT_STATUSES), false],
  start: [instant, false],
  end: [instant, false],
  truncated: ['boolean', false],
  skipReason: ['string', false],
  provisional: ['boolean', false],
  provisionalUntil: [instant, false],
  final: ['boolean', false],
});
const EARLY_END = obj<IMeetingAgendaEarlyEnd>({
  requestedAt: ['string', false],
  requestedBy: ['string', false],
  lapsesAt: ['string', false],
  voters: [strings, false],
  approvals: [strings, false],
  outcome: [oneOf(EARLY_END_OUTCOMES), false],
  approvedAt: [instant, false],
  effectiveAt: [instant, false],
  declinedBy: ['string', false],
  declinedAt: [instant, false],
});
const REJECTION = obj<IMeetingAgendaRejection>({
  index: ['number', false],
  seq: ['number', false],
  kind: [oneOf(ADJUST_KINDS), false],
  vote: [oneOf(VOTES), true],
  err: [oneOf(CORE_ERRORS), false],
});
const EXPECTED = obj<IMeetingAgendaExpected>({
  id: ['string', false],
  state: [oneOf(EXPECTED_STATES), false],
});
const TIMELINE = obj<IMeetingAgendaTimeline>({
  serverNow: ['string', false],
  effectiveNow: ['string', false],
  phase: [oneOf(PHASES), false],
  provisional: ['boolean', false],
  timelineVersion: ['number', false],
  needsReview: ['boolean', false],
  reviewReasons: [strings, false],
  paused: ['boolean', false],
  pausedAt: [instant, false],
  pauseEndsAt: [instant, false],
  master: ['string', false],
  currentIndex: ['number', false],
  speaker: ['string', false],
  slotElapsedMs: ['number', false],
  slotRemainingMs: ['number', false],
  meetingElapsedMs: ['number', false],
  meetingRemainingMs: ['number', false],
  informal: ['boolean', false],
  scheduledEnd: ['string', false],
  structuredEnd: [instant, false],
  structuredEndedBy: ['string', false],
  extensionEnd: ['string', false],
  next: [{ nullable: PENDING_TURN }, false],
  slots: [{ array: SLOT }, false],
  pending: [{ array: PENDING_TURN }, false],
  earlyEnds: [{ array: EARLY_END }, false],
  unscheduled: [strings, false],
  rejected: [{ array: REJECTION }, false],
  notYetEffective: [{ array: 'number' }, false],
  waitingFor: [strings, false],
  waitingUntil: [instant, false],
  waitingReason: [oneOf(WAIT_REASONS), false],
  expected: [{ array: EXPECTED }, false],
  observers: [strings, false],
});
const ALLOWED: IObj = {
  obj: Object.fromEntries(
    MEETING_AGENDA_ADJUST_KINDS.map((k) => [k, ['boolean', false] as const]),
  ),
};
const VIEW = obj<IMeetingAgendaView>({
  viewer: [VIEWER, false],
  planPinned: ['boolean', false],
  planUnavailable: ['true', true],
  timeline: [TIMELINE, false],
  allowed: [ALLOWED, false],
  etag: ['string', false],
});
const NOT_MODIFIED = obj<IMeetingAgendaNotModified>({
  notModified: ['true', false],
  serverNow: ['string', false],
});
const REASON_VIEW = obj<IMeetingAgendaReasonView>({
  reason: [oneOf(VIEW_REASONS), false],
  class: [oneOf(CLASSES), false],
});
const ADJUST_RESPONSE = obj<IMeetingAgendaAdjustResponse>({
  outcome: [oneOf(OUTCOMES), false],
  staleBecause: [oneOf(STALE_BECAUSE), true],
  reason: [oneOf(REFUSALS), true],
  retryAfter: ['number', true],
  view: [{ oneOf: [VIEW, REASON_VIEW] }, false],
});

/** Every way `value` differs from `f`, as `path: problem`. */
function check(value: unknown, f: Field, path: string): string[] {
  if (typeof f === 'string') {
    if (f === 'true') return value === true ? [] : [`${path}: not true`];
    return typeof value === f ? [] : [`${path}: not a ${f}`];
  }
  if ('enum' in f) {
    return typeof value === 'string' && f.enum.includes(value)
      ? []
      : [`${path}: ${JSON.stringify(value)} is not in the mirror's union`];
  }
  if ('nullable' in f) {
    return value === null ? [] : check(value, f.nullable, path);
  }
  if ('array' in f) {
    if (!Array.isArray(value)) return [`${path}: not an array`];
    return value.flatMap((v, i) => check(v, f.array, `${path}[${i}]`));
  }
  if ('oneOf' in f) {
    const tries = f.oneOf.map((g) => check(value, g, path));
    return tries.some((t) => !t.length) ? [] : tries.flat();
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return [`${path}: not an object`];
  }
  const o = value as Record<string, unknown>;
  const errors = Object.keys(o)
    .filter((k) => !(k in f.obj))
    .map((k) => `${path}.${k}: not declared by the mirror`);
  for (const [k, [g, optional]] of Object.entries(f.obj)) {
    if (!(k in o)) {
      if (!optional) errors.push(`${path}.${k}: missing`);
      continue;
    }
    errors.push(...check(o[k], g, `${path}.${k}`));
  }
  return errors;
}

type Body = MeetingAgendaReadResponse;
const views = viewGolden as unknown as Record<keyof typeof viewGolden, Body>;
const adjusts = adjustGolden as unknown as Record<
  keyof typeof adjustGolden,
  IMeetingAgendaAdjustResponse
>;
const theView = views.view as IMeetingAgendaView;
/** Every view the goldens carry, read and adjust alike. */
const allViews: [string, IMeetingAgendaView][] = [
  ['view', theView],
  ...Object.entries(adjusts)
    .filter(([, r]) => isMeetingAgendaView(r.view))
    .map(([k, r]): [string, IMeetingAgendaView] => [
      `adjust.${k}`,
      r.view as IMeetingAgendaView,
    ]),
];

describe('the agenda wire mirror against the backend goldens', () => {
  it('carries the documented bodies', () => {
    expect(Object.keys(itemsGolden)).toEqual([
      'view',
      'doneRefused',
      'skipApplied',
    ]);
    expect(Object.keys(viewGolden)).toEqual([
      'view',
      'notModified',
      'notFound',
      'scheduleUnavailable',
      'planUnavailable',
    ]);
    expect(Object.keys(adjustGolden)).toEqual([
      'applied',
      'stale',
      'refused',
      'cooldown',
      'planUnavailable',
    ]);
    expect(allViews.length).toBe(5);
  });

  it('classifies every read body with the guards', () => {
    const kind = (b: Body) =>
      [
        isMeetingAgendaView(b) && 'view',
        isMeetingAgendaNotModified(b) && 'notModified',
        isMeetingAgendaReasonView(b) && 'reason',
      ].filter(Boolean);
    expect(kind(views.view)).toEqual(['view']);
    expect(kind(views.notModified)).toEqual(['notModified']);
    for (const b of [
      views.notFound,
      views.scheduleUnavailable,
      views.planUnavailable,
    ]) {
      expect(kind(b)).toEqual(['reason']);
    }
    expect(kind(adjusts.planUnavailable.view)).toEqual(['reason']);
    for (const [, v] of allViews) expect(kind(v)).toEqual(['view']);
    for (const b of [null, undefined]) expect(kind(b as never)).toEqual([]);
  });

  it('tells plan_unavailable apart, as a body and as an adjustment’s view', () => {
    expect(isMeetingAgendaPlanUnavailable(views.planUnavailable)).toBe(true);
    expect(isMeetingAgendaPlanUnavailable(adjusts.planUnavailable.view)).toBe(
      true,
    );
    expect(adjusts.planUnavailable.reason).toBe('plan_unavailable');
    for (const b of [
      views.view,
      views.notModified,
      views.notFound,
      views.scheduleUnavailable,
    ]) {
      expect(isMeetingAgendaPlanUnavailable(b)).toBe(false);
    }
    // A pin's timeline with the plan source down (no golden for it yet).
    expect(
      isMeetingAgendaPlanUnavailable({ ...theView, planUnavailable: true }),
    ).toBe(true);
  });

  it('declares every key and value of every body (nothing more, nothing missing)', () => {
    const errors = [
      ...check(views.view, VIEW, 'view'),
      ...check(views.notModified, NOT_MODIFIED, 'notModified'),
      ...check(views.notFound, REASON_VIEW, 'notFound'),
      ...check(views.scheduleUnavailable, REASON_VIEW, 'scheduleUnavailable'),
      ...check(views.planUnavailable, REASON_VIEW, 'planUnavailable'),
      ...Object.entries(adjusts).flatMap(([k, r]) =>
        check(r, ADJUST_RESPONSE, `adjust.${k}`),
      ),
    ];
    expect(errors).toEqual([]);
  });

  it('the structural walk fails on what the mirror does not declare', () => {
    const bad = {
      ...theView,
      extra: 1,
      timeline: { ...theView.timeline, next: 'c-u1', phase: 'later' },
    };
    expect(check(bad, VIEW, 'view')).toEqual([
      'view.extra: not declared by the mirror',
      'view.timeline.phase: "later" is not in the mirror\'s union',
      'view.timeline.next: not an object',
    ]);
    const noPin = Object.fromEntries(
      Object.entries(theView).filter(([k]) => k !== 'planPinned'),
    );
    expect(check(noPin, VIEW, 'view')).toEqual(['view.planPinned: missing']);
  });

  it('allowed has exactly the adjustment kinds, in the server’s order', () => {
    expect([...MEETING_AGENDA_ADJUST_KINDS]).toEqual([...ADJUST_KINDS]);
    for (const [, v] of allViews) {
      expect(Object.keys(v.allowed)).toEqual([...MEETING_AGENDA_ADJUST_KINDS]);
    }
  });

  it('every adjust outcome, staleBecause and reason is in the mirror’s unions', () => {
    const responses = Object.values(adjusts);
    expect(responses.map((r) => r.outcome)).toEqual([
      'applied',
      'stale',
      'refused',
      'refused',
      'refused',
    ]);
    for (const r of responses) {
      expect(OUTCOMES).toContain(r.outcome);
      if (r.staleBecause) expect(STALE_BECAUSE).toContain(r.staleBecause);
      if (r.reason) expect(REFUSALS).toContain(r.reason);
      // staleBecause comes with stale only.
      expect(r.staleBecause !== undefined).toBe(r.outcome === 'stale');
    }
    expect(adjusts.stale.staleBecause).toBe('speaker_changed');
    expect(adjusts.cooldown).toMatchObject({
      reason: 'adjustment_limit',
      retryAfter: 30,
    });
    for (const b of [
      views.notFound,
      views.scheduleUnavailable,
      views.planUnavailable,
    ]) {
      expect(VIEW_REASONS).toContain((b as IMeetingAgendaReasonView).reason);
    }
    expect(views.planUnavailable).toEqual({
      reason: 'plan_unavailable',
      class: 'service',
    });
  });

  it('planPinned is on the view beside viewer, not in the timeline', () => {
    for (const [, v] of allViews) {
      expect(Object.keys(v).slice(0, 2)).toEqual(['viewer', 'planPinned']);
      expect('planPinned' in v.timeline).toBe(false);
    }
  });

  it('agendaStep runs on every golden timeline and names the next speaker from next.ownerId', () => {
    for (const [name, v] of allViews) {
      const tl = v.timeline;
      const me = v.viewer.participantId;
      const step = agendaStep(tl, Date.parse(tl.serverNow), 0, me);
      expect(step, name).toMatchObject({
        kind: 'turn',
        speaker: tl.speaker,
        index: tl.currentIndex,
        next: tl.next?.ownerId,
      });
      expect(step.next, name).toBe('c-u1');
      expect(agendaRows(tl, step).map((r) => r.state)).toEqual([
        'done',
        'current',
        'upcoming',
        'upcoming',
        'upcoming',
      ]);
    }
  });
});

/** A plan with agenda items: `kind: "topic"` slots with a `title` (backend T1, B1). */
describe('the agenda wire mirror against the topic goldens', () => {
  const items = itemsGolden as unknown as {
    view: IMeetingAgendaView;
    doneRefused: IMeetingAgendaAdjustResponse;
    skipApplied: IMeetingAgendaAdjustResponse;
  };
  const topics = topicsGolden as unknown as IMeetingAgendaTimeline;
  const plain = timelineGolden as unknown as IMeetingAgendaTimeline;
  const stepAt = (tl: IMeetingAgendaTimeline, me?: string) =>
    agendaStep(tl, Date.parse(tl.serverNow), 0, me);

  it('declares every key and value of the topic bodies and timelines', () => {
    expect(items.doneRefused).toMatchObject({
      outcome: 'refused',
      reason: 'not_speaker',
    });
    expect(items.skipApplied.outcome).toBe('applied');
    const errors = [
      ...check(items.view, VIEW, 'items.view'),
      ...check(items.doneRefused, ADJUST_RESPONSE, 'items.doneRefused'),
      ...check(items.skipApplied, ADJUST_RESPONSE, 'items.skipApplied'),
      ...check(topics, TIMELINE, 'timeline-wire-topics'),
      ...check(plain, TIMELINE, 'timeline-wire'),
    ];
    expect(errors).toEqual([]);
  });

  it('a timeline without topics keeps its bytes: no title, no next kind', () => {
    for (const s of [...theView.timeline.slots, ...plain.slots]) {
      expect('title' in s).toBe(false);
    }
    expect(theView.timeline.next).toEqual({
      slotId: 'turn-c-u1',
      ownerId: 'c-u1',
    });
  });

  it('a running topic shows its title and its own countdown, never "ended"', () => {
    const step = stepAt(items.view.timeline, items.view.viewer.participantId);
    expect(step).toMatchObject({
      kind: 'topic',
      index: 1,
      slotKey: 'item-budget#1',
      title: 'Budget',
      presenter: 'c-u1',
      remainingMs: 299000,
      elapsedMs: 1000,
      nextTopic: 'Hiring',
    });
    // A topic's owner presents it; the agenda never calls it their turn,
    // and the next item is a topic, not a speaker.
    expect(step.speaker).toBeUndefined();
    expect(step.next).toBeUndefined();
    // Projected past the server's current topic: the next one, by title.
    const projected = agendaStep(
      items.view.timeline,
      Date.parse('2027-01-15T09:06:30.000Z'),
    );
    expect(projected).toMatchObject({
      kind: 'topic',
      title: 'Hiring',
      presenter: undefined,
      provisional: true,
      nextTopic: 'Any other business',
    });
    expect(agendaRows(items.view.timeline, step).map((r) => r.state)).toEqual([
      'done',
      'current',
      'upcoming',
      'upcoming',
      'upcoming',
    ]);
  });

  it('follows the server after a skipped topic, and an ownerless one has no presenter', () => {
    const v = items.skipApplied.view as IMeetingAgendaView;
    const step = stepAt(v.timeline, v.viewer.participantId);
    expect(step).toMatchObject({
      kind: 'topic',
      title: 'Hiring',
      presenter: undefined,
      remainingMs: 240000,
      nextTopic: 'Any other business',
    });
    expect(agendaRows(v.timeline, step).map((r) => r.state)).toEqual([
      'done',
      'skipped',
      'current',
      'upcoming',
      'upcoming',
      'upcoming',
    ]);
  });

  it('pending lists turns only: no kind or title there, in any golden', () => {
    const timelines = [
      items.view.timeline,
      (items.skipApplied.view as IMeetingAgendaView).timeline,
      topics,
      plain,
      ...allViews.map(([, v]) => v.timeline),
    ];
    for (const tl of timelines) {
      for (const p of tl.pending) {
        expect('kind' in p || 'title' in p).toBe(false);
      }
    }
  });

  it('a slot kind this client does not know runs as an item, never as "ended"', () => {
    const tl = items.view.timeline;
    const odd = {
      ...tl,
      slots: tl.slots.map((s) =>
        s.id === 'item-budget' ? { ...s, kind: 'break' as never } : s,
      ),
      next: {
        slotId: 'x',
        ownerId: 'c-u1',
        kind: 'break' as never,
        title: 'Tea',
      },
    };
    const step = stepAt(odd);
    expect(step).toMatchObject({
      kind: 'topic',
      title: 'Budget',
      remainingMs: 299000,
      nextTopic: 'Tea',
    });
    expect(step.next).toBeUndefined();
  });

  it('a topic between turns: the core’s own topic timeline', () => {
    const step = stepAt(topics);
    expect(step).toMatchObject({
      kind: 'topic',
      title: 'Budget',
      presenter: 'M',
      remainingMs: 130000,
      nextTopic: 'Hiring',
    });
    expect(agendaRows(topics, step).map((r) => r.state)).toEqual([
      'done',
      'done',
      'current',
      'upcoming',
      'dropped',
      'upcoming',
    ]);
    // Past the topic's end the projection moves to the next topic, no wait.
    const later = agendaStep(topics, Date.parse('2026-11-12T19:06:00.000Z'));
    expect(later).toMatchObject({
      kind: 'topic',
      title: 'Hiring',
      provisional: true,
      remainingMs: 180000,
    });
  });
});
