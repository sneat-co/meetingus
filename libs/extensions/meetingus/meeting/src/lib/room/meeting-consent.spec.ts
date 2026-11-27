import {
  CONSENT_FACTS,
  consentDisclosure,
  consentRequest,
  consentState,
} from '@sneat/extension-meetingus-ui/testing';
import {
  IMeetingConsentLabels,
  IMeetingConsentRequest,
  IMeetingConsentState,
  MEETING_CONSENT_LABELS_DE,
  MEETING_CONSENT_LABELS_EN,
  MEETING_CONSENT_LABELS_RU,
  MeetingConsentMine,
  MeetingConsentRecordingState,
  consentChoiceResult,
  consentControl,
  consentDecideLaterNote,
  consentFactsProblem,
  consentLabelsFor,
  consentMineText,
  consentNoticeText,
  consentProblem,
  consentProblemText,
  consentPrompt,
  consentSaidNo,
  consentStatusText,
  consentText,
  consentWordingMatches,
  formatConsentCallTime,
  meetingConsentRecording,
} from './meeting-consent';

const L = MEETING_CONSENT_LABELS_EN;
const SETS: [string, Required<IMeetingConsentLabels>][] = [
  ['en', MEETING_CONSENT_LABELS_EN],
  ['de', MEETING_CONSENT_LABELS_DE],
  ['ru', MEETING_CONSENT_LABELS_RU],
];
const time = {
  timeZone: 'Europe/Dublin',
  locale: 'en-GB',
  hourCycle: 'h23' as const,
};
const series = consentRequest('series');
const call = consentRequest('call');
const oneToOne = (scope: 'series' | 'call', locale = 'en') =>
  consentRequest(
    scope,
    consentDisclosure(locale, { facts: { oneToOne: true } }),
  );
const t = (r: IMeetingConsentRequest) => consentText(r, time);
const state = consentState;

/** Every sentence a prompt shows, as one text. */
function promptText(p: ReturnType<typeof consentPrompt>): string {
  if (!p) return '';
  return [
    p.title,
    p.body,
    ...p.points,
    p.reassurance,
    ...p.choices.flatMap((c) => [c.label, c.note ?? '']),
  ].join('\n');
}

describe('consent labels', () => {
  it('every language set is complete and names its wording and locale', () => {
    const keys = Object.keys(L).sort();
    for (const [locale, set] of SETS) {
      expect(Object.keys(set).sort()).toEqual(keys);
      for (const k of keys) {
        expect(set[k as keyof IMeetingConsentLabels]).toBeTruthy();
      }
      expect(set.wordingId).toBe('cm-recording-consent-v1-draft');
      expect(set.locale).toBe(locale);
    }
  });

  it('ships the English of draft v1, marked as a draft', () => {
    expect(L.draftNotice).toBe('Draft wording, not yet reviewed');
    expect(L.seriesTitle(t(series))).toBe("Record this group's calls?");
    expect(L.seriesBody(t(series))).toBe(
      'Maria has asked to record the calls of Morning builders.',
    );
    expect(L.seriesPoints(t(series))).toEqual([
      'A call is recorded only if everyone in it has agreed. If anyone says no, that call is not recorded.',
      'Recordings include your video, your voice and anything shared on screen.',
      'Who can watch: the people who were in that call. CommittedMe moderators can watch only when reviewing a report about that call.',
      'Each recording is deleted after 30 days.',
      'Everyone in the group can see that a recording exists.',
      "You can change your answer at any time in the group's settings. A change applies straight away: if you withdraw during a call, recording stops at once and you stay in the call. Anything recorded before you withdrew is kept until it is deleted after 30 days.",
    ]);
    expect(L.seriesReassurance(t(series))).toBe(
      'Saying no does not affect your place in the group or what you pay. Recording is carried out by Petamatic Limited.',
    );
  });

  it('pins the single-call points, reassurance and the withdrawal note', () => {
    expect(L.callTitle).toBe('Record this call?');
    expect(L.callBody(t(call))).toBe(
      'Maria has asked to record the call on Tue 17 Nov, 19:00.',
    );
    expect(L.callPoints(t(call))).toEqual([
      'It is recorded only if everyone in it agrees.',
      'The recording includes your video, your voice and anything shared on screen.',
      'Who can watch: the people who were in this call. CommittedMe moderators can watch only when reviewing a report about this call.',
      'It is deleted after 30 days.',
    ]);
    expect(L.callReassurance(t(call))).toBe(
      'Saying no does not affect your place in the group or what you pay.',
    );
    expect(L.withdrawnNote(t(series))).toBe(
      'Calls you join will not be recorded from now on. Recordings already made are deleted 30 days after the call. To ask for one to be deleted sooner, email privacy@committedme.com.',
    );
  });

  it('tells members who missed it may watch only when the group allows it, and names the mentor', () => {
    const r = consentRequest(
      'series',
      consentDisclosure('en', {
        facts: { missedMembersCanWatch: true, approver: 'mentor' },
      }),
    );
    const point = L.seriesPoints(t(r))[2];
    expect(point).toContain(', and members of this group who missed it');
    expect(point).toContain("the group's mentor");
  });

  it('says nothing of members who missed it while the group does not let them watch (m20)', () => {
    const missed: Record<string, RegExp> = {
      en: /missed it/,
      de: /verpasst/,
      ru: /пропуст/i,
    };
    for (const [locale, set] of SETS) {
      for (const on of [false, true]) {
        const r = consentRequest(
          'series',
          consentDisclosure(locale, { facts: { missedMembersCanWatch: on } }),
        );
        const c = consentRequest(
          'call',
          consentDisclosure(locale, { facts: { missedMembersCanWatch: on } }),
        );
        for (const text of [
          set.seriesPoints(t(r)).join(' '),
          set.callPoints(t(c)).join(' '),
        ]) {
          if (on) expect(text, `${locale} on`).toMatch(missed[locale]);
          else expect(text, `${locale} off`).not.toMatch(missed[locale]);
          expect(text).not.toMatch(/ {2}|\. \./);
        }
      }
    }
  });

  it('one-to-one, series AND single call: no group or sharing sentence in any language', () => {
    const groupWords: Record<string, RegExp> = {
      en: /group|member|missed|everyone/i,
      de: /Gruppe|Mitglied|verpasst|alle Anwesenden/i,
      ru: /групп|пропуст|все в /i,
    };
    for (const [locale, set] of SETS) {
      for (const scope of ['series', 'call'] as const) {
        const r = oneToOne(scope, locale);
        const p = consentPrompt(
          state({ request: r }),
          false,
          set,
          consentText(r, time),
        );
        const text = promptText(p);
        expect(text, `${locale} ${scope}`).not.toMatch(groupWords[locale]);
        expect(text).not.toContain('Morning builders');
        expect(text).toContain('CommittedMe moderators');
      }
    }
    expect(L.seriesTitle(t(oneToOne('series')))).toBe(
      'Record your calls together?',
    );
    expect(L.seriesPoints(t(oneToOne('series')))[2]).toBe(
      'Who can watch: only the two of you. CommittedMe moderators can watch only when reviewing a report about that call.',
    );
    expect(L.seriesReassurance(t(oneToOne('series')))).toBe(
      'Saying no does not affect your sessions or what you pay. Recording is carried out by Petamatic Limited.',
    );
  });

  it('Russian: the moderators sentence never starts lowercase; neutral words', () => {
    const point = MEETING_CONSENT_LABELS_RU.seriesPoints(
      t(
        consentRequest(
          'series',
          consentDisclosure('ru', { facts: { missedMembersCanWatch: true } }),
        ),
      ),
    )[2];
    expect(point).toContain(
      'Смотреть запись могут также CommittedMe moderators, но только при проверке жалобы',
    );
    expect(point).not.toMatch(/\. [a-zа-я]/);
    expect(MEETING_CONSENT_LABELS_RU.onlyThisCallNote(t(series))).toContain(
      'О других встречах спросите отдельно.',
    );
  });

  it('German: no orders to the reader; the sharing sentence names who was there', () => {
    expect(MEETING_CONSENT_LABELS_DE.waiting).toBe(
      'Keine Aufnahme. Wir warten, bis alle zustimmen.',
    );
    const missedOn = consentRequest(
      'series',
      consentDisclosure('de', { facts: { missedMembersCanWatch: true } }),
    );
    expect(MEETING_CONSENT_LABELS_DE.seriesPoints(t(missedOn))[2]).toContain(
      'dafür braucht es die Zustimmung aller, die dabei waren, oder der Person, die die Gruppe gegründet hat',
    );
  });

  it('formats the call time in the viewer zone and hour cycle', () => {
    expect(formatConsentCallTime('2026-11-17T19:00:00Z', time)).toBe(
      'Tue 17 Nov, 19:00',
    );
    expect(
      formatConsentCallTime('2026-11-17T19:00:00Z', {
        timeZone: 'America/New_York',
        locale: 'en-US',
        hourCycle: 'h12',
      }),
    ).toBe('Tue, Nov 17, 2:00 PM');
  });

  it("reads the day and the clock the locale's own way, in one format (N4)", () => {
    const at = (locale: string) =>
      formatConsentCallTime('2026-11-17T19:00:00Z', {
        timeZone: 'Europe/Dublin',
        locale,
      });
    expect(at('en-US')).toBe('Tue, Nov 17, 7:00 PM');
    expect(at('en-GB')).toBe('Tue 17 Nov, 19:00');
    expect(at('de')).toBe('Di., 17. Nov., 19:00');
    expect(at('ru')).toBe('вт, 17 нояб., 19:00');
  });
});

describe('the wording shown is the wording consented to', () => {
  it('a set renders only the wording and locale the disclosure names', () => {
    expect(consentWordingMatches(consentDisclosure('en'), L)).toBe(true);
    expect(consentWordingMatches(consentDisclosure('EN'), L)).toBe(true);
    expect(consentWordingMatches(consentDisclosure('de'), L)).toBe(false);
    expect(
      consentWordingMatches(
        consentDisclosure('en', { wordingId: 'cm-recording-consent-v2' }),
        L,
      ),
    ).toBe(false);
    expect(consentLabelsFor(consentDisclosure('de'))).toBe(
      MEETING_CONSENT_LABELS_DE,
    );
    expect(consentLabelsFor(consentDisclosure('fr'))).toBeUndefined();
  });

  it('every fact is required, with no default', () => {
    expect(consentFactsProblem(consentDisclosure())).toBeUndefined();
    for (const k of [
      'company',
      'moderators',
      'privacyEmail',
      'groupName',
    ] as const) {
      expect(
        consentFactsProblem(consentDisclosure('en', { facts: { [k]: '' } })),
      ).toBe(k);
    }
    const d = consentDisclosure();
    const without = (key: keyof typeof d.facts) =>
      Object.fromEntries(
        Object.entries(d.facts).filter(([k]) => k !== key),
      ) as unknown as typeof d.facts;
    const noApprover = without('approver');
    expect(consentFactsProblem({ ...d, facts: noApprover })).toBe('approver');
    const noMissed = without('missedMembersCanWatch');
    expect(consentFactsProblem({ ...d, facts: noMissed })).toBe(
      'missedMembersCanWatch',
    );
    // A one-to-one flag that contradicts the kind is wrong, not defaulted.
    expect(consentFactsProblem({ ...d, kind: 'one_to_one' })).toBe('oneToOne');
    expect(consentFactsProblem({ ...d, facts: undefined as never })).toBe(
      'facts',
    );
  });

  it('consentProblem: facts first, then the wording', () => {
    expect(consentProblem(series, L)).toBeUndefined();
    expect(
      consentProblem(consentRequest('series', consentDisclosure('de')), L),
    ).toBe('wording');
    expect(
      consentProblem(
        consentRequest(
          'series',
          consentDisclosure('de', { facts: { company: '' } }),
        ),
        L,
      ),
    ).toBe('facts');
  });

  it('the answer echoes wordingId, locale, version, hash and kind, never the facts', () => {
    const r = consentChoiceResult(series, 'series');
    expect(r).toEqual({
      answered: {
        requestId: 'ask-1',
        answer: 'yes',
        scope: { kind: 'series' },
        occurrenceStart: '2026-11-17T19:00:00Z',
        disclosure: {
          wordingId: 'cm-recording-consent-v1-draft',
          locale: 'en',
          version: 3,
          hash: 'sha256:ab12cd34',
          kind: 'group',
        },
      },
    });
    expect(consentChoiceResult(series, 'no')).toMatchObject({
      answered: { answer: 'no', scope: { kind: 'none' } },
    });
    expect(consentChoiceResult(call, 'no')).toMatchObject({
      answered: {
        answer: 'no',
        scope: { kind: 'call', occurrenceId: 'sess-42' },
      },
    });
    expect(consentChoiceResult(series, 'withdraw-call')).toMatchObject({
      withdrawn: { scope: { kind: 'call', occurrenceId: 'sess-42' } },
    });
  });
});

describe('consentPrompt', () => {
  const ids = (p: ReturnType<typeof consentPrompt>) =>
    p?.choices.map((c) => c.id);

  it('asks a series request with all calls / only this call / no, and "Decide later"', () => {
    const p = consentPrompt(state(), false, L, t(series));
    expect(p?.mode).toBe('ask');
    expect(ids(p)).toEqual(['series', 'call', 'no']);
    expect(p?.keep).toBe(true);
    expect(p?.points).toHaveLength(6);
  });

  it('asks a single call yes / no', () => {
    const p = consentPrompt(state({ request: call }), false, L, t(call));
    expect(ids(p)).toEqual(['call', 'no']);
    expect(p?.title).toBe('Record this call?');
  });

  it('shows nothing once answered, until the person asks to change', () => {
    expect(
      consentPrompt(state({ mine: 'series' }), false, L, t(series)),
    ).toBeUndefined();
  });

  it('a series yes: "Not this call" and full withdrawal are distinct choices', () => {
    const p = consentPrompt(
      state({ mine: 'series' }),
      true,
      L,
      t(series),
      true,
    );
    expect(p?.body).toBe('You agreed to the recording of all calls.');
    expect(p?.choices).toEqual([
      {
        id: 'withdraw-call',
        label: 'Not this call',
        note: 'Recording of this call stops at once. Other calls stay as they are.',
      },
      {
        id: 'withdraw-series',
        label: 'No, stop recording my calls',
        note: 'Recording stops at once. You stay in the call.',
      },
    ]);
  });

  it('before joining a change never says "you stay in the call"', () => {
    const p = consentPrompt(
      state({ mine: 'series' }),
      true,
      L,
      t(series),
      false,
    );
    expect(promptText(p)).not.toContain('You stay in the call');
    expect(promptText(p)).not.toContain('stops at once');
  });

  it('series except this call: never claims more than was chosen, and can take this call back in', () => {
    const p = consentPrompt(
      state({ mine: 'series-except-call' }),
      true,
      L,
      t(series),
      true,
    );
    expect(p?.body).toBe('You agreed to all calls except this one.');
    expect(ids(p)).toEqual(['call', 'withdraw-series']);
    expect(p?.choices[0].label).toBe('Yes, record this call too');
  });

  it('a yes for this call: only that call can be taken back', () => {
    const p = consentPrompt(
      state({ request: call, mine: 'call' }),
      true,
      L,
      t(call),
    );
    expect(ids(p)).toEqual(['withdraw-call']);
  });

  it('offers the yes answers again, with the full text, to someone who said no', () => {
    const p = consentPrompt(state({ mine: 'no' }), true, L, t(series));
    expect(p?.body).toBe("You said no to recording this group's calls.");
    expect(ids(p)).toEqual(['series', 'call']);
    expect(p?.points).toHaveLength(6);
  });
});

describe('what each answer and state says', () => {
  it('says the viewer’s own answer, distinctly for each', () => {
    const said = (mine: MeetingConsentMine, request = series) =>
      consentMineText(state({ mine, request }), L);
    expect(said('series')).toBe('You agreed to the recording of all calls.');
    expect(said('call', call)).toBe(
      'You agreed to the recording of this call.',
    );
    expect(said('series-except-call')).toBe(
      'You agreed to all calls except this one.',
    );
    expect(said('no')).toBe("You said no to recording this group's calls.");
    expect(said('no', call)).toBe('You said no to recording this call.');
    expect(said('withdrawn')).toBe(
      'You took back your agreement to recording.',
    );
    expect(said('needed')).toBe('');
    // A wording this app cannot show: a yes in force still reads (it can be
    // taken back); a no says nothing.
    const de = consentRequest('series', consentDisclosure('de'));
    expect(consentMineText(state({ mine: 'series', request: de }), L)).toBe(
      'You agreed to the recording of all calls.',
    );
    expect(consentMineText(state({ mine: 'no', request: de }), L)).toBe('');
  });

  it('refused and unanswered are one neutral state, with no count or name, in every language', () => {
    for (const [, set] of SETS) {
      const all: MeetingConsentRecordingState[] = [
        'off',
        'waiting',
        'starting',
        'recording',
        'stopping',
        'unknown',
        'failed',
      ];
      for (const recording of all) {
        const text = consentStatusText(state({ recording }), set);
        expect(text).not.toMatch(/\d/);
        expect(text).not.toContain('Maria');
      }
    }
    expect(consentStatusText(state({ recording: 'waiting' }), L)).toBe(
      'Not recording. Waiting for everyone to agree.',
    );
    expect(consentStatusText(state({ recording: 'failed' }), L)).toBe(
      'Recording could not start. Nothing is being recorded.',
    );
  });

  it('offers start and stop only to who may; a failed start can be tried again', () => {
    const c = (recording: MeetingConsentRecordingState, may = true) =>
      consentControl(state({ recording, canControlRecording: may }));
    expect(c('recording', false)).toBeUndefined();
    expect(c('recording')).toBe('stop');
    expect(c('off')).toBe('start');
    expect(c('failed')).toBe('start');
    expect(c('waiting')).toBeUndefined();
    // Not known: assume it records. Stop (harmless if it does not), never Start.
    expect(c('unknown')).toBe('stop');
    expect(c('unknown', false)).toBeUndefined();
  });
});

describe('meetingConsentRecording (the room’s one source of truth)', () => {
  it('shows the pill only while capture is or may be on; unknown is its own state, never "stopping"', () => {
    const r = (recording: MeetingConsentRecordingState) =>
      meetingConsentRecording(state({ recording, mine: 'series' }), L)?.state;
    expect(r('recording')).toBe('recording');
    expect(r('starting')).toBe('starting');
    expect(r('stopping')).toBe('stopping');
    expect(r('unknown')).toBe('unknown');
    expect(r('waiting')).toBe('off');
    expect(r('failed')).toBe('off');
    expect(
      meetingConsentRecording(
        state({ recording: 'off', mine: 'series', request: undefined }),
        L,
      ),
    ).toBeUndefined();
  });

  it('says the request when the viewer’s answer is needed; a request that cannot be shown is left to its own status line', () => {
    expect(meetingConsentRecording(state(), L)?.spoken).toBe(
      "Recording request: Record this group's calls?",
    );
    const other: IMeetingConsentState = state({
      request: consentRequest('series', consentDisclosure('de')),
    });
    expect(meetingConsentRecording(other, L)).toEqual({
      state: 'off',
      spoken: '',
    });
  });

  it('uses the facts only from the disclosure', () => {
    expect(t(series)).toMatchObject({ ...CONSENT_FACTS, askedBy: 'Maria' });
  });
});

describe('what the server says that the view model mirrors', () => {
  it('a no keeps its own scope, whatever is asked now', () => {
    expect(
      consentMineText(state({ mine: 'no-series', request: call }), L),
    ).toBe("You said no to recording this group's calls.");
    expect(
      consentMineText(state({ mine: 'no-call', request: series }), L),
    ).toBe('You said no to recording this call.');
    for (const mine of ['no-series', 'no-call'] as const) {
      const p = consentPrompt(state({ mine }), true, L, t(series));
      expect(p?.mode).toBe('change');
      expect(p?.choices.map((c) => c.id)).toEqual(['series', 'call']);
      expect(p?.points.length).toBeGreaterThan(0);
    }
  });

  it('withdrawOnly: only taking a yes back, never a yes', () => {
    const r = { ...series, withdrawOnly: true };
    const ids = (mine: MeetingConsentMine) =>
      consentPrompt(state({ mine, request: r }), true, L, t(r))?.choices.map(
        (c) => c.id,
      );
    expect(ids('series')).toEqual(['withdraw-call', 'withdraw-series']);
    expect(ids('series-except-call')).toEqual(['withdraw-series']);
    expect(ids('call')).toEqual(['withdraw-call']);
    expect(ids('no-series')).toBeUndefined();
    expect(ids('withdrawn')).toBeUndefined();
  });

  it('unverified comes first: the request is not shown, in every language', () => {
    for (const [, set] of SETS) {
      const r = {
        ...consentRequest('series', consentDisclosure(set.locale)),
        unverified: true,
      };
      expect(consentProblem(r, set)).toBe('unverified');
      expect(meetingConsentRecording(state({ request: r }), set)?.spoken).toBe(
        '',
      );
      expect(consentMineText(state({ request: r, mine: 'no' }), set)).toBe('');
      expect(consentMineText(state({ request: r, mine: 'series' }), set)).toBe(
        set.yourAnswerSeries,
      );
    }
  });

  it('an unknown asker reads neutrally in every language, never as an id', () => {
    const r = { ...series, askedBy: '' };
    expect(SETS.map(([, set]) => consentText(r, time, set).askedBy)).toEqual([
      'Someone in this group',
      'Jemand aus dieser Gruppe',
      'Один из участников группы',
    ]);
    const o = { ...oneToOne('series'), askedBy: '  ' };
    expect(SETS.map(([, set]) => consentText(o, time, set).askedBy)).toEqual([
      'The other person',
      'Die andere Person',
      'Ваш собеседник',
    ]);
    // A known name is kept.
    expect(consentText(series, time, L).askedBy).toBe(series.askedBy);
  });
});

describe('a "no" or a withdrawal still being retried', () => {
  const ON: MeetingConsentRecordingState[] = [
    'starting',
    'recording',
    'stopping',
    'unknown',
  ];
  const OFF: MeetingConsentRecordingState[] = ['off', 'waiting', 'failed'];

  it('never says recording stays off while capture is or may be on', () => {
    for (const [, set] of SETS) {
      for (const r of ON) {
        expect(consentNoticeText('retrying', set, r)).toBe(
          set.noticeRetryingWithdrawal,
        );
      }
    }
    expect(consentNoticeText('retrying', L, 'recording')).toBe(
      'Not saved yet — retrying. Recording stops as soon as this is saved.',
    );
  });

  it('says recording stays off only while nothing is captured', () => {
    for (const [, set] of SETS) {
      for (const r of OFF) {
        expect(consentNoticeText('retrying', set, r)).toBe(set.noticeRetrying);
      }
    }
    expect(consentNoticeText('retrying', L, 'off')).toBe(
      'Not saved yet — retrying. Recording stays off.',
    );
  });

  it('has distinct, non-empty words in every language', () => {
    for (const [, set] of SETS) {
      expect(set.noticeRetryingWithdrawal.trim()).not.toBe('');
      expect(set.noticeRetryingWithdrawal).not.toBe(set.noticeRetrying);
    }
  });

  it('leaves every other notice alone whatever is recording', () => {
    expect(consentNoticeText('changed', L, 'recording')).toBe(L.noticeChanged);
    expect(consentNoticeText('not_saved', L, 'recording')).toBe(
      L.noticeNotSaved,
    );
  });
});

// Review of #3569.
describe('fails closed', () => {
  it('M1: a recording value it does not know keeps the pill and offers no Start', () => {
    const s = state({
      mine: 'series',
      recording: 'paused' as MeetingConsentRecordingState,
      canControlRecording: true,
    });
    expect(meetingConsentRecording(s, L)?.state).toBe('unknown');
    expect(consentControl(s)).toBe('stop');
    expect(consentStatusText(s, L)).toBe(L.unknown);
  });

  it('M2: the withdrawal notice says recording stops whatever the state says', () => {
    for (const [, set] of SETS) {
      for (const r of ['off', 'waiting', undefined] as const) {
        expect(consentNoticeText('retrying_withdrawal', set, r)).toBe(
          set.noticeRetryingWithdrawal,
        );
      }
    }
  });

  it('M3: a yes in force with a request that cannot be shown still reads as an answer that can change', () => {
    for (const r of [
      { ...series, unverified: true },
      { ...series, disclosure: { ...series.disclosure, facts: {} } },
      {
        ...series,
        disclosure: { ...series.disclosure, wordingId: 'another-wording' },
      },
    ] as IMeetingConsentRequest[]) {
      expect(consentProblem(r, L)).toBeDefined();
      const s = state({ mine: 'series', request: r, recording: 'recording' });
      expect(consentMineText(s, L)).toBe(L.yourAnswerSeries);
      const p = consentPrompt(
        { ...s, request: { ...r, withdrawOnly: true } },
        true,
        L,
        consentText(r),
      );
      expect(p?.choices.map((c) => c.id)).toEqual([
        'withdraw-call',
        'withdraw-series',
      ]);
    }
    // No yes in force: nothing to take back, the problem line stays.
    const no = state({
      mine: 'no-series',
      request: { ...series, unverified: true },
    });
    expect(consentMineText(no, L)).toBe('');
  });

  it('m2: the German limit says the most there can be, and withdrawing a call says stop', () => {
    expect(MEETING_CONSENT_LABELS_DE.askLimit).not.toContain('die meisten');
    expect(MEETING_CONSENT_LABELS_DE.withdrawCall).toMatch(/nicht mehr/);
    expect(MEETING_CONSENT_LABELS_RU.withdrawCall).toMatch(/больше не/);
  });

  it('m3: a viewer who has not agreed never reads "Everyone here agreed"', () => {
    for (const [, set] of SETS) {
      for (const mine of [
        'needed',
        'no-series',
        'no-call',
        'withdrawn',
        'series-except-call',
        undefined,
      ] as const) {
        const s = state({ mine, recording: 'recording' });
        expect(consentStatusText(s, set)).toBe(set.recordingNeutral);
      }
      for (const mine of ['series', 'call'] as const) {
        expect(
          consentStatusText(state({ mine, recording: 'recording' }), set),
        ).toBe(set.recording);
      }
    }
  });

  it('m3: joining mid-recording, the screen reader hears that recording is on, then the request', () => {
    const s = state({
      mine: 'needed',
      request: series,
      recording: 'recording',
    });
    const said = meetingConsentRecording(s, L)?.spoken ?? '';
    expect(said.startsWith(L.recordingNeutral)).toBe(true);
    expect(said).toContain(
      L.promptAnnouncement(L.seriesTitle(consentText(series))),
    );
    // Not capturing: the request alone, as before.
    const waiting = state({
      mine: 'needed',
      request: series,
      recording: 'waiting',
    });
    expect(meetingConsentRecording(waiting, L)?.spoken).toBe(
      L.promptAnnouncement(L.seriesTitle(consentText(series))),
    );
  });

  it('m4: an ask that is not allowed has its own words, without "try again"', () => {
    for (const [, set] of SETS) {
      expect(consentNoticeText('ask_not_allowed', set)).toBe(set.askNotAllowed);
    }
    expect(L.askNotAllowed).not.toMatch(/try again/i);
  });
});

// Review of #3573 (round 3).
describe('unknown recording: "may be on", never "stopping"', () => {
  it('the pill says "Recording may be on" and the line says to assume it is, in every language', () => {
    for (const [, set] of SETS) {
      const s = state({ mine: 'series', recording: 'unknown' });
      const rec = meetingConsentRecording(s, set);
      expect(rec?.state).toBe('unknown');
      expect(rec?.label).toBe(set.recordingMayBeOn);
      expect(rec?.spoken).toBe(set.unknown);
      expect(consentStatusText(s, set)).toBe(set.unknown);
      for (const w of [set.unknown, set.recordingMayBeOn]) {
        expect(w.trim()).not.toBe('');
        expect(w).not.toBe(set.stopping);
        expect(w).not.toBe(set.recordingNeutral);
      }
    }
    const s = state({ mine: 'series', recording: 'unknown' });
    expect(meetingConsentRecording(s, L)?.label).toBe('Recording may be on');
    expect(consentStatusText(s, L)).toBe(
      "We can't confirm whether this call is being recorded. Assume it is.",
    );
    expect(MEETING_CONSENT_LABELS_EN.unknown).not.toMatch(/stopping/i);
  });

  it('the screen reader hears the same line, then a request that is needed', () => {
    const s = state({ mine: 'needed', request: series, recording: 'unknown' });
    expect(meetingConsentRecording(s, L)?.spoken).toBe(
      `${L.unknown} ${L.promptAnnouncement(L.seriesTitle(consentText(series)))}`,
    );
  });

  it('only unknown carries its own pill word; other states use the room’s', () => {
    for (const recording of [
      'starting',
      'recording',
      'stopping',
      'waiting',
      'failed',
    ] as const) {
      expect(
        meetingConsentRecording(state({ mine: 'series', recording }), L)?.label,
      ).toBeUndefined();
    }
  });
});

describe('the "can\'t be shown" line says "stays off" only when recording is known to be off', () => {
  const ON: MeetingConsentRecordingState[] = [
    'starting',
    'recording',
    'stopping',
    'unknown',
  ];
  const OFF: MeetingConsentRecordingState[] = ['off', 'waiting', 'failed'];
  const PROBLEMS = ['wording', 'facts', 'unverified'] as const;
  const plain = (p: (typeof PROBLEMS)[number], set: IMeetingConsentLabels) =>
    p === 'wording' ? set.wordingMismatch : set.requestUnavailable;
  const bare = (p: (typeof PROBLEMS)[number], set: IMeetingConsentLabels) =>
    p === 'wording'
      ? set.wordingMismatchCapturing
      : set.requestUnavailableCapturing;

  it('while capture is or may be on: nothing about recording (the pill carries it)', () => {
    for (const [, set] of SETS) {
      for (const p of PROBLEMS) {
        for (const r of ON) {
          const text = consentProblemText(p, set, r);
          expect(text, `${set.locale} ${p} ${r}`).toBe(bare(p, set));
          expect(text).not.toBe(plain(p, set));
          expect(plain(p, set).startsWith(text.replace(/\.$/, ''))).toBe(true);
        }
      }
    }
    expect(consentProblemText('wording', L, 'recording')).toBe(
      "We can't show the recording request in this version of the app.",
    );
    expect(consentProblemText('unverified', L, 'unknown')).toBe(
      "The recording request can't be shown right now.",
    );
  });

  it('while recording is known to be off: "Recording stays off."', () => {
    for (const [, set] of SETS) {
      for (const p of PROBLEMS) {
        for (const r of OFF) {
          expect(consentProblemText(p, set, r), `${set.locale} ${p} ${r}`).toBe(
            plain(p, set),
          );
        }
      }
    }
    expect(consentProblemText('wording', L, 'off')).toBe(
      "We can't show the recording request in this version of the app. Recording stays off.",
    );
    expect(consentProblemText('facts', L, 'waiting')).toBe(
      "The recording request can't be shown right now. Recording stays off.",
    );
  });

  it('a recording value it does not know fails closed: no "stays off"', () => {
    expect(
      consentProblemText(
        'wording',
        L,
        'paused' as MeetingConsentRecordingState,
      ),
    ).toBe(L.wordingMismatchCapturing);
  });

  it('the problem line is said once, by its own status: the room’s live region says only the recording state', () => {
    for (const p of PROBLEMS) {
      const r =
        p === 'unverified'
          ? { ...series, unverified: true }
          : p === 'wording'
            ? consentRequest('series', consentDisclosure('de'))
            : consentRequest(
                'series',
                consentDisclosure('en', { facts: { company: '' } }),
              );
      for (const [, set] of SETS) {
        // The German set renders the German wording: no problem there.
        if (p === 'wording' && set.locale === 'de') continue;
        for (const rec of [...ON, ...OFF]) {
          const s = state({ request: r, recording: rec });
          expect(consentProblem(r, set), `${p} ${set.locale}`).toBe(p);
          const said = meetingConsentRecording(s, set)?.spoken ?? '';
          expect(said, `${p} ${set.locale} ${rec}`).not.toContain(
            consentProblemText(p, set, rec),
          );
          expect(said, `${p} ${set.locale} ${rec}`).toBe(
            ON.includes(rec) ? consentStatusText(s, set) : '',
          );
        }
      }
    }
    expect(
      meetingConsentRecording(
        state({
          request: { ...series, unverified: true },
          recording: 'unknown',
        }),
        L,
      )?.spoken,
    ).toBe(
      "We can't confirm whether this call is being recorded. Assume it is.",
    );
  });
});

// Review of #3573 (round 4).
describe('round 4: "off" words only when recording is known off', () => {
  const ON: (MeetingConsentRecordingState | undefined)[] = [
    'starting',
    'recording',
    'stopping',
    'unknown',
    'paused' as MeetingConsentRecordingState,
    // m1: no state given is not "known off".
    undefined,
  ];
  const OFF: MeetingConsentRecordingState[] = ['off', 'waiting', 'failed'];

  it('B1: "unavailable" says recording stays off only when it is known off', () => {
    for (const [, set] of SETS) {
      for (const r of ON) {
        const t = consentNoticeText('unavailable', set, r);
        expect(t, `${set.locale} ${r}`).toBe(set.noticeUnavailableCapturing);
        expect(t).not.toBe(set.noticeUnavailable);
      }
      for (const r of OFF) {
        expect(consentNoticeText('unavailable', set, r)).toBe(
          set.noticeUnavailable,
        );
      }
    }
    expect(consentNoticeText('unavailable', L, 'recording')).toBe(
      'Your answer was not saved: recording consent is not available right now.',
    );
    expect(consentNoticeText('unavailable', L, 'off')).toBe(
      'Your answer was not saved: recording consent is not available right now. Recording stays off.',
    );
  });

  it('m1: with no state given, "retrying" and "unavailable" take the safe words', () => {
    expect(consentNoticeText('retrying', L)).toBe(L.noticeRetryingWithdrawal);
    expect(consentNoticeText('unavailable', L)).toBe(
      L.noticeUnavailableCapturing,
    );
  });

  it('B2: "Decide later" says recording stays off only when it is known off', () => {
    for (const [, set] of SETS) {
      for (const r of ON) {
        const t = consentDecideLaterNote(set, r);
        expect(t, `${set.locale} ${r}`).toBe(set.decideLaterNoteCapturing);
        expect(t).not.toBe(set.decideLaterNote);
      }
      for (const r of OFF) {
        expect(consentDecideLaterNote(set, r)).toBe(set.decideLaterNote);
      }
    }
    expect(consentDecideLaterNote(L, 'recording')).toBe(
      'Not answering counts as no.',
    );
    expect(consentDecideLaterNote(L, 'waiting')).toBe(
      'Recording stays off until you answer.',
    );
  });

  it('m2: "Assume it is" in every language', () => {
    expect(SETS.map(([, set]) => set.unknown)).toEqual([
      "We can't confirm whether this call is being recorded. Assume it is.",
      'Wir können nicht bestätigen, ob dieses Treffen aufgenommen wird. Geh davon aus, dass es so ist.',
      'Мы не можем подтвердить, записывается ли эта встреча. Считайте, что записывается.',
    ]);
    expect(SETS.map(([, set]) => set.recordingMayBeOn)).toEqual([
      'Recording may be on',
      'Aufnahme läuft möglicherweise',
      'Возможно, идёт запись',
    ]);
  });

  it('m3: a set of its own without the newer words gets the safe English ones', () => {
    const {
      wordingMismatchCapturing,
      requestUnavailableCapturing,
      recordingNeutral,
      unknown,
      recordingMayBeOn,
      askNotAllowed,
      noticeUnavailableCapturing,
      decideLaterNoteCapturing,
      ...rest
    } = L;
    void [
      wordingMismatchCapturing,
      requestUnavailableCapturing,
      recordingNeutral,
      unknown,
      recordingMayBeOn,
      askNotAllowed,
      noticeUnavailableCapturing,
      decideLaterNoteCapturing,
    ];
    const old: IMeetingConsentLabels = rest;
    const u = state({ mine: 'series', recording: 'unknown' });
    expect(consentStatusText(u, old)).toBe(L.unknown);
    expect(meetingConsentRecording(u, old)?.label).toBe(L.recordingMayBeOn);
    expect(
      consentStatusText(state({ mine: 'no', recording: 'recording' }), old),
    ).toBe(L.recordingNeutral);
    expect(consentProblemText('wording', old, 'recording')).toBe(
      L.wordingMismatchCapturing,
    );
    expect(consentProblemText('facts', old, 'unknown')).toBe(
      L.requestUnavailableCapturing,
    );
    expect(consentNoticeText('unavailable', old, 'recording')).toBe(
      L.noticeUnavailableCapturing,
    );
    expect(consentNoticeText('ask_not_allowed', old)).toBe(L.askNotAllowed);
    expect(consentDecideLaterNote(old, 'recording')).toBe(
      L.decideLaterNoteCapturing,
    );
  });
});

// Room UX audit F3: after this person's No, the line no longer says
// "Waiting for everyone to agree." (as if recording could still start).
describe('F3: the recording line after this person said no', () => {
  // The audit's answers: yes_all, yes_call, no, none.
  const ANSWERS: [string, MeetingConsentMine | undefined][] = [
    ['yes_all', 'series'],
    ['yes_call', 'call'],
    ['no', 'no'],
    ['none', 'needed'],
    ['none (left out)', undefined],
  ];
  // Every other way this person's answer keeps this call unrecorded.
  const OTHER_NO: MeetingConsentMine[] = [
    'no-series',
    'no-call',
    'series-except-call',
    'withdrawn',
  ];
  const saidNo = (m: MeetingConsentMine | undefined) =>
    m === 'no' || (m !== undefined && OTHER_NO.includes(m));
  const RECORDING: MeetingConsentRecordingState[] = [
    'off',
    'waiting',
    'recording',
    'unknown',
  ];
  const expected = (
    set: Required<IMeetingConsentLabels>,
    mine: MeetingConsentMine | undefined,
    recording: MeetingConsentRecordingState,
  ): string => {
    switch (recording) {
      case 'waiting':
        return saidNo(mine) ? set.waitingSaidNo : set.waiting;
      case 'recording':
        return mine === 'series' || mine === 'call'
          ? set.recording
          : set.recordingNeutral;
      case 'unknown':
        return set.unknown;
      default:
        return '';
    }
  };

  it('ships the said-no lines in English, German and Russian', () => {
    expect(SETS.map(([, set]) => set.waitingSaidNo)).toEqual([
      'Not recording.',
      'Keine Aufnahme.',
      'Запись не идёт.',
    ]);
    expect(SETS.map(([, set]) => set.waitingSaidNoAlone)).toEqual([
      'Not recording. You said no.',
      'Keine Aufnahme. Du hast abgelehnt.',
      'Запись не идёт. Вы отказались.',
    ]);
  });

  // The short "Not recording." leans on the answer's own line below it.
  it('every said-no answer has its own line whenever its request can be shown', () => {
    for (const [lang, set] of SETS) {
      for (const scope of ['series', 'call'] as const) {
        const request = consentRequest(scope, consentDisclosure(lang));
        for (const mine of ['no', ...OTHER_NO] as MeetingConsentMine[]) {
          const s = state({ mine, recording: 'waiting', request });
          expect(consentMineText(s, set), `${lang} ${scope} ${mine}`).not.toBe(
            '',
          );
          expect(consentStatusText(s, set)).toBe(set.waitingSaidNo);
        }
      }
    }
  });

  // No line of its own (a request that cannot be shown, or none): the
  // status says "You said no." itself.
  it('without the answer\'s own line: "Not recording. You said no."', () => {
    for (const [lang, set] of SETS) {
      const other = lang === 'en' ? 'de' : 'en';
      const REQUESTS = {
        none: undefined,
        wording: consentRequest('series', consentDisclosure(other)),
        unverified: {
          ...consentRequest('series', consentDisclosure(lang)),
          unverified: true,
        },
      };
      for (const [why, request] of Object.entries(REQUESTS)) {
        for (const mine of ['no', ...OTHER_NO] as MeetingConsentMine[]) {
          const s = state({ mine, recording: 'waiting', request });
          const text = consentStatusText(s, set);
          // A "Not this call" is a yes in force: its line always reads
          // beside a request (taking it back never depends on the wording).
          const alone = !consentMineText(s, set);
          expect(alone, `${lang} ${why} ${mine}`).toBe(
            !request || mine !== 'series-except-call',
          );
          expect(text, `${lang} ${why} ${mine}`).toBe(
            alone ? set.waitingSaidNoAlone : set.waitingSaidNo,
          );
          expect(consentSaidNo(s)).toBe(true);
          expect(meetingConsentRecording(s, set)?.spoken).toBe(text);
        }
      }
    }
  });

  for (const [lang, set] of SETS) {
    for (const [answer, mine] of [
      ...ANSWERS,
      ...OTHER_NO.map((m) => [m, m] as [string, MeetingConsentMine]),
    ]) {
      for (const recording of RECORDING) {
        it(`${lang}, ${answer}, ${recording}`, () => {
          const s = state({
            mine,
            recording,
            request: consentRequest('series', consentDisclosure(lang)),
          });
          const text = consentStatusText(s, set);
          expect(text).toBe(expected(set, mine, recording));
          expect(consentSaidNo(s)).toBe(
            recording === 'waiting' && saidNo(mine),
          );
          // "Waiting for everyone to agree" never follows this person's No.
          if (saidNo(mine)) expect(text).not.toBe(set.waiting);
          // Words that say recording is off only when it is known off.
          if (recording === 'recording' || recording === 'unknown') {
            expect(text).not.toBe(set.waiting);
            expect(text).not.toBe(set.waitingSaidNo);
            expect(text).not.toBe(set.waitingSaidNoAlone);
          }
          // Screen readers hear the line the screen shows, once, with no
          // pill while nothing is captured (a request still to answer is
          // said instead, by the prompt's own announcement).
          const room = meetingConsentRecording(
            state({ mine, recording, request: s.request }),
            set,
          );
          if (mine !== 'needed' && mine !== undefined) {
            expect(room?.spoken ?? '').toBe(text);
          }
          expect(room?.state ?? 'off').toBe(
            recording === 'recording' || recording === 'unknown'
              ? recording
              : 'off',
          );
        });
      }
    }
  }

  it('a set of its own without the newer words gets the safe English ones', () => {
    const { waitingSaidNo, waitingSaidNoAlone, ...rest } = L;
    void [waitingSaidNo, waitingSaidNoAlone];
    const old: IMeetingConsentLabels = rest;
    expect(
      consentStatusText(state({ mine: 'no', recording: 'waiting' }), old),
    ).toBe('Not recording.');
    expect(
      consentStatusText(
        state({ mine: 'no', recording: 'waiting', request: undefined }),
        old,
      ),
    ).toBe('Not recording. You said no.');
    expect(
      consentStatusText(state({ mine: 'series', recording: 'waiting' }), old),
    ).toBe(L.waiting);
  });
});

// Room UX audit F2: the pill says "Recording" while a line says "Recording
// stays off." Fixed by #3573; held here for every language and problem.
describe('F2: a "can\'t be shown" line beside the recording pill', () => {
  const PROBLEM_REQUESTS = {
    wording: consentRequest('series', consentDisclosure('de')),
    unverified: { ...consentRequest('series'), unverified: true },
  } as const;
  for (const [lang, set] of SETS) {
    for (const [problem, request] of Object.entries(PROBLEM_REQUESTS)) {
      for (const recording of ['recording', 'unknown'] as const) {
        it(`${lang}, ${problem}, ${recording}: no "stays off" while the pill is red`, () => {
          // A German disclosure is the wrong wording only for a non-German set.
          const r =
            problem === 'wording' && lang === 'de'
              ? consentRequest('series', consentDisclosure('en'))
              : request;
          const room = meetingConsentRecording(
            state({ mine: 'needed', recording, request: r }),
            set,
          );
          expect(room?.state).toBe(recording);
          const off =
            problem === 'wording'
              ? set.wordingMismatch
              : set.requestUnavailable;
          const bare =
            problem === 'wording'
              ? set.wordingMismatchCapturing
              : set.requestUnavailableCapturing;
          // The line is its own status (#8): the room's live region
          // neither repeats it nor says "stays off".
          expect(room?.spoken).not.toContain(bare);
          expect(room?.spoken).not.toContain(off);
        });
      }
    }
  }
});
