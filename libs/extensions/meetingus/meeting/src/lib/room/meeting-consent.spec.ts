import {
  CONSENT_FACTS,
  consentDisclosure,
  consentRequest,
  consentState,
} from '@sneat/ext-meeting/testing';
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
  consentFactsProblem,
  consentLabelsFor,
  consentMineText,
  consentNoticeText,
  consentProblem,
  consentPrompt,
  consentStatusText,
  consentText,
  consentWordingMatches,
  formatConsentCallTime,
  meetingConsentRecording,
} from './meeting-consent';

const L = MEETING_CONSENT_LABELS_EN;
const SETS: [string, IMeetingConsentLabels][] = [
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
    // A wording this app cannot show says no answer either.
    expect(
      consentMineText(
        state({
          mine: 'series',
          request: consentRequest('series', consentDisclosure('de')),
        }),
        L,
      ),
    ).toBe('');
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
    expect(c('unknown')).toBe('stopping');
  });
});

describe('meetingConsentRecording (the room’s one source of truth)', () => {
  it('shows the pill only while capture is or may be on; an unknown stop is "stopping"', () => {
    const r = (recording: MeetingConsentRecordingState) =>
      meetingConsentRecording(state({ recording, mine: 'series' }), L)?.state;
    expect(r('recording')).toBe('recording');
    expect(r('starting')).toBe('starting');
    expect(r('unknown')).toBe('stopping');
    expect(r('waiting')).toBe('off');
    expect(r('failed')).toBe('off');
    expect(
      meetingConsentRecording(
        state({ recording: 'off', mine: 'series', request: undefined }),
        L,
      ),
    ).toBeUndefined();
  });

  it('says the request when the viewer’s answer is needed, or that it cannot be shown', () => {
    expect(meetingConsentRecording(state(), L)?.spoken).toBe(
      "Recording request: Record this group's calls?",
    );
    const other: IMeetingConsentState = state({
      request: consentRequest('series', consentDisclosure('de')),
    });
    expect(meetingConsentRecording(other, L)?.spoken).toBe(L.wordingMismatch);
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
        set.requestUnavailable,
      );
      expect(consentMineText(state({ request: r, mine: 'series' }), set)).toBe(
        '',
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
  const OFF: (MeetingConsentRecordingState | undefined)[] = [
    'off',
    'waiting',
    'failed',
    undefined,
  ];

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
