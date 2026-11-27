/**
 * The consent mirror against the backend's goldens (`./testdata`, copied
 * byte for byte from sneat-work `roomconsent4meetingus/testdata`): every
 * body classifies with the guards, every key and value is declared by the
 * mirror and every key the mirror requires is there (a structural walk),
 * every key the mirror declares appears in some golden (or is listed as not
 * covered yet), and the disclosure hash reproduces every vector and every
 * golden view's hash. The key and value lists are typed so that they must
 * equal the mirror's types exactly: a field added to or removed from a type
 * without updating its list fails to compile.
 */
import { webcrypto } from 'node:crypto';
import answerGolden from './testdata/consent-answer-wire.json';
import viewGolden from './testdata/consent-view-wire.json';
import hashGolden from './testdata/disclosure-hash-vectors.json';
import { IMeetingConsentFacts, MeetingConsentKind } from './meeting-consent';
import {
  IMeetingConsentAnswerRequest,
  IMeetingConsentAnswerResponse,
  IMeetingConsentAskRequest,
  IMeetingConsentAskResponse,
  IMeetingConsentHashInput,
  IMeetingConsentLocation,
  IMeetingConsentNotModified,
  IMeetingConsentOccurrence,
  IMeetingConsentReasonView,
  IMeetingConsentView,
  IMeetingConsentWireDisclosure,
  IMeetingConsentWireDisclosureRef,
  IMeetingConsentWireRequest,
  MEETING_CONSENT_HASH_SCHEME,
  MeetingConsentAnswerOutcome,
  MeetingConsentAskOutcome,
  MeetingConsentReadResponse,
  MeetingConsentReason,
  MeetingConsentScope,
  MeetingConsentWireChoice,
  MeetingConsentWireMine,
  MeetingConsentWireRecording,
  isMeetingConsentNotModified,
  isMeetingConsentReasonView,
  isMeetingConsentView,
  meetingConsentCanonical,
  meetingConsentDisclosureHash,
  meetingConsentDisclosureRef,
  meetingConsentWireTime,
} from './meeting-consent-wire';

/** Every member of a string union, exactly (a missing or extra one fails to compile). */
const members = <U extends string>(all: Record<U, true>): readonly U[] =>
  Object.keys(all) as U[];

const KINDS = members<MeetingConsentKind>({ group: true, one_to_one: true });
const SCOPES = members<MeetingConsentScope>({ series: true, call: true });
const MINES = members<MeetingConsentWireMine>({
  none: true,
  answer_needed: true,
  yes_series: true,
  yes_call: true,
  no_series: true,
  no_call: true,
  series_except_call: true,
  withdrawn: true,
});
const RECORDINGS = members<MeetingConsentWireRecording>({
  off: true,
  waiting: true,
  starting: true,
  recording: true,
  stopping: true,
  failed: true,
});
const REASONS = members<MeetingConsentReason>({
  consent_unavailable: true,
  wording_unsupported: true,
  stale_disclosure: true,
  state_changed: true,
  no_request: true,
  scope_not_offered: true,
  not_allowed: true,
  request_open: true,
  request_limit: true,
  request_conflict: true,
  room_busy: true,
  not_found: true,
});
const CHOICES = members<MeetingConsentWireChoice>({
  yes_series: true,
  yes_call: true,
  no_series: true,
  no_call: true,
  withdraw_series: true,
  withdraw_call: true,
});
const ASK_OUTCOMES = members<MeetingConsentAskOutcome>({
  requested: true,
  refused: true,
});
const ANSWER_OUTCOMES = members<MeetingConsentAnswerOutcome>({
  recorded: true,
  replayed: true,
  refused: true,
});
const VIEW_REASONS = members<NonNullable<IMeetingConsentView['reason']>>({
  wording_unsupported: true,
});
const REASON_ONLY = members<IMeetingConsentReasonView['reason']>({
  not_found: true,
  consent_unavailable: true,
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
  readonly name: string;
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
const obj = <T>(name: string, fields: Shape<T>): IObj => ({
  name,
  obj: fields,
});
const oneOf = (list: readonly string[]): Field => ({ enum: list });

/** The CommittedMe wording's facts (the goldens' product): exactly `IMeetingConsentFacts`. */
const FACTS = obj<IMeetingConsentFacts>('facts', {
  company: ['string', false],
  moderators: ['string', false],
  privacyEmail: ['string', false],
  groupName: ['string', false],
  approver: [oneOf(['mentor', 'creator']), false],
  missedMembersCanWatch: ['boolean', false],
  oneToOne: ['boolean', false],
});
const DISCLOSURE = obj<IMeetingConsentWireDisclosure>('disclosure', {
  wordingId: ['string', false],
  locale: ['string', false],
  version: ['number', false],
  hash: ['string', false],
  kind: [oneOf(KINDS), false],
  facts: [FACTS, false],
  textDigest: ['string', true],
});
const DISCLOSURE_REF = obj<IMeetingConsentWireDisclosureRef>('disclosureRef', {
  wordingId: ['string', false],
  locale: ['string', false],
  version: ['number', false],
  hash: ['string', false],
  kind: [oneOf(KINDS), false],
});
const OCCURRENCE = obj<IMeetingConsentOccurrence>('occurrence', {
  id: ['string', false],
  revision: ['string', false],
  start: ['string', false],
});
const REQUEST = obj<IMeetingConsentWireRequest>('request', {
  requestId: ['string', false],
  scope: [oneOf(SCOPES), false],
  askedBy: ['string', false],
  occurrenceId: ['string', false],
  occurrenceStart: ['string', false],
  disclosure: [{ nullable: DISCLOSURE }, false],
});
const VIEW = obj<IMeetingConsentView>('view', {
  reason: [oneOf(VIEW_REASONS), true],
  disclosure: [{ nullable: DISCLOSURE }, false],
  locales: [{ array: 'string' }, false],
  occurrence: [{ nullable: OCCURRENCE }, false],
  request: [{ nullable: REQUEST }, false],
  mine: [oneOf(MINES), false],
  basedOnSeq: ['number', false],
  recording: [oneOf(RECORDINGS), false],
  canRequest: ['boolean', false],
  canControlRecording: ['boolean', false],
  etag: ['string', true],
  mineHeld: ['boolean', true],
});
const NOT_MODIFIED = obj<IMeetingConsentNotModified>('notModified', {
  notModified: ['true', false],
});
const REASON_VIEW = obj<IMeetingConsentReasonView>('reasonView', {
  reason: [oneOf(REASON_ONLY), false],
});
const LOCATION: Shape<IMeetingConsentLocation> = {
  product: ['string', false],
  spaceID: ['string', false],
  meetingID: ['string', false],
};
const ASK_BODY = obj<IMeetingConsentLocation & IMeetingConsentAskRequest>(
  'askBody',
  {
    ...LOCATION,
    requestID: ['string', false],
    scope: [oneOf(SCOPES), false],
    locale: ['string', true],
  },
);
const ASK_RESPONSE = obj<IMeetingConsentAskResponse>('askResponse', {
  outcome: [oneOf(ASK_OUTCOMES), false],
  reason: [oneOf(REASONS), true],
  view: [{ oneOf: [VIEW, REASON_VIEW] }, false],
});
const ANSWER_BODY = obj<IMeetingConsentLocation & IMeetingConsentAnswerRequest>(
  'answerBody',
  {
    ...LOCATION,
    requestId: ['string', true],
    choice: [oneOf(CHOICES), false],
    basedOnSeq: ['number', false],
    disclosure: [DISCLOSURE_REF, false],
    occurrence: [OCCURRENCE, false],
  },
);
const ANSWER_RESPONSE = obj<IMeetingConsentAnswerResponse>('answerResponse', {
  outcome: [oneOf(ANSWER_OUTCOMES), false],
  reason: [oneOf(REASONS), true],
  recordedAs: [oneOf(CHOICES), true],
  mismatch: ['true', true],
  view: [{ oneOf: [VIEW, REASON_VIEW] }, false],
});

/** Every `shape.key` a walk saw (to show that each declared key is in some golden). */
const seen = new Set<string>();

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
    const e = check(o[k], g, `${path}.${k}`);
    if (!e.length) seen.add(`${f.name}.${k}`);
    errors.push(...e);
  }
  return errors;
}

type Views = typeof viewGolden;
type Answers = typeof answerGolden;
const views = viewGolden as unknown as Record<
  keyof Views,
  MeetingConsentReadResponse
>;
const answers = answerGolden as unknown as Record<keyof Answers, unknown>;
const view = (k: keyof Views) => views[k] as IMeetingConsentView;
const answerRes = (k: keyof Answers) =>
  answers[k] as IMeetingConsentAnswerResponse;
const answerBody = (k: keyof Answers) =>
  answers[k] as IMeetingConsentLocation & IMeetingConsentAnswerRequest;

const VIEW_BODIES = [
  'fresh',
  'open',
  'wordingUnsupported',
  'callRequest',
] as const;
const ASK_RESPONSES = ['requested', 'requestRefused'] as const;
const ANSWER_BODIES = [
  'yesBody',
  'staleBody',
  'noBody',
  'yesCallBody',
  'movedBody',
] as const;
const ANSWER_RESPONSES = [
  'recorded',
  'replayed',
  'refused',
  'noMismatched',
  'recordedCall',
  'movedRefused',
] as const;

/** Every check over every golden body. */
function checkAll(): string[] {
  return [
    ...VIEW_BODIES.flatMap((k) => check(views[k], VIEW, k)),
    ...check(views.notModified, NOT_MODIFIED, 'notModified'),
    ...check(views.notFound, REASON_VIEW, 'notFound'),
    ...check(views.consentUnavailable, REASON_VIEW, 'consentUnavailable'),
    ...check(views.requestBody, ASK_BODY, 'requestBody'),
    ...ASK_RESPONSES.flatMap((k) => check(views[k], ASK_RESPONSE, k)),
    ...ANSWER_BODIES.flatMap((k) => check(answers[k], ANSWER_BODY, k)),
    ...ANSWER_RESPONSES.flatMap((k) => check(answers[k], ANSWER_RESPONSE, k)),
  ];
}

/** Declared keys no golden carries yet (the server can send them; no golden shows them). */
const NOT_IN_GOLDENS = [
  // The server sends both since after the goldens copied here (dd5f065):
  // its own goldens for them (consent-view-text-digest-wire.json,
  // consent-view-held-wire.json) are not copied yet (the re-sync waits for
  // the consent storage to be settled).
  'disclosure.textDigest',
  'view.mineHeld',
  'askBody.locale',
  'answerResponse.recordedAs',
];

describe('the consent wire mirror against the backend goldens', () => {
  it('carries the documented bodies', () => {
    expect(Object.keys(viewGolden)).toEqual([
      'fresh',
      'open',
      'notModified',
      'wordingUnsupported',
      'notFound',
      'consentUnavailable',
      'requestBody',
      'requested',
      'requestRefused',
      'callRequest',
    ]);
    expect(Object.keys(answerGolden)).toEqual([
      'yesBody',
      'recorded',
      'replayed',
      'staleBody',
      'refused',
      'noBody',
      'noMismatched',
      'yesCallBody',
      'recordedCall',
      'movedBody',
      'movedRefused',
    ]);
  });

  it('classifies every read body with the guards', () => {
    const kind = (b: MeetingConsentReadResponse) =>
      [
        isMeetingConsentView(b) && 'view',
        isMeetingConsentNotModified(b) && 'notModified',
        isMeetingConsentReasonView(b) && 'reason',
      ].filter(Boolean);
    for (const k of VIEW_BODIES) expect(kind(views[k]), k).toEqual(['view']);
    expect(kind(views.notModified)).toEqual(['notModified']);
    expect(kind(views.notFound)).toEqual(['reason']);
    expect(kind(views.consentUnavailable)).toEqual(['reason']);
    for (const k of ANSWER_RESPONSES) {
      expect(kind(answerRes(k).view), k).toEqual(['view']);
    }
    for (const b of [null, undefined]) expect(kind(b as never)).toEqual([]);
  });

  it('declares every key and value of every body, and every required key is there', () => {
    expect(checkAll()).toEqual([]);
  });

  it('every key the mirror declares appears in some golden (or is listed as not covered)', () => {
    seen.clear();
    checkAll();
    const declared = [
      FACTS,
      DISCLOSURE,
      DISCLOSURE_REF,
      OCCURRENCE,
      REQUEST,
      VIEW,
      NOT_MODIFIED,
      REASON_VIEW,
      ASK_BODY,
      ASK_RESPONSE,
      ANSWER_BODY,
      ANSWER_RESPONSE,
    ].flatMap((s) => Object.keys(s.obj).map((k) => `${s.name}.${k}`));
    const missing = declared.filter((k) => !seen.has(k));
    expect(missing).toEqual(NOT_IN_GOLDENS);
  });

  it('the structural walk fails on what the mirror does not declare, and on what is missing', () => {
    const open = view('open');
    const bad = {
      ...open,
      members: [],
      mine: 'agreed',
      request: { ...open.request, askedByName: 'x' },
    };
    expect(check(bad, VIEW, 'view')).toEqual([
      'view.members: not declared by the mirror',
      'view.request.askedByName: not declared by the mirror',
      'view.mine: "agreed" is not in the mirror\'s union',
    ]);
    const noSeq = Object.fromEntries(
      Object.entries(open).filter(([k]) => k !== 'basedOnSeq'),
    );
    expect(check(noSeq, VIEW, 'view')).toEqual(['view.basedOnSeq: missing']);
    const body = answerBody('yesBody');
    expect(
      check({ ...body, occurrence: { id: 'x' } }, ANSWER_BODY, 'b'),
    ).toEqual([
      'b.occurrence.revision: missing',
      'b.occurrence.start: missing',
    ]);
  });

  it('every outcome and reason is in the mirror’s unions', () => {
    expect(ASK_RESPONSES.map((k) => views[k])).toMatchObject([
      { outcome: 'requested' },
      { outcome: 'refused', reason: 'request_open' },
    ]);
    expect(ANSWER_RESPONSES.map((k) => answerRes(k).outcome)).toEqual([
      'recorded',
      'replayed',
      'refused',
      'recorded',
      'recorded',
      'refused',
    ]);
    expect(answerRes('refused').reason).toBe('stale_disclosure');
    expect(answerRes('movedRefused').reason).toBe('state_changed');
    expect(answerRes('noMismatched').mismatch).toBe(true);
    for (const k of ANSWER_RESPONSES) {
      const r = answerRes(k);
      // reason comes with refused only.
      expect(r.reason !== undefined, k).toBe(r.outcome === 'refused');
    }
    expect(views.notModified).toEqual({ notModified: true });
    expect(views.notFound).toEqual({ reason: 'not_found' });
    expect(views.consentUnavailable).toEqual({
      reason: 'consent_unavailable',
    });
  });

  it('a call request carries its own disclosure, and the yes echoes the view', () => {
    const call = view('callRequest');
    expect(call.request?.scope).toBe('call');
    expect(call.request?.disclosure?.hash).not.toBe(call.disclosure?.hash);
    const yesCall = answerBody('yesCallBody');
    expect(yesCall.disclosure).toEqual(
      meetingConsentDisclosureRef(
        call.request?.disclosure as IMeetingConsentWireDisclosure,
      ),
    );
    expect(yesCall.occurrence).toEqual(call.occurrence);
    expect(yesCall.requestId).toBe(call.request?.requestId);
    const yes = answerBody('yesBody');
    const open = view('open');
    expect(yes.disclosure).toEqual(
      meetingConsentDisclosureRef(
        open.request?.disclosure as IMeetingConsentWireDisclosure,
      ),
    );
    expect(yes.basedOnSeq).toBe(open.basedOnSeq);
    // A moved call: the fresh view's occurrence differs from the echo.
    expect(answerRes('movedRefused').view).toMatchObject({
      occurrence: { start: '2027-01-15T10:00:00.000000Z' },
      request: null,
      mine: 'none',
    });
    // wording_unsupported: no disclosure, the locales listed.
    const ws = view('wordingUnsupported');
    expect(ws.disclosure).toBeNull();
    expect(ws.request?.disclosure).toBeNull();
    expect(ws.locales).toEqual(['en', 'de', 'ru']);
  });
});

describe('the disclosure hash', () => {
  const subtle = webcrypto.subtle as unknown as SubtleCrypto;
  type Vector = IMeetingConsentHashInput & {
    readonly name: string;
    readonly canonical: string;
    readonly hash: string;
  };
  const vectors = hashGolden.vectors as unknown as readonly Vector[];

  it('names the server’s scheme', () => {
    expect(hashGolden.scheme).toBe(MEETING_CONSENT_HASH_SCHEME);
    expect(vectors.length).toBe(7);
  });

  for (const v of hashGolden.vectors as unknown as readonly Vector[]) {
    it(`reproduces the vector: ${v.name}`, async () => {
      expect(meetingConsentCanonical(v)).toBe(v.canonical);
      expect(await meetingConsentDisclosureHash(v, subtle)).toBe(v.hash);
    });
  }

  it('reproduces every golden view’s disclosure hash (a call prompt with the view’s occurrence)', async () => {
    const all: IMeetingConsentView[] = [
      ...VIEW_BODIES.map(view),
      ...ASK_RESPONSES.map(
        (k) => (views[k] as unknown as IMeetingConsentAskResponse).view,
      ),
      ...ANSWER_RESPONSES.map((k) => answerRes(k).view),
    ].filter(isMeetingConsentView);
    let checked = 0;
    for (const v of all) {
      if (v.disclosure) {
        expect(await meetingConsentDisclosureHash(v.disclosure, subtle)).toBe(
          v.disclosure.hash,
        );
        checked++;
      }
      const d = v.request?.disclosure;
      if (d) {
        const occurrence =
          v.request?.scope === 'call' && v.occurrence
            ? v.occurrence
            : undefined;
        expect(
          await meetingConsentDisclosureHash({ ...d, occurrence }, subtle),
        ).toBe(d.hash);
        checked++;
      }
    }
    expect(checked).toBe(20);
  });

  it('a changed fact, locale, version or call changes the hash', async () => {
    const v = vectors[4];
    const h = (x: IMeetingConsentHashInput) =>
      meetingConsentDisclosureHash(x, subtle);
    const others = await Promise.all([
      h({ ...v, facts: { ...v.facts, groupName: 'Evening group' } }),
      h({ ...v, locale: 'de' }),
      h({ ...v, version: 2 }),
      h({
        ...v,
        occurrence: {
          id: 'sess1',
          revision: 'rev-8',
          start: v.occurrence?.start ?? '',
        },
      }),
      h({ ...v, occurrence: undefined }),
    ]);
    for (const o of others) expect(o).not.toBe(v.hash);
  });

  it('writes instants in UTC with microseconds, and refuses what it cannot hash', async () => {
    expect(meetingConsentWireTime('2027-01-15T09:00:00Z')).toBe(
      '2027-01-15T09:00:00.000000Z',
    );
    expect(meetingConsentWireTime('2027-03-01T00:30:15.5-02:30')).toBe(
      '2027-03-01T03:00:15.500000Z',
    );
    expect(() => meetingConsentWireTime('15 Jan 2027')).toThrow();
    const base = vectors[0];
    expect(() =>
      meetingConsentCanonical({ ...base, facts: { n: 1.5 } }),
    ).toThrow();
    expect(() =>
      meetingConsentCanonical({ ...base, facts: { n: 2 ** 53 } }),
    ).toThrow();
    await expect(meetingConsentDisclosureHash(base, null)).rejects.toThrow();
  });
});
