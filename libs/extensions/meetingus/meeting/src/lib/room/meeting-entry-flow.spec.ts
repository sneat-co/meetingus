import { MeetingEntryError } from './meeting-media-adapter';
import {
  IMeetingRoomEnterResponse,
  MEETING_ENTRY_LABELS_DE,
  MEETING_ENTRY_LABELS_EN,
  MEETING_ENTRY_LABELS_RU,
  MeetingEntryFlow,
  MeetingEntryFlowState,
  entryFlow,
  entryRefusalText,
  entryWaitText,
  IMeetingEntryLabels,
} from './meeting-entry-flow';

const L = MEETING_ENTRY_LABELS_EN;
const requesting: MeetingEntryFlowState = {
  step: 'requesting',
  since: 0,
  tries: 1,
  fresh: true,
};
const respond = (
  state: MeetingEntryFlowState,
  response: Partial<IMeetingRoomEnterResponse>,
  at = 1000,
) =>
  entryFlow(state, {
    type: 'response',
    at,
    response: { outcome: 'refused', ...response },
  });

describe('entryFlow', () => {
  it('starts on press and is admitted on admitted', () => {
    const s = entryFlow({ step: 'idle' }, { type: 'press', at: 5 });
    expect(s).toEqual({ step: 'requesting', since: 5, tries: 1, fresh: true });
    expect(respond(s, { outcome: 'admitted' })).toEqual({ step: 'admitted' });
  });

  it('waits retryAfter for checking_devices and rate_limited (at least 1 s, default 2 s)', () => {
    expect(
      respond(requesting, {
        reason: 'checking_devices',
        class: 'retry',
        retryAfter: 4,
      }),
    ).toEqual({
      step: 'waiting',
      reason: 'checking_devices',
      retryAt: 5000,
      since: 0,
      tries: 1,
      checks: 1,
    });
    expect(
      respond(requesting, {
        reason: 'rate_limited',
        class: 'retry',
        retryAfter: 0.2,
      }),
    ).toMatchObject({ reason: 'rate_limited', retryAt: 2000 });
    expect(respond(requesting, { reason: 'checking_devices' })).toMatchObject({
      reason: 'checking_devices',
      retryAt: 3000,
    });
    // An unknown retry-class reason waits like checking devices.
    expect(
      respond(requesting, { reason: 'something_new', class: 'retry' }),
    ).toMatchObject({
      step: 'waiting',
      reason: 'checking_devices',
    });
  });

  it('asks again with a fresh request when the wait is over; in_progress polls the same one', () => {
    const w = respond(requesting, {
      reason: 'checking_devices',
      retryAfter: 1,
    });
    expect(entryFlow(w, { type: 'due', at: 2000 })).toEqual({
      step: 'requesting',
      since: 0,
      tries: 2,
      fresh: true,
      checks: 1,
    });
    const p = respond(requesting, { outcome: 'in_progress' });
    expect(p).toMatchObject({
      step: 'waiting',
      reason: 'in_progress',
      retryAt: 2000,
    });
    expect(entryFlow(p, { type: 'due', at: 2000 })).toMatchObject({
      fresh: false,
      tries: 2,
    });
    const issued = respond(requesting, { outcome: 'already_issued' });
    expect(issued).toMatchObject({
      step: 'waiting',
      reason: 'already_issued',
      retryAt: 2000,
    });
    expect(entryFlow(issued, { type: 'due', at: 2000 })).toMatchObject({
      fresh: true,
      tries: 2,
    });
    // in_progress honours the server's retryAfter too.
    expect(
      respond(requesting, { outcome: 'in_progress', retryAfter: 3 }),
    ).toMatchObject({ retryAt: 4000 });
  });

  it('bounds every retry: at least 1 s, ±20 % jitter, a most attempts and a longest wait', () => {
    const at = (random: number, retryAfter?: number) =>
      entryFlow(requesting, {
        type: 'response',
        at: 1000,
        random,
        response: {
          outcome: 'refused',
          reason: 'checking_devices',
          retryAfter,
        },
      });
    expect(at(0, 5)).toMatchObject({ retryAt: 1000 + 4000 });
    expect(at(1, 5)).toMatchObject({ retryAt: 1000 + 6000 });
    // Never sooner than a second, whatever the server or the jitter says.
    expect(at(0, 0)).toMatchObject({ retryAt: 1000 + 1600 });
    expect(
      entryFlow(requesting, {
        type: 'response',
        at: 1000,
        random: 0,
        response: { outcome: 'in_progress' },
      }),
    ).toMatchObject({ retryAt: 2000 });
    // already_issued over and over ends, calmly, after the most attempts.
    let s: MeetingEntryFlowState = requesting;
    let t = 0;
    let requests = 0;
    while (s.step === 'requesting' || s.step === 'waiting') {
      if (s.step === 'requesting') {
        requests++;
        s = entryFlow(
          s,
          { type: 'response', at: t, response: { outcome: 'already_issued' } },
          { maxAttempts: 5 },
        );
      } else {
        t = s.retryAt;
        s = entryFlow(s, { type: 'due', at: t });
      }
    }
    expect(requests).toBe(5);
    expect(s).toEqual({ step: 'refused', kind: 'service', reason: 'gave_up' });
  });

  it('asks again at most 3 times after checking_devices, then says it could not check', () => {
    const checking = {
      reason: 'checking_devices',
      class: 'retry',
      retryAfter: 45,
    } as const;
    let s: MeetingEntryFlowState = requesting;
    let t = 0;
    let requests = 0;
    while (s.step === 'requesting' || s.step === 'waiting') {
      if (s.step === 'requesting') {
        requests++;
        s = entryFlow(s, {
          type: 'response',
          at: t,
          response: { outcome: 'refused', ...checking },
        });
      } else {
        expect(s.reason).toBe('checking_devices');
        t = s.retryAt;
        s = entryFlow(s, { type: 'due', at: t });
        // Every try is a new request id.
        expect(s).toMatchObject({ step: 'requesting', fresh: true });
      }
    }
    expect(requests).toBe(4);
    expect(s).toEqual({ step: 'refused', kind: 'service', reason: 'gave_up' });
    // A host may allow more (or fewer).
    const once = entryFlow(
      requesting,
      {
        type: 'response',
        at: 0,
        response: { outcome: 'refused', ...checking },
      },
      { maxDeviceChecks: 0 },
    );
    expect(once).toMatchObject({ step: 'refused', reason: 'gave_up' });
  });

  it('counts only the device checks against their bound', () => {
    const waiting = respond(requesting, {
      reason: 'rate_limited',
      class: 'retry',
    });
    expect(waiting).not.toHaveProperty('checks');
    const s = entryFlow(waiting, { type: 'due', at: 5000 });
    expect(respond(s, { reason: 'checking_devices' }, 6000)).toMatchObject({
      step: 'waiting',
      checks: 1,
    });
  });

  it('room_busy waits and tries again (not a hard refusal)', () => {
    expect(
      respond(requesting, { reason: 'room_busy', class: 'service' }),
    ).toMatchObject({ step: 'waiting', reason: 'room_busy', retryAt: 6000 });
  });

  it('gives up after the longest wait, as a service refusal', () => {
    expect(
      entryFlow(requesting, {
        type: 'response',
        at: 179000,
        response: {
          outcome: 'refused',
          reason: 'checking_devices',
          retryAfter: 5,
        },
      }),
    ).toEqual({ step: 'refused', kind: 'service', reason: 'gave_up' });
    expect(
      entryFlow(
        requesting,
        {
          type: 'response',
          at: 9000,
          response: {
            outcome: 'refused',
            reason: 'checking_devices',
            retryAfter: 5,
          },
        },
        { maxWaitMs: 10000 },
      ),
    ).toMatchObject({ step: 'refused', reason: 'gave_up' });
  });

  it('classifies refusals', () => {
    expect(
      respond(requesting, {
        reason: 'opens_later',
        class: 'policy',
        opensAt: '2026-11-17T18:55:00Z',
      }),
    ).toEqual({
      step: 'opens-later',
      opensAt: '2026-11-17T18:55:00Z',
    });
    expect(
      respond(requesting, { reason: 'too_many_devices', class: 'policy' }),
    ).toEqual({
      step: 'refused',
      kind: 'too-many-devices',
      reason: 'too_many_devices',
    });
    expect(
      respond(requesting, {
        reason: 'too_many_devices',
        class: 'policy',
        maxDevices: 2,
      }),
    ).toMatchObject({ kind: 'too-many-devices', maxDevices: 2 });
    for (const reason of [
      'admission_expired',
      'decision_expired',
      'token_too_short',
    ]) {
      expect(respond(requesting, { reason, class: 'service' })).toMatchObject({
        kind: 'expired',
      });
    }
    expect(
      respond(requesting, { reason: 'presence_unavailable', class: 'service' }),
    ).toEqual({
      step: 'refused',
      kind: 'service',
      reason: 'presence_unavailable',
    });
    expect(
      respond(requesting, { reason: 'not_booked', class: 'policy' }),
    ).toEqual({
      step: 'refused',
      kind: 'policy',
      reason: 'not_booked',
    });
    expect(respond(requesting, {})).toEqual({
      step: 'refused',
      kind: 'service',
      reason: 'unknown',
    });
  });

  it('cancels only what is running; a failed call is a service refusal', () => {
    expect(entryFlow(requesting, { type: 'cancel' })).toEqual({
      step: 'cancelled',
    });
    const w = respond(requesting, { reason: 'rate_limited' });
    expect(entryFlow(w, { type: 'cancel' })).toEqual({ step: 'cancelled' });
    expect(entryFlow({ step: 'admitted' }, { type: 'cancel' })).toEqual({
      step: 'admitted',
    });
    expect(entryFlow(requesting, { type: 'failed', at: 1 })).toMatchObject({
      kind: 'service',
    });
    expect(entryFlow({ step: 'idle' }, { type: 'failed', at: 1 })).toEqual({
      step: 'idle',
    });
    expect(entryFlow({ step: 'idle' }, { type: 'due', at: 1 })).toEqual({
      step: 'idle',
    });
    // A response nobody waits for changes nothing.
    expect(respond({ step: 'cancelled' }, { outcome: 'admitted' })).toEqual({
      step: 'cancelled',
    });
  });
});

describe('entry labels', () => {
  it('every language set is complete', () => {
    const keys = Object.keys(L).sort();
    for (const set of [MEETING_ENTRY_LABELS_DE, MEETING_ENTRY_LABELS_RU]) {
      expect(Object.keys(set).sort()).toEqual(keys);
      for (const k of keys)
        expect(set[k as keyof IMeetingEntryLabels]).toBeTruthy();
    }
  });

  it('words each refusal; the host’s own words for its policy reasons', () => {
    const r = (
      kind: 'too-many-devices' | 'expired' | 'service' | 'policy',
      reason = '',
    ) => ({ step: 'refused', kind, reason }) as const;
    expect(entryRefusalText(r('too-many-devices'), L, { maxDevices: 2 })).toBe(
      "You're already in this call on 2 devices. Leave on one of them to join here.",
    );
    expect(entryRefusalText(r('too-many-devices'), L, { maxDevices: 1 })).toBe(
      "You're already in this call on another device. Leave it there to join here.",
    );
    // No count from the server or the host.
    expect(entryRefusalText(r('too-many-devices'), L)).toBe(
      "You're already in this call on your other devices. Leave on one of them to join here.",
    );
    // The server's count wins over the host's.
    expect(
      entryRefusalText(
        {
          step: 'refused',
          kind: 'too-many-devices',
          reason: '',
          maxDevices: 3,
        },
        L,
        { maxDevices: 2 },
      ),
    ).toContain('on 3 devices');
    expect(entryRefusalText(r('service'), L)).toBe(
      "We couldn't check your entry.",
    );
    expect(entryRefusalText(r('policy', 'ended'), L)).toBe(
      'This session has ended.',
    );
    expect(entryRefusalText(r('policy', 'moved'), L)).toBe(
      'This session has moved. Check its new time.',
    );
    expect(entryRefusalText(r('policy', 'cancelled'), L)).toBe(
      'This session was cancelled.',
    );
    expect(entryRefusalText(r('policy', 'role_refused'), L)).toBe(
      "You're not on the list for this session.",
    );
    // A policy reason the host has no words for still says something.
    expect(entryRefusalText(r('policy', 'not_booked'), L)).toBe(
      "You can't join this session. See its details.",
    );
    expect(entryRefusalText(r('policy', 'revoked_misconduct'), L)).toBe(
      "You can't join this session. See its details.",
    );
    expect(
      entryRefusalText(r('policy', 'not_booked'), L, {
        policyText: (x) =>
          x === 'not_booked' ? 'Book a seat to join.' : undefined,
      }),
    ).toBe('Book a seat to join.');
    expect(MEETING_ENTRY_LABELS_DE.tooManyDevices(2)).toContain('2 Geräten');
    expect(MEETING_ENTRY_LABELS_DE.tooManyDevices()).toContain(
      'deinen anderen Geräten',
    );
    expect(MEETING_ENTRY_LABELS_RU.tooManyDevices(2)).toContain(
      '2 устройствах',
    );
    expect(MEETING_ENTRY_LABELS_RU.tooManyDevices()).toContain(
      'других своих устройствах',
    );
  });

  it('shows the wait with a countdown, and nothing for a short poll', () => {
    const w: MeetingEntryFlowState = {
      step: 'waiting',
      reason: 'checking_devices',
      retryAt: 5000,
      since: 0,
      tries: 1,
    };
    expect(entryWaitText(w, 1000, L)).toEqual({
      reason: 'Checking your other devices…',
      countdown: 'retrying in 4 s',
    });
    expect(entryWaitText(w, 4999, L).countdown).toBe('retrying in 1 s');
    expect(entryWaitText(w, 9999, L).countdown).toBe('retrying in 1 s');
    expect(
      entryWaitText({ ...w, reason: 'rate_limited' }, 1000, L).reason,
    ).toBe('Lots of people are joining…');
    expect(entryWaitText({ ...w, reason: 'in_progress' }, 1000, L).reason).toBe(
      '',
    );
    expect(entryWaitText({ ...w, reason: 'room_busy' }, 1000, L)).toEqual({
      reason: 'The room is busy right now. Trying again…',
      countdown: '',
    });
    expect(entryWaitText(requesting, 1000, L).reason).toBe('');
  });
});

describe('MeetingEntryFlow', () => {
  afterEach(() => vi.useRealTimers());
  let ids = 0;
  const make = (
    responses: Array<Partial<IMeetingRoomEnterResponse> | Error>,
    extra = {},
  ) => {
    const sent: string[] = [];
    let i = 0;
    const flow = new MeetingEntryFlow({
      labels: L,
      maxDevices: 2,
      newRequestId: () => `request-${++ids}`.padEnd(16, 'x'),
      random: () => 0.5,
      send: async (body) => {
        sent.push(body.requestID);
        const r = responses[Math.min(i++, responses.length - 1)];
        if (r instanceof Error) throw r;
        return { outcome: 'refused', ...r } as IMeetingRoomEnterResponse;
      },
      ...extra,
    });
    return { flow, sent };
  };

  it('retries checking_devices by itself with a new request, then hands over the credential (never kept in state)', async () => {
    vi.useFakeTimers();
    const { flow, sent } = make([
      { reason: 'checking_devices', class: 'retry', retryAfter: 3 },
      { outcome: 'admitted', token: 'TOKEN-XYZ', roomURL: 'https://r/1' },
    ]);
    const states: string[] = [];
    const ac = new AbortController();
    const p = flow.request(ac.signal);
    await vi.advanceTimersByTimeAsync(0);
    states.push(JSON.stringify(flow.state()));
    expect(flow.state()).toMatchObject({
      step: 'waiting',
      reason: 'checking_devices',
    });
    await vi.advanceTimersByTimeAsync(3000);
    await expect(p).resolves.toEqual({
      credential: 'TOKEN-XYZ',
      roomUrl: 'https://r/1',
    });
    states.push(JSON.stringify(flow.state()));
    expect(flow.state()).toEqual({ step: 'admitted' });
    expect(sent).toHaveLength(2);
    expect(sent[0]).not.toBe(sent[1]);
    expect(states.join()).not.toContain('TOKEN');
    expect(flow.entryTimeoutMs).toBe(210000);
  });

  it('polls in_progress with the same request, and starts a new one after already_issued', async () => {
    vi.useFakeTimers();
    const { flow, sent } = make([
      { outcome: 'in_progress' },
      { outcome: 'already_issued' },
      { outcome: 'admitted', token: 'T' },
    ]);
    const p = flow.request(new AbortController().signal);
    await vi.advanceTimersByTimeAsync(2000);
    await expect(p).resolves.toMatchObject({ credential: 'T' });
    expect(sent[0]).toBe(sent[1]);
    expect(sent[2]).not.toBe(sent[1]);
  });

  it('checking_devices: asks again after retryAfter with a new request id each time, and after 3 tries says it could not check', async () => {
    vi.useFakeTimers();
    const { flow, sent } = make([
      { reason: 'checking_devices', class: 'retry', retryAfter: 45 },
    ]);
    const done = flow.request(new AbortController().signal).catch((e) => e);
    await vi.advanceTimersByTimeAsync(0);
    expect(flow.state()).toMatchObject({ step: 'waiting', checks: 1 });
    expect(sent).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(44000);
    expect(sent).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(sent).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(90000);
    expect(await done).toMatchObject({
      reason: 'authority-unavailable',
      message: "We couldn't check your entry.",
      retryable: true,
    });
    expect(sent).toHaveLength(4);
    expect(new Set(sent).size).toBe(4);
  });

  it('stops waiting on Cancel', async () => {
    vi.useFakeTimers();
    const { flow, sent } = make([
      { reason: 'rate_limited', class: 'retry', retryAfter: 10 },
    ]);
    const ac = new AbortController();
    const p = flow.request(ac.signal);
    const done = p.catch((e) => e);
    await vi.advanceTimersByTimeAsync(10);
    ac.abort();
    await vi.advanceTimersByTimeAsync(20000);
    expect(await done).toBeInstanceOf(Error);
    expect(flow.state()).toEqual({ step: 'cancelled' });
    expect(sent).toHaveLength(1);
  });

  it('rejects with the room’s typed refusals', async () => {
    const reject = async (
      r: Partial<IMeetingRoomEnterResponse>,
      extra = {},
    ) => {
      const { flow } = make([r], extra);
      return flow
        .request(new AbortController().signal)
        .catch((e) => e as MeetingEntryError);
    };
    expect(
      await reject({ reason: 'too_many_devices', class: 'policy' }),
    ).toMatchObject({
      reason: 'entry-refused',
      message:
        "You're already in this call on 2 devices. Leave on one of them to join here.",
      // Nothing to retry here: the room offers Back to session only.
      retryable: false,
    });
    expect(
      await reject({ reason: 'presence_unavailable', class: 'service' }),
    ).toMatchObject({
      reason: 'authority-unavailable',
      message: "We couldn't check your entry.",
      retryable: true,
    });
    expect(
      await reject({ reason: 'token_too_short', class: 'service' }),
    ).toMatchObject({
      reason: 'entry-expired',
    });
    expect(
      await reject(
        { reason: 'not_booked', class: 'policy' },
        { policyText: () => 'Book a seat to join this session.' },
      ),
    ).toMatchObject({
      reason: 'entry-refused',
      message: 'Book a seat to join this session.',
      retryable: false,
    });
    expect(await reject({ outcome: 'admitted' })).toMatchObject({
      reason: 'authority-unavailable',
    });
  });

  it('opens later: sets opensAt for the room and explains', async () => {
    const { flow } = make(
      [
        {
          reason: 'opens_later',
          class: 'policy',
          opensAt: '2026-11-17T18:55:00Z',
        },
      ],
      {
        time: { timeZone: 'UTC', locale: 'en-GB', hourCycle: 'h23' },
      },
    );
    const e = await flow.request(new AbortController().signal).catch((x) => x);
    expect(e).toMatchObject({
      reason: 'other',
      message: 'This session opens at 18:55.',
    });
    expect(flow.opensAt()).toBe('2026-11-17T18:55:00Z');
  });

  it('passes a failed call on (the room reads it as a network problem)', async () => {
    const boom = new Error('fetch failed');
    const { flow } = make([boom]);
    await expect(flow.request(new AbortController().signal)).rejects.toBe(boom);
    expect(flow.state()).toMatchObject({ step: 'refused', kind: 'service' });
  });

  it('makes its own request ids', async () => {
    const sent: string[] = [];
    const flow = new MeetingEntryFlow({
      labels: L,
      send: async (b) => {
        sent.push(b.requestID);
        return { outcome: 'admitted', token: 'x' };
      },
    });
    await flow.request(new AbortController().signal);
    expect(sent[0]).toMatch(/^[0-9a-f]{36}$/);
  });
});
