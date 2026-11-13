import {
  IMeetingConsentContext,
  IMeetingConsentLabels,
  IMeetingConsentRequest,
  IMeetingConsentState,
  MEETING_CONSENT_LABELS_DE,
  MEETING_CONSENT_LABELS_EN,
  MEETING_CONSENT_LABELS_RU,
  consentChoiceResult,
  consentControl,
  consentMineText,
  consentPrompt,
  consentStatusText,
  consentText,
  formatConsentCallTime,
  meetingConsentRecording,
} from './meeting-consent';

const L = MEETING_CONSENT_LABELS_EN;
const disclosure = { version: 3, hash: 'ab12cd34', kind: 'group' as const };
const seriesRequest: IMeetingConsentRequest = {
  requestId: 'ask-1',
  scope: 'series',
  askedBy: 'Maria',
  occurrenceId: 'sess-42',
  occurrenceStart: '2026-11-17T19:00:00Z',
  disclosure,
  missedMembersCanWatch: false,
  approver: 'creator',
};
const callRequest: IMeetingConsentRequest = { ...seriesRequest, scope: 'call' };
const ctx: IMeetingConsentContext = {
  groupName: 'Morning builders',
  moderators: 'CommittedMe moderators',
  operator: 'Petamatic Limited',
  privacyEmail: 'privacy@committedme.com',
};
const time = {
  timeZone: 'Europe/Dublin',
  locale: 'en-GB',
  hourCycle: 'h23' as const,
};
const t = (r: IMeetingConsentRequest) => consentText(r, ctx, time);
const state = (over: Partial<IMeetingConsentState>): IMeetingConsentState => ({
  request: seriesRequest,
  mine: 'needed',
  recording: 'waiting',
  ...over,
});

describe('consent labels', () => {
  it('every language set is complete', () => {
    const keys = Object.keys(L).sort();
    for (const set of [MEETING_CONSENT_LABELS_DE, MEETING_CONSENT_LABELS_RU]) {
      expect(Object.keys(set).sort()).toEqual(keys);
      for (const k of keys) {
        expect(set[k as keyof IMeetingConsentLabels]).toBeTruthy();
      }
    }
  });

  it('ships the English of draft v1, marked as a draft', () => {
    const x = t(seriesRequest);
    expect(L.draftNotice).toBe('Draft wording, not yet reviewed');
    expect(L.seriesTitle).toBe("Record this group's calls?");
    expect(L.seriesBody(x)).toBe(
      'Maria has asked to record the calls of Morning builders.',
    );
    expect(L.seriesPoints(x)).toEqual([
      'A call is recorded only if everyone in it has agreed. If anyone says no, that call is not recorded.',
      'Recordings include your video, your voice and anything shared on screen.',
      "Who can watch: the people who were in that call. A member who missed it can ask to watch; that needs the approval of everyone who was in the call, or of the group's creator. CommittedMe moderators can watch only when reviewing a report about that call.",
      'Each recording is deleted after 30 days.',
      'Everyone in the group can see that a recording exists.',
      "You can change your answer at any time in the group's settings. A change applies straight away: if you withdraw during a call, recording stops at once and you stay in the call. Anything recorded before you withdrew is kept until it is deleted after 30 days.",
    ]);
    expect(L.onlyThisCallNote(x)).toBe(
      'I agree to the recording of the call on Tue 17 Nov, 19:00. Ask me again for others.',
    );
    expect(L.seriesReassurance(x)).toBe(
      'Saying no does not affect your place in the group or what you pay. Recording is carried out by Petamatic Limited.',
    );
    expect(L.callBody(x)).toBe(
      'Maria has asked to record the call on Tue 17 Nov, 19:00.',
    );
  });

  it('tells members who missed it may watch only when the group allows it, and names the mentor', () => {
    const x = t({
      ...seriesRequest,
      missedMembersCanWatch: true,
      approver: 'mentor',
    });
    expect(L.seriesPoints(x)[2]).toContain(
      'the people who were in that call, and members of this group who missed it.',
    );
    expect(L.seriesPoints(x)[2]).toContain("or of the group's mentor.");
  });

  it('one-to-one: no sharing with missed members, no group routes', () => {
    const oneToOne = {
      ...callRequest,
      missedMembersCanWatch: true,
      disclosure: { ...disclosure, kind: 'one_to_one' as const },
    };
    const x = t(oneToOne);
    expect(x.missedMembersCanWatch).toBe(false);
    const points = L.callPoints(x).join(' ');
    expect(points).toContain('only the two people in this call');
    expect(points).not.toMatch(/missed|mentor|creator/);
    expect(L.callReassurance(x)).not.toContain('group');
  });

  it('leaves out "what you pay" for free sessions and the operator when unknown', () => {
    const x = consentText(seriesRequest, {
      moderators: 'Moderators',
      paid: false,
    });
    expect(L.seriesReassurance(x)).toBe(
      'Saying no does not affect your place in the group.',
    );
    expect(L.seriesBody(x)).toBe(
      'Maria has asked to record the calls of this group.',
    );
    expect(L.withdrawnNote(x)).not.toContain('email');
  });

  it('formats the call time in the viewer’s zone, and keeps a value it cannot read', () => {
    expect(formatConsentCallTime('2026-11-17T19:00:00Z', time)).toBe(
      'Tue 17 Nov, 19:00',
    );
    expect(formatConsentCallTime('soon', time)).toBe('soon');
  });
});

describe('consentPrompt', () => {
  it('asks a series request with exactly all calls / only this call / no', () => {
    const p = consentPrompt(state({}), false, L, t(seriesRequest))!;
    expect(p.mode).toBe('ask');
    expect(p.title).toBe("Record this group's calls?");
    expect(p.choices.map((c) => c.label)).toEqual([
      'Yes, record all calls',
      'Only this call',
      'No',
    ]);
    expect(p.keep).toBe(false);
  });

  it('asks a single-call request with exactly yes / no', () => {
    const p = consentPrompt(
      state({ request: callRequest }),
      false,
      L,
      t(callRequest),
    )!;
    expect(p.title).toBe('Record this call?');
    expect(p.choices.map((c) => c.label)).toEqual([
      'Yes, record this call',
      'No',
    ]);
  });

  it('is shown while the answer is needed, whatever else happens, and only then', () => {
    expect(
      consentPrompt(state({ mine: undefined }), false, L, t(seriesRequest)),
    ).toBeDefined();
    expect(
      consentPrompt(state({ mine: 'series' }), false, L, t(seriesRequest)),
    ).toBeUndefined();
    expect(
      consentPrompt(state({ request: undefined }), true, L, t(seriesRequest)),
    ).toBeUndefined();
  });

  it('offers withdrawals to someone who agreed, and keeps their answer by default', () => {
    const series = consentPrompt(
      state({ mine: 'series' }),
      true,
      L,
      t(seriesRequest),
    )!;
    expect(series).toMatchObject({
      mode: 'change',
      title: 'Change your answer?',
      keep: true,
    });
    expect(series.body).toBe('You agreed to the recording of all calls.');
    expect(series.choices.map((c) => c.id)).toEqual([
      'withdraw-call',
      'withdraw-series',
    ]);
    const call = consentPrompt(
      state({ mine: 'call' }),
      true,
      L,
      t(seriesRequest),
    )!;
    expect(call.choices.map((c) => c.label)).toEqual([
      'No, stop recording this call',
    ]);
  });

  it('offers the yes answers again to someone who said no', () => {
    const p = consentPrompt(state({ mine: 'no' }), true, L, t(seriesRequest))!;
    expect(p.body).toBe('You said no to recording.');
    expect(p.choices.map((c) => c.id)).toEqual(['series', 'call']);
    expect(p.keep).toBe(true);
  });
});

describe('consentChoiceResult', () => {
  it('sends the disclosure back exactly as it came, with the scope chosen', () => {
    const yesAll = consentChoiceResult(seriesRequest, 'series');
    expect(yesAll).toEqual({
      answered: {
        requestId: 'ask-1',
        answer: 'yes',
        scope: { kind: 'series' },
        occurrenceStart: '2026-11-17T19:00:00Z',
        disclosure,
      },
    });
    expect('answered' in yesAll && yesAll.answered.disclosure).toBe(disclosure);
    expect(consentChoiceResult(seriesRequest, 'call')).toMatchObject({
      answered: {
        answer: 'yes',
        scope: { kind: 'call', occurrenceId: 'sess-42' },
      },
    });
  });

  it('a "No" to a series is no for the series; to a call, no for that call', () => {
    expect(consentChoiceResult(seriesRequest, 'no')).toMatchObject({
      answered: { answer: 'no', scope: { kind: 'none' } },
    });
    expect(consentChoiceResult(callRequest, 'no')).toMatchObject({
      answered: {
        answer: 'no',
        scope: { kind: 'call', occurrenceId: 'sess-42' },
      },
    });
  });

  it('withdraws the series or the one call', () => {
    expect(consentChoiceResult(seriesRequest, 'withdraw-series')).toEqual({
      withdrawn: { requestId: 'ask-1', scope: { kind: 'series' }, disclosure },
    });
    expect(
      consentChoiceResult(
        { ...seriesRequest, requestId: undefined },
        'withdraw-call',
      ),
    ).toEqual({
      withdrawn: {
        scope: { kind: 'call', occurrenceId: 'sess-42' },
        disclosure,
      },
    });
  });
});

describe('consentStatusText', () => {
  it('words each state, with counts only', () => {
    const s = (
      recording: IMeetingConsentState['recording'],
      notAgreed?: number,
    ) => consentStatusText(state({ recording, notAgreed }), L);
    expect(s('waiting')).toBe('Waiting for everyone to agree');
    expect(s('waiting', 1)).toBe(
      'Waiting for everyone to agree · 1 has not agreed yet',
    );
    expect(s('waiting', 2)).toBe(
      'Waiting for everyone to agree · 2 have not agreed yet',
    );
    expect(s('not-recorded')).toBe('This call is not being recorded.');
    expect(s('recording')).toBe(
      'This call is being recorded. Everyone here agreed.',
    );
    expect(s('stopped-not-agreed')).toBe(
      'Recording stopped: not everyone in the call has agreed.',
    );
    expect(s('stopping')).toBe('Stopping…');
    expect(s('unknown')).toBe('Stopping…');
    expect(s('starting')).toBe('Recording is starting…');
    expect(s('off')).toBe('');
  });

  it('never carries a name (state has none to give)', () => {
    for (const set of [
      L,
      MEETING_CONSENT_LABELS_DE,
      MEETING_CONSENT_LABELS_RU,
    ]) {
      expect(set.waiting(2)).toMatch(/2/);
      expect(set.waiting(2)).not.toMatch(/Maria|Daniel/);
    }
  });
});

describe('consentMineText and consentControl', () => {
  it('says the viewer’s own answer', () => {
    expect(consentMineText(state({ mine: 'series' }), L)).toBe(
      'You agreed to the recording of all calls.',
    );
    expect(consentMineText(state({ mine: 'call' }), L)).toBe(
      'You agreed to the recording of this call.',
    );
    expect(consentMineText(state({ mine: 'withdrawn' }), L)).toBe(
      'You said no to recording.',
    );
    expect(consentMineText(state({ mine: 'needed' }), L)).toBe('');
    expect(
      consentMineText(state({ request: undefined, mine: 'series' }), L),
    ).toBe('');
  });

  it('offers start / stop only when the host says the viewer may', () => {
    const c = (recording: IMeetingConsentState['recording'], can = true) =>
      consentControl(state({ recording, canControlRecording: can }));
    expect(c('off', false)).toBeUndefined();
    expect(c('off')).toBe('start');
    expect(c('not-recorded')).toBe('start');
    expect(c('stopped-not-agreed')).toBe('start');
    expect(c('waiting')).toBeUndefined();
    expect(c('starting')).toBe('starting');
    expect(c('recording')).toBe('stop');
    expect(c('stopping')).toBe('stopping');
    expect(c('unknown')).toBe('stopping');
  });
});

describe('meetingConsentRecording (the room’s one source of truth)', () => {
  it('shows the pill only while capture is or may be on; an unknown stop is "stopping"', () => {
    const r = (recording: IMeetingConsentState['recording']) =>
      meetingConsentRecording(state({ recording, mine: 'series' }), L);
    expect(r('recording')).toEqual({
      state: 'recording',
      spoken: 'This call is being recorded. Everyone here agreed.',
    });
    expect(r('starting')?.state).toBe('starting');
    expect(r('stopping')).toEqual({ state: 'stopping', spoken: 'Stopping…' });
    expect(r('unknown')).toEqual({ state: 'stopping', spoken: 'Stopping…' });
    expect(r('waiting')).toEqual({
      state: 'off',
      spoken: 'Waiting for everyone to agree',
    });
    expect(r('not-recorded')?.state).toBe('off');
    expect(r('stopped-not-agreed')).toEqual({
      state: 'off',
      spoken: 'Recording stopped: not everyone in the call has agreed.',
    });
    expect(r('off')).toBeUndefined();
    expect(meetingConsentRecording(undefined, L)).toBeUndefined();
  });

  it('says the request when the viewer’s answer is needed', () => {
    expect(meetingConsentRecording(state({}), L)?.spoken).toBe(
      "Recording request: Record this group's calls?",
    );
    expect(
      meetingConsentRecording(
        state({ request: callRequest, recording: 'off' }),
        L,
      ),
    ).toEqual({ state: 'off', spoken: 'Recording request: Record this call?' });
  });
});
