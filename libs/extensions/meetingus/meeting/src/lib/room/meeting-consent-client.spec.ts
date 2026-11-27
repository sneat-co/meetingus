import { createHash } from 'node:crypto';
import answerGolden from './testdata/consent-answer-wire.json';
import viewGolden from './testdata/consent-view-wire.json';
import { IMeetingAgendaVisibility } from './meeting-agenda-client';
import {
  IMeetingConsentAnswer,
  IMeetingConsentWithdrawal,
  MEETING_CONSENT_LABELS_DE,
  MEETING_CONSENT_LABELS_EN,
  MEETING_CONSENT_LABELS_RU,
  consentChoiceResult,
  consentControl,
  consentNoticeText,
  consentStatusText,
  consentProblem,
  consentPrompt,
  consentText,
} from './meeting-consent';
import {
  IMeetingConsentClientOptions,
  IMeetingConsentPageHide,
  IMeetingConsentStorage,
  localMeetingConsentStorage,
  meetingConsentPendingKey,
  MeetingConsentClient,
  meetingConsentWireChoice,
} from './meeting-consent-client';
import {
  IMeetingConsentAnswerRequest,
  IMeetingConsentAnswerResponse,
  IMeetingConsentAskRequest,
  IMeetingConsentAskResponse,
  IMeetingConsentReadRequest,
  IMeetingConsentTransportError,
  IMeetingConsentView,
  MeetingConsentReadResponse,
  MeetingConsentWireMine,
  meetingConsentDisclosureHash,
} from './meeting-consent-wire';

/** A promise the test resolves or rejects by hand. */
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface ICall<Req, Res> {
  req: Req;
  signal?: AbortSignal;
  answer: ReturnType<typeof deferred<Res>>;
}

/** SHA-256 without WebCrypto's thread pool (resolves in a microtask, under fake timers). */
const subtle = {
  digest: async (_alg: AlgorithmIdentifier, data: BufferSource) =>
    new Uint8Array(
      createHash('sha256')
        .update(new Uint8Array(data as ArrayBuffer))
        .digest(),
    ).buffer,
} as Pick<SubtleCrypto, 'digest'>;

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const V = viewGolden as unknown as Record<string, MeetingConsentReadResponse>;
const A = answerGolden as unknown as Record<string, unknown>;
const view = (k: keyof typeof viewGolden): IMeetingConsentView =>
  clone(V[k] as IMeetingConsentView);
const answerRes = (k: keyof typeof answerGolden) =>
  clone(A[k] as IMeetingConsentAnswerResponse);
/** A golden answer body without the location (the host's). */
const body = (k: keyof typeof answerGolden): IMeetingConsentAnswerRequest => {
  const { product, spaceID, meetingID, ...rest } = A[k] as Record<
    string,
    unknown
  >;
  void product;
  void spaceID;
  void meetingID;
  return rest as unknown as IMeetingConsentAnswerRequest;
};
const err = (
  status: number,
  over: Partial<IMeetingConsentTransportError> = {},
): IMeetingConsentTransportError => ({ status, ...over });
const notPersisted = (held: boolean) =>
  err(503, { error: 'not_persisted', held, retryAfter: 2 });

class FakeVisibility implements IMeetingAgendaVisibility {
  isHidden = false;
  private cb?: () => void;
  hidden() {
    return this.isHidden;
  }
  subscribe(cb: () => void) {
    this.cb = cb;
    return () => undefined;
  }
  set(hidden: boolean) {
    this.isHidden = hidden;
    this.cb?.();
  }
}

describe('MeetingConsentClient', () => {
  let reads: ICall<IMeetingConsentReadRequest, MeetingConsentReadResponse>[];
  let asks: ICall<IMeetingConsentAskRequest, IMeetingConsentAskResponse>[];
  let answers: ICall<
    IMeetingConsentAnswerRequest,
    IMeetingConsentAnswerResponse
  >[];
  let ids: number;
  let names: Record<string, string>;
  let vis: FakeVisibility;
  let client: MeetingConsentClient;
  const flush = async () => {
    for (let i = 0; i < 4; i++) await vi.advanceTimersByTimeAsync(0);
  };

  const make = (over: Partial<IMeetingConsentClientOptions> = {}) =>
    new MeetingConsentClient({
      read: (req, signal) => {
        const answer = deferred<MeetingConsentReadResponse>();
        reads.push({ req, signal, answer });
        return answer.promise;
      },
      ask: (req, signal) => {
        const answer = deferred<IMeetingConsentAskResponse>();
        asks.push({ req, signal, answer });
        return answer.promise;
      },
      answer: (req, signal) => {
        const answer = deferred<IMeetingConsentAnswerResponse>();
        answers.push({ req, signal, answer });
        return answer.promise;
      },
      id: () => `ask-request-${String(++ids).padStart(6, '0')}`,
      name: (id) => names[id],
      locale: 'en',
      visibility: vis,
      random: () => 0.5,
      subtle,
      ...over,
    });

  /** Starts and answers the first read with `v`. */
  const startWith = async (v: MeetingConsentReadResponse) => {
    client.start();
    reads[0].answer.resolve(v);
    await flush();
  };

  /** What the component emits for a choice on the state shown now. */
  const press = (
    id: Parameters<typeof consentChoiceResult>[1],
  ): IMeetingConsentAnswer | IMeetingConsentWithdrawal => {
    const r = client.state()?.request;
    if (!r) throw new Error('no request shown');
    const res = consentChoiceResult(r, id);
    return 'answered' in res ? res.answered : res.withdrawn;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    reads = [];
    asks = [];
    answers = [];
    ids = 0;
    names = { 'c-u1': 'The mentor' };
    vis = new FakeVisibility();
    client = make();
  });

  afterEach(() => {
    client.destroy();
    vi.useRealTimers();
  });

  describe('reading', () => {
    it('maps the open series view to the component’s state, the asker by name', async () => {
      await startWith(view('open'));
      expect(reads[0].req).toEqual({ locale: 'en' });
      const s = client.state();
      expect(s).toEqual({
        recording: 'waiting',
        canControlRecording: true,
        mine: 'needed',
        request: {
          requestId: 'd8ee1041613510e578e9747194731be2',
          scope: 'series',
          askedBy: 'The mentor',
          occurrenceId: 'sess1',
          occurrenceStart: '2027-01-15T09:00:00.000000Z',
          disclosure: view('open').request?.disclosure,
        },
      });
      expect(client.canRequest()).toBe(true);
      expect(client.labels()).toBe(MEETING_CONSENT_LABELS_EN);
      const r = s?.request;
      expect(r && consentProblem(r, MEETING_CONSENT_LABELS_EN)).toBe(undefined);
    });

    it('sends the etag; notModified and an equal etag change nothing', async () => {
      await startWith(view('open'));
      const first = client.state();
      await vi.advanceTimersByTimeAsync(5000);
      expect(reads[1].req).toEqual({
        locale: 'en',
        etag: '1da26e0186b907b5620b32b1ff7e661b',
      });
      reads[1].answer.resolve(V['notModified']);
      await flush();
      expect(client.state()).toBe(first);
      await vi.advanceTimersByTimeAsync(5000);
      reads[2].answer.resolve(view('open'));
      await flush();
      expect(client.state()).toBe(first);
      await vi.advanceTimersByTimeAsync(5000);
      reads[3].answer.resolve(view('callRequest'));
      await flush();
      expect(client.state()?.request?.scope).toBe('call');
    });

    it('reads every 5 s while a request is open, every 15 s otherwise, and backs off after failures', async () => {
      await startWith(view('fresh'));
      await vi.advanceTimersByTimeAsync(14_999);
      expect(reads.length).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(reads.length).toBe(2);
      reads[1].answer.resolve(view('open'));
      await flush();
      await vi.advanceTimersByTimeAsync(5000);
      expect(reads.length).toBe(3);
      reads[2].answer.reject(err(429, { retryAfter: 30 }));
      await flush();
      expect(client.error()).toEqual({ reason: 'rate_limited', status: 429 });
      await vi.advanceTimersByTimeAsync(29_999);
      expect(reads.length).toBe(3);
      await vi.advanceTimersByTimeAsync(1);
      expect(reads.length).toBe(4);
    });

    it('stops while hidden and reads at once on return', async () => {
      await startWith(view('open'));
      vis.set(true);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(reads.length).toBe(1);
      vis.set(false);
      expect(reads.length).toBe(2);
    });

    it('an unknown asker reads as the neutral words, never the id', async () => {
      names = {};
      await startWith(view('open'));
      const r = client.state()?.request;
      expect(r?.askedBy).toBe('');
      if (!r) throw new Error('no request');
      const en = consentText(r, {}, MEETING_CONSENT_LABELS_EN);
      expect(en.askedBy).toBe('Someone in this group');
      expect(MEETING_CONSENT_LABELS_EN.seriesBody(en)).toBe(
        'Someone in this group has asked to record the calls of Morning group.',
      );
      expect(consentText(r, {}, MEETING_CONSENT_LABELS_DE).askedBy).toBe(
        'Jemand aus dieser Gruppe',
      );
      const oneToOne = { ...r.disclosure.facts, oneToOne: true };
      expect(MEETING_CONSENT_LABELS_EN.askedByUnknown(oneToOne)).toBe(
        'The other person',
      );
      // A lookup that hands the id back is not a name.
      names = { 'c-u1': 'c-u1' };
      await client.remap();
      expect(client.state()?.request?.askedBy).toBe('');
      names = { 'c-u1': 'The mentor' };
      await client.remap();
      expect(client.state()?.request?.askedBy).toBe('The mentor');
    });

    it('maps every mine value', async () => {
      const cases: [MeetingConsentWireMine, string | undefined][] = [
        ['none', undefined],
        ['answer_needed', 'needed'],
        ['yes_series', 'series'],
        ['yes_call', 'call'],
        ['no_series', 'no-series'],
        ['no_call', 'no-call'],
        ['series_except_call', 'series-except-call'],
        ['withdrawn', 'withdrawn'],
      ];
      await startWith(view('open'));
      let n = 1;
      for (const [mine, ui] of cases) {
        await vi.advanceTimersByTimeAsync(5000);
        reads[n++].answer.resolve({ ...view('open'), mine, etag: mine });
        await flush();
        expect(client.state()?.mine, mine).toBe(ui);
        // `none`: no answer to show, so no request either.
        expect(!!client.state()?.request, mine).toBe(mine !== 'none');
      }
    });

    it('a disclosure that is not what the server hashed is unverified: not shown', async () => {
      const v = view('open');
      const d = v.request?.disclosure;
      if (!d) throw new Error('no disclosure');
      const tampered = {
        ...v,
        request: {
          ...v.request,
          disclosure: { ...d, facts: { ...d.facts, groupName: 'Other' } },
        },
      } as IMeetingConsentView;
      await startWith(tampered);
      const r = client.state()?.request;
      expect(r?.unverified).toBe(true);
      expect(r && consentProblem(r, MEETING_CONSENT_LABELS_EN)).toBe(
        'unverified',
      );
    });

    it('a call request’s hash covers the view’s occurrence', async () => {
      await startWith(view('callRequest'));
      expect(client.state()?.request?.unverified).toBeUndefined();
      const moved = view('callRequest');
      await vi.advanceTimersByTimeAsync(5000);
      reads[1].answer.resolve({
        ...moved,
        occurrence: {
          id: 'sess1',
          revision: 'rev2',
          start: moved.occurrence?.start ?? '',
        },
        etag: 'moved',
      });
      await flush();
      expect(client.state()?.request?.unverified).toBe(true);
      await vi.advanceTimersByTimeAsync(5000);
      reads[2].answer.resolve({ ...moved, occurrence: null, etag: 'none' });
      await flush();
      expect(client.state()?.request?.unverified).toBe(true);
    });

    it('a text digest the host gives is hashed; without one the product’s hash is unverified', async () => {
      const digest = 'ab'.repeat(32);
      client.destroy();
      client = make({ textDigest: () => digest });
      await startWith(view('open'));
      // The golden was hashed without a text digest.
      expect(client.state()?.request?.unverified).toBe(true);
    });

    it('a wording the server lacks in this locale: reads once more in one the app has', async () => {
      client.destroy();
      client = make({ locale: 'fr' });
      client.start();
      expect(reads[0].req).toEqual({ locale: 'fr' });
      reads[0].answer.resolve(view('wordingUnsupported'));
      await flush();
      expect(reads[1].req).toEqual({ locale: 'en' });
      reads[1].answer.resolve(view('wordingUnsupported'));
      await flush();
      // Tried once: shown as a wording this app cannot show.
      expect(reads.length).toBe(2);
      const r = client.state()?.request;
      expect(r?.unverified).toBe(true);
      expect(r && consentProblem(r, MEETING_CONSENT_LABELS_EN)).toBe(
        'unverified',
      );
    });

    it('consent_unavailable keeps the last state, recording "unknown"; not_found clears it', async () => {
      await startWith(view('open'));
      await vi.advanceTimersByTimeAsync(5000);
      reads[1].answer.resolve(V['consentUnavailable']);
      await flush();
      expect(client.state()?.recording).toBe('unknown');
      expect(client.state()?.mine).toBe('needed');
      expect(client.error()).toEqual({ reason: 'consent_unavailable' });
      await vi.advanceTimersByTimeAsync(15_000);
      reads[2].answer.resolve(V['notFound']);
      await flush();
      expect(client.error()).toEqual({ reason: 'not_found' });
      expect(client.view()).toBeUndefined();
      expect(client.state()).toBeUndefined();
    });

    it('a yes in force with no open request: only taking it back is offered', async () => {
      await startWith({ ...view('fresh'), mine: 'yes_series' });
      const s = client.state();
      expect(s?.request?.withdrawOnly).toBe(true);
      expect(s?.mine).toBe('series');
      const r = s?.request;
      if (!s || !r) throw new Error('no request');
      const t = consentText(r, {}, MEETING_CONSENT_LABELS_EN);
      const p = consentPrompt(s, true, MEETING_CONSENT_LABELS_EN, t);
      expect(p?.choices.map((c) => c.id)).toEqual([
        'withdraw-call',
        'withdraw-series',
      ]);
      const except = { ...s, mine: 'series-except-call' as const };
      expect(
        consentPrompt(except, true, MEETING_CONSENT_LABELS_EN, t)?.choices.map(
          (c) => c.id,
        ),
      ).toEqual(['withdraw-series']);
      // A no or a withdrawal with no request shows no prompt at all.
      await vi.advanceTimersByTimeAsync(15_000);
      reads[1].answer.resolve({
        ...view('fresh'),
        mine: 'withdrawn',
        etag: 'w',
      });
      await flush();
      expect(client.state()).toEqual({
        recording: 'off',
        canControlRecording: true,
        mine: 'withdrawn',
      });
    });
  });

  describe('a yes', () => {
    it('echoes the request’s disclosure, the view’s occurrence and basedOnSeq', async () => {
      await startWith(view('open'));
      const done = client.answer(press('series'));
      expect(client.pending()).toBe(true);
      expect(answers[0].req).toEqual(body('yesBody'));
      answers[0].answer.resolve(answerRes('recorded'));
      expect(await done).toBe('recorded');
      expect(client.pending()).toBe(false);
      expect(client.state()?.mine).toBe('series');
      expect(client.notice()).toBeUndefined();
    });

    it('to a call request echoes the call’s own disclosure', async () => {
      await startWith(view('callRequest'));
      const done = client.answer(press('call'));
      expect(answers[0].req).toEqual(body('yesCallBody'));
      answers[0].answer.resolve(answerRes('recordedCall'));
      expect(await done).toBe('recorded');
      expect(client.state()?.mine).toBe('call');
    });

    it('replayed is fine', async () => {
      await startWith(view('open'));
      const done = client.answer(press('series'));
      answers[0].answer.resolve(answerRes('replayed'));
      expect(await done).toBe('replayed');
      expect(client.notice()).toBeUndefined();
    });

    for (const [golden, reason] of [
      ['refused', 'stale_disclosure'],
      ['movedRefused', 'state_changed'],
    ] as const) {
      it(`refused ${reason}: the fresh view, "not saved, read it again", never resubmitted`, async () => {
        await startWith(view('open'));
        const done = client.answer(press('series'));
        const res = answerRes(golden);
        answers[0].answer.resolve(res);
        expect(await done).toBe('refused');
        expect(client.result()).toBe('changed');
        expect(consentNoticeText('changed', MEETING_CONSENT_LABELS_EN)).toBe(
          'Your answer was not saved. The recording request changed. Please read it again.',
        );
        expect(client.view()).toEqual(res.view);
        await vi.advanceTimersByTimeAsync(120_000);
        expect(answers.length).toBe(1);
      });
    }

    it('refused no_request or scope_not_offered: changed; consent_unavailable: unavailable; others: not saved', async () => {
      await startWith(view('open'));
      const cases = [
        ['no_request', 'changed'],
        ['scope_not_offered', 'changed'],
        ['consent_unavailable', 'unavailable'],
        ['not_allowed', 'not_saved'],
        ['room_busy', 'not_saved'],
      ] as const;
      for (const [i, [reason, notice]] of cases.entries()) {
        const done = client.answer(press('series'));
        answers[i].answer.resolve({
          outcome: 'refused',
          reason,
          view: view('open'),
        });
        expect(await done).toBe('refused');
        // Each result stays until dismissed: the press does not.
        expect(client.result(), reason).toBe(notice);
        client.dismissResult();
      }
      expect(answers.length).toBe(cases.length);
    });

    it('no answer: "not saved", never resubmitted; 429: too many', async () => {
      await startWith(view('open'));
      let done = client.answer(press('series'));
      answers[0].answer.reject(notPersisted(true));
      expect(await done).toBe('failed');
      expect(client.result()).toBe('not_saved');
      done = client.answer(press('series'));
      answers[1].answer.reject(new Error('offline'));
      expect(await done).toBe('failed');
      expect(client.error()).toEqual({ reason: 'network' });
      client.dismissResult();
      done = client.answer(press('series'));
      answers[2].answer.reject(err(429, { retryAfter: 20 }));
      expect(await done).toBe('failed');
      expect(client.result()).toBe('too_many');
      await vi.advanceTimersByTimeAsync(120_000);
      expect(answers.length).toBe(3);
    });

    it('is not sent when the request on screen is not the one asked now, or unverified', async () => {
      await startWith(view('open'));
      const shown = press('series');
      await vi.advanceTimersByTimeAsync(5000);
      reads[1].answer.resolve(view('callRequest'));
      await flush();
      expect(await client.answer(shown)).toBe('not_sent');
      expect(client.result()).toBe('changed');
      expect(answers.length).toBe(0);
      // The press of a stale prompt whose disclosure matches, but the request is another.
      await vi.advanceTimersByTimeAsync(5000);
      const other = view('open');
      reads[2].answer.resolve({
        ...other,
        request: other.request && {
          ...other.request,
          requestId: 'another-request-id-1',
        },
        etag: 'other',
      });
      await flush();
      expect(await client.answer(shown)).toBe('not_sent');
      expect(answers.length).toBe(0);
    });

    it('an unverified request takes no yes', async () => {
      const v = view('open');
      const d = v.request?.disclosure;
      if (!d || !v.request) throw new Error('no disclosure');
      await startWith({
        ...v,
        request: { ...v.request, disclosure: { ...d, version: 2 } },
      });
      expect(client.state()?.request?.unverified).toBe(true);
      expect(await client.answer(press('series'))).toBe('not_sent');
      expect(answers.length).toBe(0);
    });

    it('one press at a time', async () => {
      await startWith(view('open'));
      const first = client.answer(press('series'));
      expect(await client.answer(press('no'))).toBe('busy');
      expect(await client.ask('call')).toBe('busy');
      answers[0].answer.resolve(answerRes('recorded'));
      expect(await first).toBe('recorded');
      expect(answers.length).toBe(1);
    });
  });

  describe('a no or a withdrawal', () => {
    it('to a series request is no_series; to a call request no_call', async () => {
      await startWith(view('open'));
      let done = client.answer(press('no'));
      expect(answers[0].req).toMatchObject({
        choice: 'no_series',
        requestId: 'd8ee1041613510e578e9747194731be2',
        basedOnSeq: 0,
        occurrence: view('open').occurrence,
      });
      answers[0].answer.resolve({
        outcome: 'recorded',
        view: { ...view('open'), mine: 'no_series', basedOnSeq: 1, etag: 'n' },
      });
      expect(await done).toBe('recorded');
      expect(client.state()?.mine).toBe('no-series');
      await vi.advanceTimersByTimeAsync(5000);
      reads[1].answer.resolve(view('callRequest'));
      await flush();
      done = client.answer(press('no'));
      expect(answers[1].req.choice).toBe('no_call');
      expect(answers[1].req.disclosure.hash).toBe(
        view('callRequest').request?.disclosure?.hash,
      );
      answers[1].answer.resolve(answerRes('noMismatched'));
      expect(await done).toBe('recorded');
      expect(client.notice()).toBeUndefined();
    });

    it('not persisted: retried with the same body after Retry-After until stored; "retrying" meanwhile, held or not', async () => {
      await startWith(view('open'));
      const done = client.answer(press('no'));
      const sent = answers[0].req;
      answers[0].answer.reject(notPersisted(true));
      await flush();
      expect(client.notice()).toBe('retrying');
      expect(client.pending()).toBe(true);
      const retrying = consentNoticeText(
        'retrying',
        MEETING_CONSENT_LABELS_EN,
        client.state()?.recording,
      );
      expect(retrying).toBe('Not saved yet — retrying. Recording stays off.');
      await vi.advanceTimersByTimeAsync(1999);
      expect(answers.length).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(answers.length).toBe(2);
      expect(answers[1].req).toEqual(sent);
      answers[1].answer.reject(notPersisted(false));
      await flush();
      // held:false says the same to the person.
      expect(client.notice()).toBe('retrying');
      await vi.advanceTimersByTimeAsync(2000);
      expect(answers.length).toBe(3);
      expect(answers[2].req).toEqual(sent);
      answers[2].answer.resolve({
        outcome: 'recorded',
        view: { ...view('open'), mine: 'no_series', basedOnSeq: 1, etag: 'n' },
      });
      expect(await done).toBe('recorded');
      expect(client.notice()).toBeUndefined();
      expect(client.pending()).toBe(false);
      expect(client.state()?.mine).toBe('no-series');
    });

    it('no answer, a 503 or a 429: retried, doubling up to maxRetryMs; reads go on meanwhile', async () => {
      await startWith({ ...view('fresh'), mine: 'yes_series' });
      const done = client.answer(press('withdraw-series'));
      const sent = answers[0].req;
      expect(sent).toEqual({
        choice: 'withdraw_series',
        basedOnSeq: 0,
        disclosure: {
          wordingId: 'cm-recording-consent-v1-draft',
          locale: 'en',
          version: 1,
          hash: '8b4c06a71b7b3a4bf6eba172ca63126050bf869073a047812b47adabbafa1c71',
          kind: 'group',
        },
        occurrence: view('fresh').occurrence,
      });
      const failures = [
        new Error('offline'),
        err(503, { error: 'service_unavailable' }),
        err(429),
        new Error('offline'),
        new Error('offline'),
        new Error('offline'),
      ];
      // 1 s, 2 s, 4 s, 8 s, 16 s, then 30 s (the cap).
      const waits = [1000, 2000, 4000, 8000, 16000, 30000];
      for (const [i, f] of failures.entries()) {
        answers[i].answer.reject(f);
        await flush();
        expect(client.notice()).toBe('retrying_withdrawal');
        await vi.advanceTimersByTimeAsync(waits[i] - 1);
        expect(answers.length, `retry ${i}`).toBe(i + 1);
        await vi.advanceTimersByTimeAsync(1);
        expect(answers.length, `retry ${i}`).toBe(i + 2);
        expect(answers[i + 1].req).toEqual(sent);
      }
      // Reads went on between the retries.
      expect(reads.length).toBeGreaterThan(1);
      answers[6].answer.resolve({
        outcome: 'recorded',
        view: { ...view('fresh'), mine: 'withdrawn', etag: 'w' },
      });
      expect(await done).toBe('recorded');
      expect(client.state()?.mine).toBe('withdrawn');
    });

    it('a 400 stops the retries: not saved', async () => {
      await startWith(view('open'));
      const done = client.answer(press('no'));
      answers[0].answer.reject(err(400, { error: 'invalid_request' }));
      expect(await done).toBe('failed');
      expect(client.result()).toBe('not_saved');
      await vi.advanceTimersByTimeAsync(120_000);
      expect(answers.length).toBe(1);
    });

    it('destroy() stops the retries', async () => {
      await startWith(view('open'));
      const done = client.answer(press('no'));
      answers[0].answer.reject(notPersisted(true));
      await flush();
      client.destroy();
      expect(await done).toBe('aborted');
      await vi.advanceTimersByTimeAsync(120_000);
      expect(answers.length).toBe(1);
      expect(client.pending()).toBe(false);
    });

    it('withdraw-call from a call yes is withdraw_call', async () => {
      await startWith({ ...view('fresh'), mine: 'yes_call' });
      void client.answer(press('withdraw-call'));
      expect(answers[0].req.choice).toBe('withdraw_call');
      expect(answers[0].req.requestId).toBeUndefined();
    });
  });

  describe('asking', () => {
    it('a fresh request id per ask, the same id on its retries', async () => {
      await startWith(view('fresh'));
      let done = client.ask('series');
      expect(asks[0].req).toEqual({
        requestID: 'ask-request-000001',
        scope: 'series',
        locale: 'en',
      });
      asks[0].answer.reject(new Error('offline'));
      await vi.advanceTimersByTimeAsync(1000);
      expect(asks[1].req).toEqual(asks[0].req);
      asks[1].answer.reject(err(503));
      await vi.advanceTimersByTimeAsync(2000);
      expect(asks[2].req).toEqual(asks[0].req);
      asks[2].answer.resolve(clone(V['requested']) as never);
      expect(await done).toBe('requested');
      expect(client.state()?.request?.scope).toBe('series');
      expect(client.notice()).toBeUndefined();
      done = client.ask('call');
      expect(asks[3].req.requestID).toBe('ask-request-000002');
      asks[3].answer.reject(new Error('offline'));
      await vi.advanceTimersByTimeAsync(1000);
      asks[4].answer.reject(new Error('offline'));
      await vi.advanceTimersByTimeAsync(2000);
      asks[5].answer.reject(new Error('offline'));
      expect(await done).toBe('failed');
      expect(client.result()).toBe('ask_not_sent');
      expect(asks.length).toBe(6);
    });

    it('refusals: request_open, request_limit, request_conflict; a 429 is too many', async () => {
      await startWith(view('fresh'));
      const cases = [
        ['request_open', 'ask_open'],
        ['request_limit', 'ask_limit'],
        ['request_conflict', 'ask_not_sent'],
        ['not_allowed', 'ask_not_allowed'],
      ] as const;
      for (const [i, [reason, notice]] of cases.entries()) {
        const done = client.ask('call');
        asks[i].answer.resolve({
          ...(clone(V['requestRefused']) as IMeetingConsentAskResponse),
          reason,
        });
        expect(await done).toBe('refused');
        // Each result stays until dismissed: the press does not.
        expect(client.result(), reason).toBe(notice);
        client.dismissResult();
      }
      const done = client.ask('call');
      asks[cases.length].answer.reject(err(429, { retryAfter: 30 }));
      expect(await done).toBe('failed');
      expect(client.result()).toBe('too_many');
      expect(asks.length).toBe(cases.length + 1);
    });

    it('refuses an id that is not a request id', async () => {
      client.destroy();
      client = make({ id: () => 'short' });
      await expect(client.ask('series')).rejects.toThrow(/id\(\)/);
    });
  });

  it('maps the component’s outputs to wire choices', () => {
    const d = {
      wordingId: 'w',
      locale: 'en',
      version: 1,
      hash: 'h',
      kind: 'group',
    } as const;
    const a = (
      answer: 'yes' | 'no',
      kind: 'series' | 'call' | 'none',
    ): IMeetingConsentAnswer => ({
      answer,
      scope: { kind },
      occurrenceStart: '',
      disclosure: d,
    });
    expect(meetingConsentWireChoice(a('yes', 'series'))).toBe('yes_series');
    expect(meetingConsentWireChoice(a('yes', 'call'))).toBe('yes_call');
    expect(meetingConsentWireChoice(a('no', 'none'))).toBe('no_series');
    expect(meetingConsentWireChoice(a('no', 'call'))).toBe('no_call');
    expect(
      meetingConsentWireChoice({ scope: { kind: 'series' }, disclosure: d }),
    ).toBe('withdraw_series');
    expect(
      meetingConsentWireChoice({ scope: { kind: 'call' }, disclosure: d }),
    ).toBe('withdraw_call');
  });

  it('every notice has words in every set', () => {
    const notices = [
      'changed',
      'retrying',
      'not_saved',
      'unavailable',
      'too_many',
      'ask_open',
      'ask_limit',
      'ask_not_sent',
      'retrying_withdrawal',
      'ask_not_allowed',
    ] as const;
    for (const l of [
      MEETING_CONSENT_LABELS_EN,
      MEETING_CONSENT_LABELS_DE,
      MEETING_CONSENT_LABELS_RU,
    ]) {
      // Known off, so "retrying" (a "no") and "retrying_withdrawal" differ.
      const texts = notices.map((n) => consentNoticeText(n, l, 'off'));
      expect(new Set(texts).size).toBe(notices.length);
      for (const t of texts) expect(t.trim()).not.toBe('');
    }
  });

  describe('a "no" kept across a reload', () => {
    const KEY = { spaceID: 'space1', meetingID: 'sess1', userID: 'u1' };
    const STORE_KEY = 'sneat.meeting.consent.pending.2:space1:sess1:u1';
    const T0 = Date.parse('2026-11-13T10:00:00Z');

    class MemoryStorage implements IMeetingConsentStorage {
      readonly items = new Map<string, string>();
      sets = 0;
      /** Like a full quota: `set` silently keeps nothing. */
      refuse = false;
      get(k: string) {
        return this.items.get(k) ?? null;
      }
      set(k: string, v: string) {
        this.sets++;
        if (!this.refuse) this.items.set(k, v);
      }
      remove(k: string) {
        this.items.delete(k);
      }
      keys() {
        return [...this.items.keys()];
      }
    }
    class FakePageHide implements IMeetingConsentPageHide {
      private cb?: () => void;
      subscribe(cb: () => void) {
        this.cb = cb;
        return () => (this.cb = undefined);
      }
      fire() {
        this.cb?.();
      }
    }

    let storage: MemoryStorage;
    let hide: FakePageHide;
    let beacons: [string, IMeetingConsentAnswerRequest][];
    const keeping = (over: Partial<IMeetingConsentClientOptions> = {}) =>
      make({
        pendingKey: KEY,
        storage,
        pageHide: hide,
        now: () => Date.now(),
        sendBeaconLike: (endpoint, b) => beacons.push([endpoint, b]),
        ...over,
      });
    /** This location's kept entry (one per operation: the first). */
    const kept = () => {
      const k = [...storage.items.keys()].find(
        (x) => x === STORE_KEY || x.startsWith(`${STORE_KEY}#`),
      );
      const raw = k && storage.items.get(k);
      return raw ? JSON.parse(raw) : undefined;
    };
    /** Every kept entry on the device, oldest first. */
    const entries = () =>
      [...storage.items.entries()]
        .filter(([k]) => k.startsWith('sneat.meeting.consent.pending.2:'))
        .map(([key, v]) => ({ key, ...JSON.parse(v) }))
        .sort((a, b) => a.createdAt - b.createdAt);
    const yesView = (): IMeetingConsentView => ({
      ...view('fresh'),
      mine: 'yes_series',
    });
    const pressOn = (
      c: MeetingConsentClient,
      id: Parameters<typeof consentChoiceResult>[1],
    ) => {
      const r = c.state()?.request;
      if (!r) throw new Error('no request shown');
      const res = consentChoiceResult(r, id);
      return 'answered' in res ? res.answered : res.withdrawn;
    };
    const noBody = (): IMeetingConsentAnswerRequest => ({
      requestId: 'd8ee1041613510e578e9747194731be2',
      choice: 'no_series',
      basedOnSeq: 0,
      disclosure: {
        wordingId: 'cm-recording-consent-v1-draft',
        locale: 'en',
        version: 1,
        hash: '8b4c06a71b7b3a4bf6eba172ca63126050bf869073a047812b47adabbafa1c71',
        kind: 'group',
      },
      occurrence: {
        id: 'sess1',
        revision: 'rev1',
        start: '2027-01-15T09:00:00.000000Z',
      },
    });
    /** A kept entry of this user and call, as this build writes it. */
    const keep = (over: object = {}) =>
      storage.items.set(
        `${STORE_KEY}#seed`,
        JSON.stringify({
          endpoint: 'room_consent_answer',
          body: noBody(),
          createdAt: Date.now() - 60_000,
          at: KEY,
          ...over,
        }),
      );

    beforeEach(() => {
      vi.setSystemTime(T0);
      storage = new MemoryStorage();
      hide = new FakePageHide();
      beacons = [];
      client.destroy();
      client = keeping();
    });

    it('keeps the exact body, its endpoint and when, under space, meeting and user; dropped once stored', async () => {
      expect(meetingConsentPendingKey(KEY)).toBe(STORE_KEY);
      await startWith(view('open'));
      const done = client.answer(press('no'));
      expect(kept()).toEqual({
        endpoint: 'room_consent_answer',
        body: answers[0].req,
        createdAt: T0,
        at: KEY,
      });
      expect(Object.keys(kept()).sort()).toEqual([
        'at',
        'body',
        'createdAt',
        'endpoint',
      ]);
      expect(kept().at).toEqual(KEY);
      answers[0].answer.reject(notPersisted(false));
      await flush();
      expect(kept()?.body).toEqual(answers[0].req);
      await vi.advanceTimersByTimeAsync(2000);
      answers[1].answer.resolve({
        outcome: 'recorded',
        view: { ...view('open'), mine: 'no_series', basedOnSeq: 1, etag: 'n' },
      });
      expect(await done).toBe('recorded');
      expect(kept()).toBeUndefined();
    });

    it('never keeps a yes, sent or failed', async () => {
      await startWith(view('open'));
      const done = client.answer(press('series'));
      answers[0].answer.reject(notPersisted(true));
      expect(await done).toBe('failed');
      expect(storage.sets).toBe(0);
      expect(kept()).toBeUndefined();
    });

    it('a kept yes is never resumed: dropped, nothing sent', async () => {
      keep({ body: { ...noBody(), choice: 'yes_series' } });
      await startWith(view('open'));
      expect(answers.length).toBe(0);
      expect(kept()).toBeUndefined();
      expect(client.notice()).toBeUndefined();
    });

    it('resumes on start: the same body, "Not saved yet — retrying", until stored', async () => {
      keep();
      client.start();
      expect(client.notice()).toBe('retrying');
      expect(client.pending()).toBe(true);
      expect(answers[0].req).toEqual(noBody());
      reads[0].answer.resolve(view('open'));
      await flush();
      answers[0].answer.reject(notPersisted(true));
      await flush();
      expect(client.notice()).toBe('retrying');
      await vi.advanceTimersByTimeAsync(2000);
      expect(answers[1].req).toEqual(noBody());
      answers[1].answer.resolve({
        outcome: 'replayed',
        view: { ...view('open'), mine: 'answer_needed', etag: 'r' },
      });
      await flush();
      expect(kept()).toBeUndefined();
      expect(client.notice()).toBeUndefined();
      expect(client.pending()).toBe(false);
    });

    const HOUR = 60 * 60 * 1000;
    const withdrawBody = (): IMeetingConsentAnswerRequest => ({
      ...noBody(),
      choice: 'withdraw_series',
    });

    it('a withdrawal kept 25 h ago is sent on reopen, says it is not saved yet, and stays kept until stored', async () => {
      keep({ body: withdrawBody(), createdAt: T0 - 25 * HOUR });
      client.start();
      expect(client.notice()).toBe('retrying_withdrawal');
      expect(client.pending()).toBe(true);
      expect(answers.length).toBe(1);
      expect(answers[0].req).toEqual(withdrawBody());
      reads[0].answer.resolve(view('open'));
      await flush();
      answers[0].answer.reject(notPersisted(true));
      await flush();
      expect(client.notice()).toBe('retrying_withdrawal');
      expect(kept()?.body).toEqual(withdrawBody());
      await vi.advanceTimersByTimeAsync(2000);
      expect(answers[1].req).toEqual(withdrawBody());
      answers[1].answer.resolve({
        outcome: 'recorded',
        view: { ...view('open'), mine: 'withdrawn', basedOnSeq: 1, etag: 'w' },
      });
      await flush();
      expect(kept()).toBeUndefined();
      expect(client.notice()).toBeUndefined();
      expect(client.pending()).toBe(false);
    });

    it('a held withdrawal never expires: a week old, or dated after the clock moved back, it is still sent', async () => {
      for (const createdAt of [T0 - 7 * 24 * HOUR, T0 + 60_000, undefined]) {
        client.destroy();
        answers.length = 0;
        keep({ body: withdrawBody(), createdAt });
        client = keeping();
        client.start();
        expect(answers.length).toBe(1);
        expect(answers[0].req).toEqual(withdrawBody());
        expect(client.notice()).toBe('retrying_withdrawal');
        expect(kept()?.body).toEqual(withdrawBody());
      }
    });

    it('a "no" kept 25 h ago is still sent on reopen (no answer is no consent, so a late no is safe)', async () => {
      keep({ createdAt: T0 - 25 * HOUR });
      client.start();
      expect(answers.length).toBe(1);
      expect(answers[0].req).toEqual(noBody());
      expect(client.notice()).toBe('retrying');
      expect(kept()?.body).toEqual(noBody());
    });

    it('a kept yes is dropped whatever its age: a yes is never resumed', async () => {
      for (const createdAt of [T0 - 60_000, T0 - 25 * HOUR]) {
        client.destroy();
        keep({ body: { ...noBody(), choice: 'yes_series' }, createdAt });
        client = keeping();
        client.start();
        expect(answers.length).toBe(0);
        expect(kept()).toBeUndefined();
        expect(client.notice()).toBeUndefined();
      }
    });

    it('a broken entry is dropped; another endpoint is kept, not sent', async () => {
      storage.items.set(`${STORE_KEY}#seed`, '{not json');
      client.start();
      expect(kept()).toBeUndefined();
      client.destroy();
      keep({ endpoint: 'room_consent_request' });
      client = keeping();
      client.start();
      expect(kept()?.endpoint).toBe('room_consent_request');
      expect(answers.length).toBe(0);
    });

    it('a view that shows the reduction in force stops nothing: only its "recorded" or "replayed" removes it', async () => {
      keep();
      client.start();
      answers[0].answer.reject(notPersisted(true));
      await flush();
      expect(client.notice()).toBe('retrying');
      reads[0].answer.resolve({
        ...view('open'),
        mine: 'no_series',
        basedOnSeq: 1,
        etag: 'held',
      });
      await flush();
      expect(kept()).toBeDefined();
      expect(client.pending()).toBe(true);
      await vi.advanceTimersByTimeAsync(2000);
      expect(answers.length).toBe(2);
      answers[1].answer.resolve({
        outcome: 'replayed',
        view: { ...view('open'), mine: 'no_series', etag: 'r' },
      });
      await flush();
      expect(kept()).toBeUndefined();
      expect(client.notice()).toBeUndefined();
      expect(client.pending()).toBe(false);
    });

    it('destroy() keeps the entry for the next client', async () => {
      await startWith(view('open'));
      void client.answer(press('no'));
      answers[0].answer.reject(notPersisted(false));
      await flush();
      client.destroy();
      expect(kept()?.body.choice).toBe('no_series');
      client = keeping();
      client.start();
      expect(answers[1].req).toEqual(answers[0].req);
      expect(client.notice()).toBe('retrying');
    });

    it('a 400 ends the retries; the entry is kept, marked, until its result is dismissed', async () => {
      keep();
      client.start();
      answers[0].answer.reject(err(400, { error: 'invalid_request' }));
      await flush();
      expect(kept()?.refused).toBe('invalid_request');
      expect(client.result()).toBe('not_saved');
      client.dismissResult();
      expect(kept()).toBeUndefined();
    });

    it('storage that throws: nothing kept, the retries still run, nothing breaks', async () => {
      const boom = () => {
        throw new Error('quota');
      };
      client.destroy();
      client = keeping({ storage: { get: boom, set: boom, remove: boom } });
      await startWith(view('open'));
      const done = client.answer(press('no'));
      answers[0].answer.reject(notPersisted(true));
      await flush();
      // Not the kept notice: closing the page would lose it.
      expect(client.notice()).toBe('retrying_unkept');
      await vi.advanceTimersByTimeAsync(2000);
      answers[1].answer.resolve({
        outcome: 'recorded',
        view: { ...view('open'), mine: 'no_series', etag: 'n' },
      });
      expect(await done).toBe('recorded');
    });

    it('the default storage wraps localStorage in try/catch', () => {
      const s = localMeetingConsentStorage();
      s.set('k', 'v');
      expect(s.get('k')).toBe('v');
      s.remove('k');
      expect(s.get('k')).toBeNull();
      const boom = () => {
        throw new Error('denied');
      };
      vi.stubGlobal('localStorage', {
        getItem: boom,
        setItem: boom,
        removeItem: boom,
      });
      try {
        expect(() => s.set('k', 'v')).not.toThrow();
        expect(s.get('k')).toBeNull();
        expect(() => s.remove('k')).not.toThrow();
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it('without a pendingKey nothing is kept', async () => {
      client.destroy();
      client = keeping({ pendingKey: undefined });
      await startWith(view('open'));
      void client.answer(press('no'));
      expect(storage.sets).toBe(0);
    });

    it('as the page hides or goes away, the pending reduction is sent once through sendBeaconLike', async () => {
      await startWith(view('open'));
      vis.set(true);
      hide.fire();
      expect(beacons).toEqual([]);
      vis.set(false);
      await flush();
      void client.answer(press('no'));
      answers[0].answer.reject(notPersisted(false));
      await flush();
      vis.set(true);
      hide.fire();
      expect(beacons).toEqual([['room_consent_answer', answers[0].req]]);
      vis.set(false);
      await flush();
      hide.fire();
      expect(beacons.length).toBe(2);
      // A hook that throws changes nothing.
      client.destroy();
      keep();
      client = keeping({
        sendBeaconLike: () => {
          throw new Error('blocked');
        },
      });
      client.start();
      expect(() => hide.fire()).not.toThrow();
      expect(client.notice()).toBe('retrying');
    });

    // Review findings on #3584 (two tabs, storage failures, a series
    // withdrawal kept under another call, terminal statuses, hidden tabs).

    it('F1 two tabs: a tab that finishes removes only its own entry, never the other tab’s newer withdrawal', async () => {
      // Tab A: a "no" to every call, not stored yet.
      await startWith(view('open'));
      const a = client.answer(press('no'));
      answers[0].answer.reject(notPersisted(false));
      await flush();
      expect(entries().map((e) => e.body.choice)).toEqual(['no_series']);
      // Tab B, same browser: withdraws from every call, not stored yet.
      vi.setSystemTime(T0 + 1000);
      const tabB = keeping();
      tabB.start();
      reads[reads.length - 1].answer.resolve(yesView());
      await flush();
      void tabB.answer(pressOn(tabB, 'withdraw-series'));
      const b = answers.length - 1;
      expect(answers[b].req.choice).toBe('withdraw_series');
      answers[b].answer.reject(notPersisted(false));
      await flush();
      expect(entries().map((e) => e.body.choice)).toEqual([
        'no_series',
        'withdraw_series',
      ]);
      // A's retry is stored: A removes its own entry and only that.
      await vi.advanceTimersByTimeAsync(2000);
      const aRetry = answers.findIndex(
        (x, i) => i > b && x.req.choice === 'no_series',
      );
      answers[aRetry].answer.resolve({
        outcome: 'recorded',
        view: { ...view('open'), mine: 'no_series', basedOnSeq: 1, etag: 'a' },
      });
      expect(await a).toBe('recorded');
      expect(entries().map((e) => e.body.choice)).toEqual(['withdraw_series']);
      // B closes before its withdrawal is stored: the next client sends it.
      tabB.destroy();
      client.destroy();
      const before = answers.length;
      client = keeping();
      client.start();
      expect(answers.length).toBe(before + 1);
      expect(answers[before].req).toEqual(answers[b].req);
      expect(client.notice()).toBe('retrying_withdrawal');
    });

    it('F1 two tabs: one tab’s answer never overwrites the other’s withdrawal; a reopen sends both, oldest first, each removed once settled', async () => {
      // Both tabs open.
      await startWith(yesView());
      const tabB = keeping();
      tabB.start();
      reads[reads.length - 1].answer.resolve(view('open'));
      await flush();
      // Tab A withdraws from every call; not stored.
      void client.answer(press('withdraw-series'));
      answers[0].answer.reject(notPersisted(false));
      await flush();
      // Tab B: a "no", not stored.
      vi.setSystemTime(T0 + 1000);
      void tabB.answer(pressOn(tabB, 'no'));
      answers[answers.length - 1].answer.reject(notPersisted(false));
      await flush();
      expect(entries().map((e) => e.body.choice)).toEqual([
        'withdraw_series',
        'no_series',
      ]);
      tabB.destroy();
      client.destroy();
      // Reopen: the oldest first (the withdrawal), the other kept meanwhile.
      const before = answers.length;
      client = keeping();
      client.start();
      expect(answers.length).toBe(before + 1);
      expect(answers[before].req.choice).toBe('withdraw_series');
      expect(entries().length).toBe(2);
      answers[before].answer.resolve({
        outcome: 'recorded',
        view: { ...view('fresh'), mine: 'withdrawn', basedOnSeq: 2, etag: 'w' },
      });
      await flush();
      // The "no" is sent too: only its own "recorded"/"replayed" removes it.
      expect(entries().map((e) => e.body.choice)).toEqual(['no_series']);
      expect(answers.length).toBe(before + 2);
      expect(answers[before + 1].req.choice).toBe('no_series');
      answers[before + 1].answer.resolve({
        outcome: 'recorded',
        view: { ...view('fresh'), mine: 'withdrawn', basedOnSeq: 3, etag: 'n' },
      });
      await flush();
      expect(entries()).toEqual([]);
      expect(client.pending()).toBe(false);
    });

    it('F2 a browser that cannot keep it (throws, full quota, cannot list keys): told to stay on the page, never the kept notice', async () => {
      const boom = () => {
        throw new Error('quota');
      };
      const cases: IMeetingConsentStorage[] = [
        { get: boom, set: boom, remove: boom, keys: boom },
        {
          get: () => null,
          set: () => undefined,
          remove: () => undefined,
          keys: () => [],
        },
        {
          get: (k) => storage.get(k),
          set: (k, v) => storage.set(k, v),
          remove: (k) => storage.remove(k),
        },
      ];
      for (const [i, s] of cases.entries()) {
        client.destroy();
        answers.length = 0;
        reads.length = 0;
        client = keeping({ storage: s });
        await startWith(yesView());
        void client.answer(press('withdraw-series'));
        answers[0].answer.reject(notPersisted(false));
        await flush();
        expect(client.notice(), `case ${i}`).toBe('retrying_withdrawal_unkept');
      }
      expect(
        consentNoticeText(
          'retrying_withdrawal_unkept',
          MEETING_CONSENT_LABELS_EN,
          'off',
        ),
      ).toBe(
        'Not saved yet — retrying. We could not save this on this device: stay on this page until it is sent. Recording stops as soon as this is saved.',
      );
      expect(
        consentNoticeText('retrying_unkept', MEETING_CONSENT_LABELS_EN, 'off'),
      ).toBe(
        'Not saved yet — retrying. We could not save this on this device: stay on this page until it is sent. Recording stays off.',
      );
      expect(
        consentNoticeText(
          'retrying_unkept',
          MEETING_CONSENT_LABELS_EN,
          'recording',
        ),
      ).toBe(
        consentNoticeText(
          'retrying_withdrawal_unkept',
          MEETING_CONSENT_LABELS_EN,
        ),
      );
    });

    it('F2 storage cleared during the retries: kept again on the next retry; when it cannot be, the notice changes to say so', async () => {
      await startWith(yesView());
      void client.answer(press('withdraw-series'));
      answers[0].answer.reject(notPersisted(false));
      await flush();
      const notices = [client.notice()];
      expect(entries().length).toBe(1);
      storage.items.clear();
      await vi.advanceTimersByTimeAsync(2000);
      expect(answers.length).toBe(2);
      notices.push(client.notice());
      expect(entries().map((e) => e.body)).toEqual([answers[0].req]);
      // Cleared again, and now the browser keeps nothing.
      storage.items.clear();
      storage.refuse = true;
      answers[1].answer.reject(notPersisted(false));
      await flush();
      await vi.advanceTimersByTimeAsync(2000);
      expect(answers.length).toBe(3);
      notices.push(client.notice());
      // It can keep again: the notice goes back.
      storage.refuse = false;
      answers[2].answer.reject(notPersisted(false));
      await flush();
      await vi.advanceTimersByTimeAsync(4000);
      expect(answers.length).toBe(4);
      notices.push(client.notice());
      expect(notices).toEqual([
        'retrying_withdrawal',
        'retrying_withdrawal',
        'retrying_withdrawal_unkept',
        'retrying_withdrawal',
      ]);
      expect(entries().length).toBe(1);
    });

    it('F3 a series withdrawal kept under call M1 is sent to M1 when the same user opens call M2, never through M2', async () => {
      const M1 = { spaceID: 'space1', meetingID: 'm1', userID: 'u1' };
      client.destroy();
      client = keeping({ pendingKey: M1 });
      await startWith(yesView());
      void client.answer(press('withdraw-series'));
      answers[0].answer.reject(notPersisted(false));
      await flush();
      client.destroy();
      const withdrawal = answers[0].req;
      // Another user's entry on this device is not theirs to send.
      storage.items.set(
        'sneat.meeting.consent.pending.2:space1:m9:u2#x',
        JSON.stringify({
          endpoint: 'room_consent_answer',
          body: withdrawal,
          createdAt: T0,
          at: { spaceID: 'space1', meetingID: 'm9', userID: 'u2' },
        }),
      );
      const elsewhere: [unknown, IMeetingConsentAnswerRequest][] = [];
      const reply = deferred<IMeetingConsentAnswerResponse>();
      const sent = answers.length;
      client = keeping({
        pendingKey: { ...M1, meetingID: 'm2' },
        answerElsewhere: (at, req) => {
          elsewhere.push([at, req]);
          return reply.promise;
        },
      });
      client.start();
      await flush();
      expect(elsewhere).toEqual([
        [{ spaceID: 'space1', meetingID: 'm1' }, withdrawal],
      ]);
      expect(answers.length).toBe(sent);
      reply.resolve({
        outcome: 'recorded',
        view: { ...view('fresh'), mine: 'withdrawn', etag: 'w' },
      });
      await flush();
      expect(entries().map((e) => e.at.userID)).toEqual(['u2']);
      // M1's view is not M2's: nothing of it is adopted.
      expect(client.view()).toBeUndefined();
    });

    it('F3 without answerElsewhere, or when it fails, the M1 entry stays for the next open', async () => {
      storage.items.set(
        'sneat.meeting.consent.pending.2:space1:m1:u1#a',
        JSON.stringify({
          endpoint: 'room_consent_answer',
          body: withdrawBody(),
          createdAt: T0,
          at: { spaceID: 'space1', meetingID: 'm1', userID: 'u1' },
        }),
      );
      const M2 = { spaceID: 'space1', meetingID: 'm2', userID: 'u1' };
      client.destroy();
      client = keeping({ pendingKey: M2 });
      client.start();
      await flush();
      expect(answers.length).toBe(0);
      expect(entries().length).toBe(1);
      client.destroy();
      let tries = 0;
      client = keeping({
        pendingKey: M2,
        answerElsewhere: () => {
          tries++;
          return Promise.reject(new Error('offline'));
        },
      });
      client.start();
      await flush();
      expect(tries).toBe(1);
      expect(entries().length).toBe(1);
      client.destroy();
      client = keeping({
        pendingKey: M2,
        answerElsewhere: () => {
          tries++;
          return Promise.resolve({
            outcome: 'replayed',
            view: { ...view('fresh'), mine: 'withdrawn' },
          } as IMeetingConsentAnswerResponse);
        },
      });
      client.start();
      await flush();
      expect(tries).toBe(2);
      expect(entries()).toEqual([]);
    });

    for (const status of [404, 410]) {
      it(`R2.3 a bare ${status} is not "the meeting is gone": the withdrawal is retried until stored, never ended`, async () => {
        await startWith(yesView());
        const done = client.answer(press('withdraw-series'));
        answers[0].answer.reject(err(status));
        await flush();
        // The backend answers a missing meeting with a 200 not_found
        // refusal; a bare 404/410 is a deploy or proxy fault.
        expect(client.notice()).toBe('retrying_withdrawal');
        expect(client.pending()).toBe(true);
        await vi.advanceTimersByTimeAsync(2000);
        expect(answers.length).toBe(2);
        expect(answers[1].req).toEqual(answers[0].req);
        let settled = 1;
        for (let t = 0; t < 600; t++) {
          for (; settled < answers.length; settled++) {
            answers[settled].answer.reject(err(status));
          }
          await vi.advanceTimersByTimeAsync(1000);
        }
        if (answers.length === settled) {
          await vi.advanceTimersByTimeAsync(31_000);
        }
        expect(answers.length).toBe(settled + 1);
        // Still retrying (at most 30 s apart), never given up.
        expect(answers.length).toBeGreaterThan(10);
        expect(client.notice()).toBe('retrying_withdrawal');
        expect(entries().length).toBe(1);
        answers[answers.length - 1].answer.resolve({
          outcome: 'recorded',
          view: { ...view('fresh'), mine: 'withdrawn', etag: 'w' },
        });
        expect(await done).toBe('recorded');
        expect(entries()).toEqual([]);
      });
    }

    it('R2.3 a not_found refusal still ends with the truthful "gone" notice', async () => {
      await startWith(yesView());
      const done = client.answer(press('withdraw-series'));
      answers[0].answer.resolve({
        outcome: 'refused',
        reason: 'not_found',
        view: { ...view('fresh'), mine: 'yes_series', etag: 'g' },
      } as IMeetingConsentAnswerResponse);
      expect(await done).toBe('refused');
      expect(client.result()).toBe('gone');
    });

    it('a not_found refusal that takes the view still leaves the "gone" notice a state to show in', async () => {
      await startWith(yesView());
      const done = client.answer(press('withdraw-series'));
      answers[0].answer.resolve({
        outcome: 'refused',
        reason: 'not_found',
        view: { reason: 'not_found' },
      } as unknown as IMeetingConsentAnswerResponse);
      expect(await done).toBe('refused');
      expect(client.result()).toBe('gone');
      expect(client.view()).toBeUndefined();
      // Nothing to answer, recording unknown, no control: the notice shows.
      expect(client.state()).toEqual({
        recording: 'unknown',
        canControlRecording: false,
      });
      client.dismissResult();
      expect(client.state()).toBeUndefined();
    });

    it('F4 the "gone" notice says the answer was not saved, and nothing about recording', () => {
      expect(consentNoticeText('gone', MEETING_CONSENT_LABELS_EN)).toBe(
        'Your answer was not saved: this meeting is no longer available.',
      );
    });

    it('F4 while the tab is hidden a withdrawal is retried at most once a minute, and at once on return', async () => {
      await startWith(yesView());
      void client.answer(press('withdraw-series'));
      vis.set(true);
      const fail = () => {
        for (const x of answers) x.answer.reject(new Error('offline'));
      };
      for (let s = 0; s < 600; s++) {
        fail();
        await vi.advanceTimersByTimeAsync(1000);
      }
      expect(answers.length).toBeGreaterThanOrEqual(9);
      expect(answers.length).toBeLessThanOrEqual(11);
      fail();
      await flush();
      const n = answers.length;
      vis.set(false);
      await flush();
      expect(answers.length).toBe(n + 1);
    });

    describe('round 2 review fixes', () => {
      const M1 = { spaceID: 'space1', meetingID: 'm1', userID: 'u1' };
      const M2 = { spaceID: 'space1', meetingID: 'm2', userID: 'u1' };
      const keepAt = (
        k: typeof M1,
        b: IMeetingConsentAnswerRequest,
        createdAt: number,
        op = 'a',
      ) =>
        storage.items.set(
          `${meetingConsentPendingKey(k)}#${op}`,
          JSON.stringify({
            endpoint: 'room_consent_answer',
            body: b,
            createdAt,
            at: k,
          }),
        );

      const refusals: [
        string,
        () => Promise<IMeetingConsentAnswerResponse>,
        /** Refused for good there: kept, marked; its own call shows this. */
        ('gone' | 'not_saved')?,
      ][] = [
        [
          'refused consent_unavailable',
          () =>
            Promise.resolve({
              outcome: 'refused',
              reason: 'consent_unavailable',
              view: { ...view('fresh'), mine: 'yes_series' },
            } as IMeetingConsentAnswerResponse),
        ],
        [
          'refused not_found',
          () =>
            Promise.resolve({
              outcome: 'refused',
              reason: 'not_found',
              view: { ...view('fresh'), mine: 'yes_series' },
            } as IMeetingConsentAnswerResponse),
          'gone',
        ],
        ['a 400', () => Promise.reject(err(400)), 'not_saved'],
        ['no answer', () => Promise.reject(new Error('offline'))],
      ];
      for (const [name, reply, terminal] of refusals) {
        it(`R2.1 a withdrawal from another call ${name} there is kept, and this call says so`, async () => {
          keepAt(M1, withdrawBody(), T0);
          client.destroy();
          let tries = 0;
          client = keeping({
            pendingKey: M2,
            answerElsewhere: () => {
              tries++;
              return reply();
            },
          });
          client.start();
          await flush();
          expect(tries).toBe(1);
          expect(entries().length).toBe(1);
          expect(client.result()).toBe(
            terminal ? 'elsewhere_refused' : 'elsewhere_not_saved',
          );
          client.destroy();
          client = keeping({ pendingKey: M1 });
          client.start();
          if (terminal) {
            // Refused for good: never sent again; its own call says why.
            expect(answers.length).toBe(0);
            expect(client.result()).toBe(terminal);
          } else {
            // Its own call, opened again, sends it through the main path.
            expect(answers.length).toBe(1);
            expect(answers[0].req).toEqual(withdrawBody());
          }
        });
      }

      it('R2.1 settled there (recorded or replayed): removed, no notice', async () => {
        keepAt(M1, withdrawBody(), T0);
        client.destroy();
        client = keeping({
          pendingKey: M2,
          answerElsewhere: () =>
            Promise.resolve({
              outcome: 'recorded',
              view: { ...view('fresh'), mine: 'withdrawn' },
            } as IMeetingConsentAnswerResponse),
        });
        client.start();
        await flush();
        expect(entries()).toEqual([]);
        expect(client.notice()).toBeUndefined();
      });

      it('R2.1 the "not saved yet" words for an answer from another call exist in every set', () => {
        const texts = [
          MEETING_CONSENT_LABELS_EN,
          MEETING_CONSENT_LABELS_DE,
          MEETING_CONSENT_LABELS_RU,
        ].map((l) => consentNoticeText('elsewhere_not_saved', l, 'off'));
        expect(texts[0]).toBe(
          'An answer you gave in another meeting is not saved yet — retrying.',
        );
        expect(new Set(texts).size).toBe(3);
        for (const t of texts)
          expect(t).not.toBe(MEETING_CONSENT_LABELS_EN.noticeNotSaved);
      });

      it('R2.2 the user key is exact: user "alice" never sends or shows the entries of user "alice#second"', async () => {
        const alice = {
          spaceID: 'space1',
          meetingID: 'sess1',
          userID: 'alice',
        };
        const second = { ...alice, userID: 'alice#second' };
        // Keys as the previous scheme wrote them (raw ids, `#` unescaped):
        // here, elsewhere, and a bare legacy key with no `at`.
        const raw = (k: typeof alice) =>
          `sneat.meeting.consent.pending.2:${k.spaceID}:${k.meetingID}:${k.userID}`;
        const entry = (at?: typeof alice) =>
          JSON.stringify({
            endpoint: 'room_consent_answer',
            body: withdrawBody(),
            createdAt: T0,
            ...(at ? { at } : {}),
          });
        storage.items.set(`${raw(second)}#op1`, entry(second));
        storage.items.set(
          `${raw({ ...second, meetingID: 'm1' })}#op2`,
          entry({ ...second, meetingID: 'm1' }),
        );
        storage.items.set(raw(second), entry());
        storage.items.set(`${raw(second)}#op3`, entry());
        client.destroy();
        const elsewhere: unknown[] = [];
        client = keeping({
          pendingKey: alice,
          answerElsewhere: (at) => {
            elsewhere.push(at);
            return new Promise(() => undefined);
          },
        });
        client.start();
        await flush();
        expect(answers.length).toBe(0);
        expect(elsewhere).toEqual([]);
        expect(client.notice()).toBeUndefined();
        expect(client.pending()).toBe(false);
        expect(entries().length).toBe(4);
      });

      it('R2.2 key components are encoded, so no id can reach into another one', () => {
        expect(
          meetingConsentPendingKey({
            spaceID: 's:1',
            meetingID: 'm#1',
            userID: 'alice#second',
          }),
        ).toBe('sneat.meeting.consent.pending.2:s%3A1:m%231:alice%23second');
        expect(meetingConsentPendingKey(KEY)).toBe(STORE_KEY);
      });

      it("R2.2 an entry under this user's key whose stored identity is another user's is never sent", async () => {
        storage.items.set(
          `${STORE_KEY}#x`,
          JSON.stringify({
            endpoint: 'room_consent_answer',
            body: withdrawBody(),
            createdAt: T0,
            at: { ...KEY, userID: 'u2' },
          }),
        );
        client.start();
        await flush();
        expect(answers.length).toBe(0);
      });

      it('R2.4 a failure notice is not erased when the next kept entry starts and is stored', async () => {
        keepAt(KEY, withdrawBody(), T0 - 2000, 'a');
        keepAt(KEY, { ...noBody(), choice: 'no_call' }, T0 - 1000, 'b');
        client.start();
        expect(answers.length).toBe(1);
        expect(answers[0].req.choice).toBe('withdraw_series');
        answers[0].answer.reject(err(400));
        await flush();
        expect(client.result()).toBe('not_saved');
        // The next one went at once; its retry notice does not hide the failure.
        expect(answers.length).toBe(2);
        expect(answers[1].req.choice).toBe('no_call');
        expect(client.result()).toBe('not_saved');
        answers[1].answer.reject(notPersisted(false));
        await flush();
        expect(client.result()).toBe('not_saved');
        // The live line says what is true now, beside the result.
        expect(client.notice()).toBe('retrying');
        client.dismissResult();
        expect(client.result()).toBeUndefined();
        expect(client.notice()).toBe('retrying');
        await vi.advanceTimersByTimeAsync(2000);
        answers[2].answer.resolve({
          outcome: 'recorded',
          view: { ...view('open'), mine: 'no_call', etag: 'n' },
        });
        await flush();
        expect(client.notice()).toBeUndefined();
      });

      it('R2.4 a fast success right after a failure leaves the failure on screen until seen', async () => {
        keepAt(KEY, withdrawBody(), T0 - 2000, 'a');
        keepAt(KEY, { ...noBody(), choice: 'no_call' }, T0 - 1000, 'b');
        client.start();
        answers[0].answer.resolve({
          outcome: 'refused',
          reason: 'not_found',
          view: { ...view('fresh'), mine: 'yes_series', etag: 'g' },
        } as IMeetingConsentAnswerResponse);
        await flush();
        answers[1].answer.resolve({
          outcome: 'recorded',
          view: { ...view('open'), mine: 'no_call', etag: 'n' },
        });
        await flush();
        // The refused one stays, marked, until its result is dismissed.
        expect(entries().map((e) => e.refused)).toEqual(['not_found']);
        expect(client.result()).toBe('gone');
        client.dismissResult();
        expect(client.result()).toBeUndefined();
        expect(entries()).toEqual([]);
      });

      it('R2.4 a resumed entry that ends in a refusal or a 400: once dismissed, no stale "retrying" is left', async () => {
        for (const end of ['refused', '400'] as const) {
          client.destroy();
          storage.items.clear();
          answers.length = 0;
          keepAt(KEY, withdrawBody(), T0 - 2000, 'a');
          client = keeping();
          client.start();
          expect(client.notice()).toBe('retrying_withdrawal');
          if (end === 'refused') {
            answers[0].answer.resolve({
              outcome: 'refused',
              reason: 'not_found',
              view: { ...view('fresh'), mine: 'yes_series', etag: 'g' },
            } as IMeetingConsentAnswerResponse);
          } else {
            answers[0].answer.reject(err(400));
          }
          await flush();
          expect(client.result(), end).toBe(
            end === 'refused' ? 'gone' : 'not_saved',
          );
          expect(client.notice(), end).toBeUndefined();
          client.dismissResult();
          expect(client.result(), end).toBeUndefined();
        }
      });

      it('R2.4 two failures in a row: each is shown until dismissed, the older first', async () => {
        keepAt(KEY, withdrawBody(), T0 - 2000, 'a');
        keepAt(KEY, { ...noBody(), choice: 'no_call' }, T0 - 1000, 'b');
        client.destroy();
        client = keeping({
          answerElsewhere: () => Promise.reject(new Error('offline')),
        });
        keepAt(M1, withdrawBody(), T0 - 3000, 'c');
        client.start();
        await flush();
        answers[0].answer.reject(err(400));
        await flush();
        expect(client.result()).toBe('elsewhere_not_saved');
        client.dismissResult();
        expect(client.result()).toBe('not_saved');
        client.dismissResult();
        expect(client.notice()).toBe('retrying');
      });

      it('R2.5 a first write that fails is kept once storage works again', async () => {
        storage.refuse = true;
        await startWith(yesView());
        void client.answer(press('withdraw-series'));
        answers[0].answer.reject(notPersisted(false));
        await flush();
        expect(client.notice()).toBe('retrying_withdrawal_unkept');
        expect(entries()).toEqual([]);
        storage.refuse = false;
        await vi.advanceTimersByTimeAsync(2000);
        answers[1].answer.reject(notPersisted(false));
        await flush();
        expect(client.notice()).toBe('retrying_withdrawal');
        expect(entries().map((e) => e.body)).toEqual([answers[0].req]);
      });

      it('R2.5 a storage whose listing throws is not kept: a reload could not find it', async () => {
        client.destroy();
        client = keeping({
          storage: {
            get: (k) => storage.get(k),
            set: (k, v) => storage.set(k, v),
            remove: (k) => storage.remove(k),
            keys: () => {
              throw new Error('denied');
            },
          },
        });
        await startWith(yesView());
        void client.answer(press('withdraw-series'));
        answers[0].answer.reject(notPersisted(false));
        await flush();
        expect(client.notice()).toBe('retrying_withdrawal_unkept');
      });
    });

    describe('round 4 review fixes', () => {
      const yes = (recording: string, etag: string): IMeetingConsentView =>
        ({
          ...view('fresh'),
          mine: 'yes_series',
          recording,
          canControlRecording: true,
          etag,
        }) as IMeetingConsentView;

      it('R4.1 an own withdrawal not stored yet shows as "withdrawn" at once: no yes, no Start, no "Everyone here agreed"', async () => {
        await startWith(yes('off', 'y1'));
        expect(client.state()?.mine).toBe('series');
        expect(consentControl(client.state()!)).toBe('start');
        const done = client.answer(press('withdraw-series'));
        // At once, before any reply.
        expect(client.state()?.mine).toBe('withdrawn');
        expect(consentControl(client.state()!)).toBeUndefined();
        answers[0].answer.reject(notPersisted(false));
        await flush();
        // The next read still carries the yes (nothing stored).
        client.refresh();
        reads[1].answer.resolve(yes('recording', 'y2'));
        await flush();
        const s = client.state()!;
        expect(s.mine).toBe('withdrawn');
        expect(consentControl(s)).toBe('stop');
        expect(consentStatusText(s, MEETING_CONSENT_LABELS_EN)).not.toContain(
          'Everyone here agreed',
        );
        // Recording off again while it is still not stored: Start is still withheld.
        client.refresh();
        reads[2].answer.resolve(yes('off', 'y3'));
        await flush();
        expect(consentControl(client.state()!)).toBeUndefined();
        await vi.advanceTimersByTimeAsync(2000);
        answers[1].answer.resolve({
          outcome: 'recorded',
          view: { ...yes('off', 'w'), mine: 'withdrawn' },
        });
        expect(await done).toBe('recorded');
        await flush();
        // Stored: the server's state again (its own Start rights).
        expect(client.state()?.mine).toBe('withdrawn');
        expect(consentControl(client.state()!)).toBe('start');
      });

      it('R4.1 a resumed withdrawal shows at once on start, and never as a yes', async () => {
        keep({ body: withdrawBody() });
        client.start();
        reads[0].answer.resolve(yes('recording', 'y1'));
        await flush();
        const s = client.state()!;
        expect(s.mine).toBe('withdrawn');
        expect(consentStatusText(s, MEETING_CONSENT_LABELS_EN)).not.toContain(
          'Everyone here agreed',
        );
      });

      it('R4.1 a call withdrawal or "no" pending beside a series yes shows "except this call"; a "no" shows its no', async () => {
        await startWith({ ...yes('off', 'y1'), mine: 'yes_call' });
        void client.answer(press('withdraw-call'));
        expect(client.state()?.mine).toBe('withdrawn');
        client.destroy();
        answers.length = 0;
        reads.length = 0;
        keep({ body: { ...noBody(), choice: 'no_call' } });
        client = keeping();
        client.start();
        reads[0].answer.resolve(yes('off', 'y2'));
        await flush();
        expect(client.state()?.mine).toBe('series-except-call');
        expect(consentControl(client.state()!)).toBeUndefined();
        client.destroy();
        answers.length = 0;
        reads.length = 0;
        storage.items.clear();
        client = keeping();
        await startWith(view('open'));
        void client.answer(press('no'));
        expect(client.state()?.mine).toBe('no-series');
      });

      it('R4.2 an unrecognised 200 read body is a failed read: error set, failures counted, "unknown" at the threshold', async () => {
        await startWith({ ...view('fresh'), etag: 'f1' });
        expect(client.state()?.recording).toBe('off');
        await vi.advanceTimersByTimeAsync(15_000);
        reads[1].answer.resolve({ surprise: true } as never);
        await flush();
        expect(client.error()).toEqual({ reason: 'invalid_response' });
        expect(client.state()?.recording).toBe('off');
        await vi.advanceTimersByTimeAsync(60_000);
        reads[2].answer.resolve({ surprise: true } as never);
        await flush();
        expect(client.state()?.recording).toBe('unknown');
        // A good read puts it back.
        await vi.advanceTimersByTimeAsync(60_000);
        reads[3].answer.resolve({ ...view('fresh'), etag: 'f2' });
        await flush();
        expect(client.state()?.recording).toBe('off');
        expect(client.error()).toBeUndefined();
      });

      it('R4.m1 a withdrawal retrying against a hanging transport does not starve the reads', async () => {
        client.destroy();
        client = keeping({ requestTimeoutMs: 30_000 });
        await startWith(yes('recording', 'y1'));
        void client.answer(press('withdraw-series'));
        const before = reads.length;
        for (let t = 0; t < 60; t++) {
          for (const r of reads.slice(before))
            r.answer.resolve(yes('recording', `r${t}`));
          await vi.advanceTimersByTimeAsync(1000);
        }
        // Every 5 s while recording: about 12 in a minute, never 3.
        expect(reads.length - before).toBeGreaterThanOrEqual(10);
      });

      it('R4.m2 a transport that throws at once leaves no unhandled rejection behind', async () => {
        const unhandled: unknown[] = [];
        const onUnhandled = (r: unknown) => unhandled.push(r);
        process.on('unhandledRejection', onUnhandled);
        try {
          client.destroy();
          client = keeping({
            answer: () => {
              throw new Error('sync boom');
            },
          });
          await startWith(yes('off', 'y1'));
          void client.answer(press('withdraw-series'));
          await flush();
          expect(client.notice()).toBe('retrying_withdrawal');
          await vi.advanceTimersByTimeAsync(65_000);
          await flush();
          expect(unhandled).toEqual([]);
        } finally {
          process.off('unhandledRejection', onUnhandled);
        }
      });

      it('R4.m4 user "u1" never removes or reads user "u10"’s entries (exact key, `#` included)', async () => {
        const u10 = `${meetingConsentPendingKey({ ...KEY, userID: 'u10' })}`;
        storage.items.set(`${u10}#broken`, '{not json');
        storage.items.set(
          `${u10}#yes`,
          JSON.stringify({
            endpoint: 'room_consent_answer',
            body: { ...noBody(), choice: 'yes_series' },
            createdAt: T0,
            at: { ...KEY, userID: 'u10' },
          }),
        );
        storage.items.set(
          `${u10}#w`,
          JSON.stringify({
            endpoint: 'room_consent_answer',
            body: withdrawBody(),
            createdAt: T0,
            at: { ...KEY, userID: 'u10' },
          }),
        );
        const before = new Map(storage.items);
        client.start();
        await flush();
        expect(answers.length).toBe(0);
        expect(storage.items).toEqual(before);
      });
    });

    describe('round 3 review fixes', () => {
      const M1 = { spaceID: 'space1', meetingID: 'm1', userID: 'u1' };
      const M2 = { spaceID: 'space1', meetingID: 'm2', userID: 'u1' };
      const at = (
        k: typeof M1,
        b: IMeetingConsentAnswerRequest,
        createdAt: number,
        op = 'a',
        over: object = {},
      ) =>
        storage.items.set(
          `${meetingConsentPendingKey(k)}#${op}`,
          JSON.stringify({
            endpoint: 'room_consent_answer',
            body: b,
            createdAt,
            at: k,
            ...over,
          }),
        );
      const refusedWith = (reason: string, mine: MeetingConsentWireMine) =>
        ({
          outcome: 'refused',
          reason,
          view: { ...view('fresh'), mine, etag: `r-${reason}` },
        }) as IMeetingConsentAnswerResponse;

      it('R3.1 a held view ("withdrawn", mineHeld) is not "stored": the entry stays and the same body is sent again', async () => {
        at(KEY, withdrawBody(), T0 - 1000);
        client.start();
        expect(answers.length).toBe(1);
        answers[0].answer.reject(notPersisted(true));
        reads[0].answer.resolve({
          ...view('fresh'),
          mine: 'withdrawn',
          mineHeld: true,
          etag: 'held',
        });
        await flush();
        expect(entries().length).toBe(1);
        expect(client.pending()).toBe(true);
        expect(client.notice()).toBe('retrying_withdrawal');
        await vi.advanceTimersByTimeAsync(2000);
        expect(answers.length).toBe(2);
        expect(answers[1].req).toEqual(withdrawBody());
      });

      it('R3.1 even a view that shows it in force, not held, removes nothing: only "recorded" or "replayed" for this body does', async () => {
        at(KEY, withdrawBody(), T0 - 1000);
        client.start();
        answers[0].answer.reject(notPersisted(false));
        reads[0].answer.resolve({
          ...view('fresh'),
          mine: 'withdrawn',
          etag: 'w',
        });
        await flush();
        expect(entries().length).toBe(1);
        await vi.advanceTimersByTimeAsync(2000);
        expect(answers.length).toBe(2);
        answers[1].answer.resolve({
          outcome: 'replayed',
          view: { ...view('fresh'), mine: 'withdrawn', etag: 'w2' },
        });
        await flush();
        expect(entries()).toEqual([]);
        expect(client.pending()).toBe(false);
      });

      it('R3.1 an outcome this build does not know is not "stored": kept and retried', async () => {
        at(KEY, withdrawBody(), T0 - 1000);
        client.start();
        answers[0].answer.resolve({
          outcome: 'queued',
          view: { ...view('fresh'), mine: 'yes_series', etag: 'q' },
        } as unknown as IMeetingConsentAnswerResponse);
        await flush();
        expect(entries().length).toBe(1);
        expect(client.notice()).toBe('retrying_withdrawal');
        await vi.advanceTimersByTimeAsync(2000);
        expect(answers.length).toBe(2);
      });

      it('R3.1 a wider withdrawal answered 400 keeps the "no" it replaced, and that "no" is sent again', async () => {
        at(KEY, { ...noBody(), choice: 'no_call' }, T0 - 1000);
        client.start();
        reads[0].answer.resolve(yesView());
        answers[0].answer.reject(notPersisted(false));
        await flush();
        const wider = client.answer(press('withdraw-series'));
        await flush();
        expect(answers[1].req.choice).toBe('withdraw_series');
        answers[1].answer.reject(err(400, { error: 'invalid_request' }));
        expect(await wider).toBe('failed');
        await flush();
        expect(client.result()).toBe('not_saved');
        const choices = entries().map((e) => e.body.choice);
        expect(choices).toContain('no_call');
        // The kept "no" goes on: resumed at once.
        expect(answers[2].req.choice).toBe('no_call');
      });

      it('R3.1 a wider withdrawal that is refused keeps the "no" it replaced', async () => {
        at(KEY, { ...noBody(), choice: 'no_call' }, T0 - 1000);
        client.start();
        reads[0].answer.resolve(yesView());
        answers[0].answer.reject(notPersisted(false));
        await flush();
        const wider = client.answer(press('withdraw-series'));
        await flush();
        answers[1].answer.resolve(
          refusedWith('scope_not_offered', 'yes_series'),
        );
        expect(await wider).toBe('refused');
        await flush();
        expect(entries().map((e) => e.body.choice)).toContain('no_call');
        expect(answers[2].req.choice).toBe('no_call');
      });

      it('R3.1 a wider withdrawal that is recorded removes the "no" it replaced', async () => {
        at(KEY, { ...noBody(), choice: 'no_call' }, T0 - 1000);
        client.start();
        reads[0].answer.resolve(yesView());
        answers[0].answer.reject(notPersisted(false));
        await flush();
        const wider = client.answer(press('withdraw-series'));
        await flush();
        answers[1].answer.resolve({
          outcome: 'recorded',
          view: { ...view('fresh'), mine: 'withdrawn', etag: 'w' },
        });
        expect(await wider).toBe('recorded');
        await flush();
        expect(entries()).toEqual([]);
      });

      it('R3.2 only the current key format is read: a bare key, an entry without `at`, or the older prefix is never sent, shown or removed', async () => {
        const legacy = 'sneat.meeting.consent.pending:space1:sess1:u1';
        const value = (withAt: boolean) =>
          JSON.stringify({
            endpoint: 'room_consent_answer',
            body: withdrawBody(),
            createdAt: T0,
            ...(withAt ? { at: KEY } : {}),
          });
        storage.items.set(legacy, value(false));
        storage.items.set(`${legacy}#old`, value(true));
        storage.items.set(STORE_KEY, value(true));
        storage.items.set(`${STORE_KEY}#noat`, value(false));
        const before = new Map(storage.items);
        client.destroy();
        const elsewhere: unknown[] = [];
        client = keeping({
          answerElsewhere: (a) => {
            elsewhere.push(a);
            return new Promise(() => undefined);
          },
        });
        client.start();
        await flush();
        expect(answers.length).toBe(0);
        expect(elsewhere).toEqual([]);
        expect(client.result()).toBeUndefined();
        expect(storage.items).toEqual(before);
      });

      it('R3.2 the key is versioned and every id encoded', () => {
        expect(STORE_KEY).toBe(
          'sneat.meeting.consent.pending.2:space1:sess1:u1',
        );
        expect(
          meetingConsentPendingKey({
            spaceID: 's:1',
            meetingID: 'm#1',
            userID: 'a%23b',
          }),
        ).toBe('sneat.meeting.consent.pending.2:s%3A1:m%231:a%2523b');
      });

      it('R3.2 without a storage listing nothing is resumed (no guessed key)', async () => {
        at(KEY, withdrawBody(), T0 - 1000);
        client.destroy();
        client = keeping({
          storage: {
            get: (k) => storage.get(k),
            set: (k, v) => storage.set(k, v),
            remove: (k) => storage.remove(k),
          },
        });
        client.start();
        await flush();
        expect(answers.length).toBe(0);
        expect(entries().length).toBe(1);
      });

      it('R3.3 the live retry and a result are two lines: a result never hides "Not saved yet — retrying"', async () => {
        at(M1, withdrawBody(), T0 - 3000);
        client.destroy();
        client = keeping({
          answerElsewhere: () => Promise.reject(new Error('offline')),
        });
        await startWith(yesView());
        void client.answer(press('withdraw-series'));
        answers[0].answer.reject(notPersisted(false));
        await flush();
        expect(client.result()).toBe('elsewhere_not_saved');
        expect(client.notice()).toBe('retrying_withdrawal');
        await vi.advanceTimersByTimeAsync(2000);
        answers[1].answer.reject(notPersisted(false));
        await flush();
        expect(client.notice()).toBe('retrying_withdrawal');
        expect(client.result()).toBe('elsewhere_not_saved');
      });

      it('R3.3 a press does not dismiss a result; dismissResult() does, oldest first', async () => {
        at(KEY, withdrawBody(), T0 - 2000, 'a');
        at(KEY, { ...noBody(), choice: 'no_call' }, T0 - 1000, 'b');
        client.start();
        reads[0].answer.resolve(view('open'));
        answers[0].answer.reject(err(400));
        await flush();
        answers[1].answer.resolve(refusedWith('not_found', 'answer_needed'));
        await flush();
        expect(client.result()).toBe('not_saved');
        expect(client.pending()).toBe(false);
        client.refresh();
        reads[1].answer.resolve({ ...view('open'), etag: 'open-again' });
        await flush();
        void client.answer(press('no'));
        await flush();
        expect(client.result()).toBe('not_saved');
        client.dismissResult();
        expect(client.result()).toBe('gone');
        client.dismissResult();
        expect(client.result()).toBeUndefined();
      });

      it('R3.3 a storage that cannot keep the first write warns at once, while the first request is still unresolved', async () => {
        storage.refuse = true;
        await startWith(yesView());
        void client.answer(press('withdraw-series'));
        await flush();
        expect(answers.length).toBe(1);
        expect(client.notice()).toBe('retrying_withdrawal_unkept');
        expect(client.pending()).toBe(true);
      });

      it('R3.3 a storage that keeps it says nothing before the first reply', async () => {
        await startWith(yesView());
        void client.answer(press('withdraw-series'));
        await flush();
        expect(client.notice()).toBeUndefined();
      });

      it('R3.3 a request that never answers is bounded: aborted after requestTimeoutMs and the same body sent again', async () => {
        client.destroy();
        client = keeping({ requestTimeoutMs: 10_000 });
        await startWith(yesView());
        void client.answer(press('withdraw-series'));
        await flush();
        expect(answers.length).toBe(1);
        await vi.advanceTimersByTimeAsync(10_000);
        expect(answers[0].signal?.aborted).toBe(true);
        expect(client.notice()).toBe('retrying_withdrawal');
        await vi.advanceTimersByTimeAsync(2000);
        expect(answers.length).toBe(2);
        expect(answers[1].req).toEqual(answers[0].req);
      });

      it('R3.3 a read that never answers is bounded too: reads go on', async () => {
        client.destroy();
        client = keeping({ requestTimeoutMs: 10_000 });
        client.start();
        expect(reads.length).toBe(1);
        await vi.advanceTimersByTimeAsync(10_000);
        expect(reads[0].signal?.aborted).toBe(true);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(reads.length).toBeGreaterThan(1);
      });

      it('R3.4 a withdrawal from another call is retried with backoff while the room stays open, until stored there', async () => {
        at(M1, withdrawBody(), T0);
        client.destroy();
        const replies: ReturnType<
          typeof deferred<IMeetingConsentAnswerResponse>
        >[] = [];
        client = keeping({
          pendingKey: M2,
          answerElsewhere: () => {
            const d = deferred<IMeetingConsentAnswerResponse>();
            replies.push(d);
            return d.promise;
          },
        });
        client.start();
        await flush();
        expect(replies.length).toBe(1);
        replies[0].reject(new Error('offline'));
        await flush();
        expect(client.result()).toBe('elsewhere_not_saved');
        await vi.advanceTimersByTimeAsync(2000);
        expect(replies.length).toBe(2);
        replies[1].reject(err(503));
        await flush();
        await vi.advanceTimersByTimeAsync(4000);
        expect(replies.length).toBe(3);
        replies[2].resolve({
          outcome: 'recorded',
          view: { ...view('fresh'), mine: 'withdrawn' },
        });
        await flush();
        expect(entries()).toEqual([]);
        // No longer true: the "not saved yet" result goes.
        expect(client.result()).toBeUndefined();
      });

      it('R3.4 destroy() stops the elsewhere retries', async () => {
        at(M1, withdrawBody(), T0);
        client.destroy();
        let tries = 0;
        client = keeping({
          pendingKey: M2,
          answerElsewhere: () => {
            tries++;
            return Promise.reject(new Error('offline'));
          },
        });
        client.start();
        await flush();
        client.destroy();
        await vi.advanceTimersByTimeAsync(120_000);
        expect(tries).toBe(1);
        expect(entries().length).toBe(1);
      });

      it('R3.5 an entry under this user’s key from a newer build (unknown endpoint or choice) is kept and skipped; only unparseable text goes', async () => {
        at(KEY, withdrawBody(), T0, 'v2', {
          endpoint: 'room_consent_answer_v2',
        });
        at(
          KEY,
          { ...withdrawBody(), choice: 'withdraw_everything' as never },
          T0,
          'c',
        );
        storage.items.set(`${STORE_KEY}#broken`, '{not json');
        client.start();
        await flush();
        expect(answers.length).toBe(0);
        expect([...storage.items.keys()].sort()).toEqual([
          `${STORE_KEY}#c`,
          `${STORE_KEY}#v2`,
        ]);
      });

      it('R3.6 a terminal refusal stops the retries but keeps the entry, marked, with its notice until dismissed; a reload shows it again and never re-sends it', async () => {
        at(KEY, withdrawBody(), T0 - 1000);
        client.start();
        answers[0].answer.resolve(refusedWith('not_found', 'answer_needed'));
        await flush();
        expect(client.result()).toBe('gone');
        expect(client.pending()).toBe(false);
        expect(entries().length).toBe(1);
        expect(entries()[0].refused).toBe('not_found');
        expect(entries()[0].body).toEqual(withdrawBody());
        await vi.advanceTimersByTimeAsync(120_000);
        expect(answers.length).toBe(1);
        client.destroy();
        client = keeping();
        client.start();
        await flush();
        expect(answers.length).toBe(1);
        expect(client.result()).toBe('gone');
        client.dismissResult();
        expect(client.result()).toBeUndefined();
        expect(entries()).toEqual([]);
      });

      it('R3.6 a 400 is terminal too: kept, marked, "not saved" until dismissed', async () => {
        at(KEY, withdrawBody(), T0 - 1000);
        client.start();
        answers[0].answer.reject(err(400, { error: 'invalid_request' }));
        await flush();
        expect(client.result()).toBe('not_saved');
        expect(entries()[0].refused).toBe('invalid_request');
        client.dismissResult();
        expect(entries()).toEqual([]);
      });

      it('R3.6 another call refuses it for good: not sent again at any open, and shown until dismissed', async () => {
        at(M1, withdrawBody(), T0);
        client.destroy();
        let tries = 0;
        client = keeping({
          pendingKey: M2,
          answerElsewhere: () => {
            tries++;
            return Promise.resolve(refusedWith('not_found', 'answer_needed'));
          },
        });
        client.start();
        await flush();
        expect(tries).toBe(1);
        expect(client.result()).toBe('elsewhere_refused');
        expect(entries()[0].refused).toBe('not_found');
        await vi.advanceTimersByTimeAsync(120_000);
        expect(tries).toBe(1);
        client.destroy();
        client = keeping({
          pendingKey: M2,
          answerElsewhere: () => {
            tries++;
            return new Promise(() => undefined);
          },
        });
        client.start();
        await flush();
        expect(tries).toBe(1);
        expect(client.result()).toBe('elsewhere_refused');
        client.dismissResult();
        expect(entries()).toEqual([]);
      });

      it('R3.6 consent_unavailable elsewhere is not terminal: retried', async () => {
        at(M1, withdrawBody(), T0);
        client.destroy();
        let tries = 0;
        client = keeping({
          pendingKey: M2,
          answerElsewhere: () => {
            tries++;
            return Promise.resolve(
              refusedWith('consent_unavailable', 'yes_series'),
            );
          },
        });
        client.start();
        await flush();
        await vi.advanceTimersByTimeAsync(2000);
        expect(tries).toBe(2);
        expect(entries()[0].refused).toBeUndefined();
      });

      it('R3.6 the words for a refused answer from another call exist in every set, and differ', () => {
        const texts = [
          MEETING_CONSENT_LABELS_EN,
          MEETING_CONSENT_LABELS_DE,
          MEETING_CONSENT_LABELS_RU,
        ].map((l) => consentNoticeText('elsewhere_refused', l, 'off'));
        expect(texts[0]).toBe(
          'An answer you gave in another meeting was not saved, and is not sent again. If that meeting is still there, please answer in it again.',
        );
        expect(new Set(texts).size).toBe(3);
      });

      it('R3.6 several refused entries show oldest first; dismissing with none left does nothing', async () => {
        at(KEY, withdrawBody(), T0 - 1000, 'late', { refused: 'not_found' });
        at(KEY, { ...noBody(), choice: 'no_call' }, T0 - 2000, 'early', {
          refused: 'invalid_request',
        });
        client.start();
        await flush();
        expect(answers.length).toBe(0);
        expect(client.result()).toBe('not_saved');
        client.dismissResult();
        expect(client.result()).toBe('gone');
        client.dismissResult();
        expect(entries()).toEqual([]);
        client.dismissResult();
        expect(client.result()).toBeUndefined();
      });

      it('R3.6 a refusal never overwrites an entry another tab changed meanwhile, nor breaks on a storage that throws', async () => {
        at(KEY, withdrawBody(), T0 - 1000);
        client.start();
        const key = `${STORE_KEY}#a`;
        storage.items.set(key, 'changed by another tab');
        answers[0].answer.resolve(refusedWith('not_found', 'answer_needed'));
        await flush();
        expect(storage.items.get(key)).toBe('changed by another tab');
        expect(client.result()).toBe('gone');
        // Dismissed: the other tab's text is not ours to remove.
        client.dismissResult();
        expect(storage.items.get(key)).toBe('changed by another tab');

        client.destroy();
        storage.items.clear();
        answers.length = 0;
        at(KEY, withdrawBody(), T0 - 1000);
        let throwing = false;
        client = keeping({
          storage: {
            get: (k) => {
              if (throwing) throw new Error('denied');
              return storage.get(k);
            },
            set: (k, v) => storage.set(k, v),
            remove: (k) => storage.remove(k),
            keys: () => storage.keys(),
          },
        });
        client.start();
        throwing = true;
        answers[0].answer.resolve(refusedWith('not_found', 'answer_needed'));
        await flush();
        expect(client.result()).toBe('gone');
        expect(entries()[0].refused).toBeUndefined();
      });

      it('R3.2 a listed key that cannot be read, or reads as nothing, is skipped', async () => {
        at(KEY, withdrawBody(), T0 - 1000, 'ok');
        client.destroy();
        client = keeping({
          storage: {
            get: (k) => {
              if (k.endsWith('#denied')) throw new Error('denied');
              return storage.get(k);
            },
            set: (k, v) => storage.set(k, v),
            remove: (k) => storage.remove(k),
            keys: () => [
              ...storage.keys(),
              `${STORE_KEY}#denied`,
              `${STORE_KEY}#gone`,
            ],
          },
        });
        client.start();
        await flush();
        expect(answers.length).toBe(1);
        expect(answers[0].req).toEqual(withdrawBody());
      });

      it('R3.4 "not saved yet" stays while another call’s entry is still failing; destroy() mid-request ends quietly', async () => {
        at(M1, withdrawBody(), T0 - 2000, 'a');
        at({ ...M1, meetingID: 'm3' }, withdrawBody(), T0 - 1000, 'b');
        client.destroy();
        const replies = new Map<
          string,
          ReturnType<typeof deferred<IMeetingConsentAnswerResponse>>[]
        >();
        client = keeping({
          pendingKey: M2,
          answerElsewhere: (where) => {
            const d = deferred<IMeetingConsentAnswerResponse>();
            const list = replies.get(where.meetingID) ?? [];
            list.push(d);
            replies.set(where.meetingID, list);
            return d.promise;
          },
        });
        client.start();
        await flush();
        replies.get('m1')?.[0].reject(new Error('offline'));
        replies.get('m3')?.[0].reject(new Error('offline'));
        await flush();
        expect(client.result()).toBe('elsewhere_not_saved');
        await vi.advanceTimersByTimeAsync(2000);
        replies.get('m1')?.[1].resolve({
          outcome: 'recorded',
          view: { ...view('fresh'), mine: 'withdrawn' },
        });
        await flush();
        // m3 is still not saved: the result stays.
        expect(client.result()).toBe('elsewhere_not_saved');
        expect(entries().map((e) => e.at.meetingID)).toEqual(['m3']);
        // Destroyed while m3's request is out: its late answer changes nothing.
        client.destroy();
        replies.get('m3')?.[1].resolve({
          outcome: 'recorded',
          view: { ...view('fresh'), mine: 'withdrawn' },
        });
        await flush();
        expect(entries().map((e) => e.at.meetingID)).toEqual(['m3']);
        // A late failure too.
        client = keeping({
          pendingKey: M2,
          answerElsewhere: () => {
            const d = deferred<IMeetingConsentAnswerResponse>();
            setTimeout(() => d.reject(err(400)), 10);
            return d.promise;
          },
        });
        client.start();
        client.destroy();
        await vi.advanceTimersByTimeAsync(20);
        expect(entries()[0].refused).toBeUndefined();
      });
    });
  });

  describe('the text digest', () => {
    const DIGEST = 'cd'.repeat(32);
    /** The open view as the server would send it with a text digest. */
    const withDigest = async (where: 'request' | 'view') => {
      const v = view('open');
      const d = v.request?.disclosure;
      if (!d || !v.request || !v.disclosure) throw new Error('no disclosure');
      const hash = await meetingConsentDisclosureHash(
        { ...d, textDigest: DIGEST },
        subtle,
      );
      return {
        ...v,
        disclosure: {
          ...v.disclosure,
          hash,
          ...(where === 'view' ? { textDigest: DIGEST } : {}),
        },
        request: {
          ...v.request,
          disclosure: {
            ...d,
            hash,
            ...(where === 'request' ? { textDigest: DIGEST } : {}),
          },
        },
      } as IMeetingConsentView;
    };

    it('uses the request disclosure’s textDigest (a pending server field)', async () => {
      await startWith(await withDigest('request'));
      expect(client.state()?.request?.unverified).toBeUndefined();
    });

    it('falls back to the view disclosure’s, then to the host’s hook', async () => {
      await startWith(await withDigest('view'));
      expect(client.state()?.request?.unverified).toBeUndefined();
      client.destroy();
      reads = [];
      client = make({ textDigest: () => DIGEST });
      const v = await withDigest('view');
      await startWith({
        ...v,
        disclosure: v.disclosure && { ...v.disclosure, textDigest: undefined },
      });
      expect(client.state()?.request?.unverified).toBeUndefined();
    });

    it('without any digest such a hash is not reproduced: unverified', async () => {
      const v = await withDigest('view');
      await startWith({
        ...v,
        disclosure: v.disclosure && { ...v.disclosure, textDigest: undefined },
      });
      expect(client.state()?.request?.unverified).toBe(true);
    });
  });

  // Review of #3569: the recording state fails closed, any withdrawal says
  // recording stops, a yes can always be taken back.
  describe('fails closed', () => {
    const yesRecording = (): IMeetingConsentView => ({
      ...view('open'),
      mine: 'yes_series',
      recording: 'recording',
      etag: 'r1',
    });

    it('M1: a recording value it does not know is "unknown", never "off"', async () => {
      await startWith({
        ...view('fresh'),
        recording: 'paused' as never,
      });
      expect(client.state()?.recording).toBe('unknown');
    });

    it('M1: a view without a recording value is "unknown"', async () => {
      const v = view('fresh') as Partial<IMeetingConsentView>;
      delete (v as { recording?: unknown }).recording;
      await startWith(v as IMeetingConsentView);
      expect(client.state()?.recording).toBe('unknown');
    });

    it('M1: consent_unavailable mid-call keeps the answer and the withdraw controls; recording is "unknown"', async () => {
      await startWith(yesRecording());
      expect(client.state()?.recording).toBe('recording');
      await vi.advanceTimersByTimeAsync(5000);
      reads[1].answer.resolve(V['consentUnavailable']);
      await flush();
      expect(client.error()).toEqual({ reason: 'consent_unavailable' });
      const s = client.state();
      expect(s?.recording).toBe('unknown');
      expect(s?.mine).toBe('series');
      expect(s?.request).toBeDefined();
      const r = s?.request;
      if (!s || !r) throw new Error('no request');
      const p = consentPrompt(
        s,
        true,
        MEETING_CONSENT_LABELS_EN,
        consentText(r, {}, MEETING_CONSENT_LABELS_EN),
      );
      expect(p?.choices.map((c) => c.id)).toContain('withdraw-series');
    });

    it('M1: failed reads turn the last state into "unknown" until a read succeeds again', async () => {
      // Reads left unanswered for a minute here are not timeouts.
      client.destroy();
      client = make({ requestTimeoutMs: 10 * 60_000 });
      await startWith({ ...view('open'), etag: 'w1' });
      expect(client.state()?.recording).toBe('waiting');
      await vi.advanceTimersByTimeAsync(5000);
      reads[1].answer.reject(new Error('offline'));
      await flush();
      // One failure can be a blip: the state stands.
      expect(client.state()?.recording).toBe('waiting');
      await vi.advanceTimersByTimeAsync(60_000);
      reads[2].answer.reject(new Error('offline'));
      await flush();
      expect(client.state()?.recording).toBe('unknown');
      expect(client.state()?.mine).toBe('needed');
      expect(client.state()?.request).toBeDefined();
      // The same view again (not modified): the real state is back.
      await vi.advanceTimersByTimeAsync(60_000);
      reads[3].answer.resolve(V['notModified']);
      await flush();
      expect(client.state()?.recording).toBe('waiting');
    });

    it('M2: a withdrawal that never reached the server says recording stops, even while "off"', async () => {
      await startWith({ ...view('fresh'), mine: 'yes_series' });
      expect(client.state()?.recording).toBe('off');
      void client.answer(press('withdraw-series'));
      answers[0].answer.reject(new Error('offline'));
      await flush();
      expect(client.notice()).toBe('retrying_withdrawal');
      expect(
        consentNoticeText(
          client.notice() ?? 'retrying',
          MEETING_CONSENT_LABELS_EN,
          client.state()?.recording,
        ),
      ).toBe(
        'Not saved yet — retrying. Recording stops as soon as this is saved.',
      );
    });

    it('M2: a "no" from someone with no yes still says recording stays off', async () => {
      await startWith(view('open'));
      void client.answer(press('no'));
      answers[0].answer.reject(new Error('offline'));
      await flush();
      expect(client.notice()).toBe('retrying');
    });

    it('M3: a yes in force with an open request that cannot be shown can still be taken back', async () => {
      await startWith({
        ...view('open'),
        mine: 'yes_series',
        reason: 'wording_unsupported',
        locales: ['fr'],
        request: { ...view('open').request, disclosure: null } as never,
      });
      const s = client.state();
      expect(s?.mine).toBe('series');
      expect(s?.request?.unverified).toBe(true);
      void client.answer(press('withdraw-series'));
      expect(answers[0].req.choice).toBe('withdraw_series');
    });

    it('m4: a refused ask that retrying cannot help names why', async () => {
      await startWith(view('fresh'));
      const done = client.ask('series');
      asks[0].answer.resolve({
        ...(clone(V['requestRefused']) as never as IMeetingConsentAskResponse),
        reason: 'not_allowed',
      });
      expect(await done).toBe('refused');
      expect(client.result()).toBe('ask_not_allowed');
    });

    it('m5: a stronger reduction replaces a "no" that is still retrying', async () => {
      await startWith(view('callRequest'));
      const first = client.answer(press('no'));
      expect(answers[0].req.choice).toBe('no_call');
      answers[0].answer.reject(new Error('offline'));
      await flush();
      expect(client.pending()).toBe(true);
      const r = client.state()?.request;
      if (!r) throw new Error('no request');
      const second = client.answer({
        scope: { kind: 'series' },
        disclosure: r.disclosure,
      } as IMeetingConsentWithdrawal);
      expect(await first).toBe('aborted');
      expect(answers[1].req.choice).toBe('withdraw_series');
      expect(client.pending()).toBe(true);
      answers[1].answer.resolve({
        outcome: 'recorded',
        view: { ...view('callRequest'), mine: 'withdrawn', etag: 'x' },
      });
      expect(await second).toBe('recorded');
      expect(client.pending()).toBe(false);
    });

    it('m5: the same or a weaker reduction while one retries is busy', async () => {
      await startWith(view('open'));
      void client.answer(press('no'));
      answers[0].answer.reject(new Error('offline'));
      await flush();
      expect(await client.answer(press('no'))).toBe('busy');
    });

    // Review of #3573 (round 4).
    it('B1: a yes refused with consent_unavailable while capture may be on: "unavailable", never "stays off"', async () => {
      await startWith(yesRecording());
      await vi.advanceTimersByTimeAsync(5000);
      reads[1].answer.resolve(V['consentUnavailable']);
      await flush();
      expect(client.state()?.recording).toBe('unknown');
      const done = client.answer(press('call'));
      answers[0].answer.resolve({
        outcome: 'refused',
        reason: 'consent_unavailable',
      } as IMeetingConsentAnswerResponse);
      expect(await done).toBe('refused');
      expect(client.result()).toBe('unavailable');
      const said = consentNoticeText(
        'unavailable',
        MEETING_CONSENT_LABELS_EN,
        client.state()?.recording,
      );
      expect(said).toBe(
        'Your answer was not saved: recording consent is not available right now.',
      );
      expect(said).not.toMatch(/stays off/);
    });

    it('B1: a withdrawal refused with consent_unavailable is kept and retried, never dropped', async () => {
      const pendingKey = { spaceID: 's', meetingID: 'm', userID: 'u' };
      const stored = new Map<string, string>();
      client.destroy();
      client = make({
        pendingKey,
        storage: {
          get: (k) => stored.get(k) ?? null,
          set: (k, v) => void stored.set(k, v),
          remove: (k) => void stored.delete(k),
          keys: () => [...stored.keys()],
        },
      });
      await startWith(yesRecording());
      const done = client.answer(press('withdraw-series'));
      const sent = answers[0].req;
      expect(sent.choice).toBe('withdraw_series');
      answers[0].answer.resolve({
        outcome: 'refused',
        reason: 'consent_unavailable',
      } as IMeetingConsentAnswerResponse);
      await flush();
      expect(client.notice()).toBe('retrying_withdrawal');
      expect(client.pending()).toBe(true);
      expect(stored.size).toBe(1);
      // Sent again, the same body, until it is stored.
      await vi.advanceTimersByTimeAsync(1000);
      expect(answers.length).toBe(2);
      expect(answers[1].req).toEqual(sent);
      answers[1].answer.resolve({
        outcome: 'recorded',
        view: { ...yesRecording(), mine: 'withdrawn', etag: 'w2' },
      });
      expect(await done).toBe('recorded');
      expect(client.notice()).toBeUndefined();
      expect(client.pending()).toBe(false);
      expect(stored.size).toBe(0);
    });

    it('B1: a "no" refused with consent_unavailable is retried too', async () => {
      await startWith(view('open'));
      void client.answer(press('no'));
      answers[0].answer.resolve({
        outcome: 'refused',
        reason: 'consent_unavailable',
      } as IMeetingConsentAnswerResponse);
      await flush();
      expect(client.notice()).toBe('retrying');
      expect(client.pending()).toBe(true);
      await vi.advanceTimersByTimeAsync(1000);
      expect(answers.length).toBe(2);
    });

    it('M1 (round 4): failed first reads, with nothing shown yet, show "unknown"', async () => {
      client.start();
      reads[0].answer.reject(new Error('offline'));
      await flush();
      expect(client.state()).toBeUndefined();
      await vi.advanceTimersByTimeAsync(60_000);
      reads[1].answer.reject(new Error('offline'));
      await flush();
      expect(client.state()).toEqual({
        recording: 'unknown',
        canControlRecording: false,
      });
      // A real view replaces it.
      await vi.advanceTimersByTimeAsync(60_000);
      reads[2].answer.resolve(view('fresh'));
      await flush();
      expect(client.state()?.recording).toBe('off');
    });

    it('M1 (round 4): a first read of consent_unavailable shows "unknown"; not_found still clears', async () => {
      await startWith(V['consentUnavailable']);
      expect(client.state()).toEqual({
        recording: 'unknown',
        canControlRecording: false,
      });
      await vi.advanceTimersByTimeAsync(15_000);
      reads[1].answer.resolve(V['notFound']);
      await flush();
      expect(client.state()).toBeUndefined();
    });
  });
});
