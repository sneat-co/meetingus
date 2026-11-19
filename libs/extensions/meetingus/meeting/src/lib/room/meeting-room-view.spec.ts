import { IMeetingMediaParticipant } from './meeting-media-adapter';
import {
  MEETING_CONTROL_LABEL_BUDGET,
  MEETING_ROOM_LABELS_EN as L,
  MEETING_ROOM_SHORT_LABELS_DE,
  MEETING_ROOM_SHORT_LABELS_RU,
  MEETING_ROOM_RECONNECT_LABELS_DE,
  MEETING_ROOM_RECONNECT_LABELS_RU,
  meetingControlLabelProblems,
  defaultRetryable,
  formatMeetingTime,
  meetingActions,
  meetingFailureText,
  meetingNamesLine,
  meetingPeople,
  meetingRecordingText,
  meetingStatus,
  minutesUntilOpen,
  resolveMeetingLabels,
  withMeetingLabels,
  IMeetingRoomLabels,
  IMeetingStatusInput,
} from './meeting-room-view';

const NOW = new Date('2027-03-24T18:40:00Z');
const base = (
  over: Partial<IMeetingStatusInput> = {},
): IMeetingStatusInput => ({
  connection: { status: 'idle' },
  now: NOW,
  time: { timeZone: 'UTC', locale: 'en-GB', hourCycle: 'h23' },
  labels: L,
  ...over,
});

describe('time', () => {
  it('formats in the zone, locale and hour cycle given', () => {
    const t = '2027-03-24T18:55:00Z';
    expect(
      formatMeetingTime(t, {
        timeZone: 'UTC',
        locale: 'en-GB',
        hourCycle: 'h23',
      }),
    ).toBe('18:55');
    expect(
      formatMeetingTime(new Date(t), {
        timeZone: 'UTC',
        locale: 'en-US',
        hourCycle: 'h12',
      }).replace(/\s/g, ' '),
    ).toMatch(/^6:55 PM$/);
    expect(
      formatMeetingTime(t, {
        timeZone: 'Asia/Tokyo',
        locale: 'en-GB',
        hourCycle: 'h23',
      }),
    ).toBe('03:55');
    expect(formatMeetingTime(t)).toMatch(/\d/);
  });

  it('counts whole minutes up, and is undefined once open', () => {
    expect(minutesUntilOpen('2027-03-24T18:40:01Z', NOW)).toBe(1);
    expect(minutesUntilOpen('2027-03-24T18:55:00Z', NOW)).toBe(15);
    expect(minutesUntilOpen('2027-03-24T18:40:00Z', NOW)).toBeUndefined();
    expect(
      minutesUntilOpen(new Date('2027-03-24T18:00:00Z'), NOW),
    ).toBeUndefined();
  });
});

describe('labels', () => {
  it('words counts and lists through functions', () => {
    expect(L.opensIn(5)).toBe('in 5 min');
    expect(L.opensIn(120)).toBe('in 2 h');
    expect(L.opensIn(125)).toBe('in 2 h 5 min');
    expect(L.peopleHere(1)).toBe('1 person is here');
    expect(L.peopleHere(4)).toBe('4 people are here');
    expect(L.peopleHereNamed(['Maria'], 0)).toBe('Maria is here');
    expect(L.peopleHereNamed(['Maria', 'Daniel'], 0)).toBe(
      'Maria and Daniel are here',
    );
    expect(L.peopleHereNamed(['Maria', 'Daniel'], 1)).toBe(
      'Maria, Daniel and 1 more are here',
    );
    expect(
      L.tileDescription({
        name: 'A',
        speaking: true,
        micOff: true,
        cameraOff: true,
        pinned: true,
      }),
    ).toBe('A, speaking, microphone off, camera off, pinned');
    expect(L.recordingWaiting(3)).toBe('Waiting for 3 to answer');
  });

  it('builds a full set from another on purpose', () => {
    const de = withMeetingLabels(L, { lang: 'de', exit: 'Verlassen' });
    expect(de.exit).toBe('Verlassen');
    expect(de.start).toBe('Start');
  });
});

describe('meetingStatus', () => {
  it('says nothing about a count that is not known, and names the known ones', () => {
    expect(meetingStatus(base())).toEqual({ text: '', tone: 'calm' });
    expect(meetingStatus(base({ presentCount: 0 })).text).toBe(
      'Nobody is here yet',
    );
    expect(meetingStatus(base({ presentCount: 1 })).text).toBe(
      '1 person is here',
    );
    expect(meetingStatus(base({ presentCount: 3 })).text).toBe(
      '3 people are here',
    );
  });

  it('shows the opening time without the countdown, and nothing once open', () => {
    const s = meetingStatus(
      base({ opensAt: '2027-03-24T18:55:00Z', presentCount: 2 }),
    );
    expect(s.text).toBe('Opens at 18:55');
    expect(
      meetingStatus(base({ opensAt: '2027-03-24T18:30:00Z', presentCount: 2 }))
        .text,
    ).toBe('2 people are here');
  });

  it('follows the connection', () => {
    expect(meetingStatus(base({ connection: { status: 'joining' } }))).toEqual({
      text: 'Joining…',
      tone: 'busy',
    });
    expect(
      meetingStatus(base({ connection: { status: 'reconnecting' } })).tone,
    ).toBe('busy');
    expect(meetingStatus(base({ connection: { status: 'joined' } })).text).toBe(
      'Connected · you are the only one here',
    );
    expect(
      meetingStatus(base({ connection: { status: 'joined' }, joinedCount: 5 }))
        .text,
    ).toBe('Connected · 5 people here');
    expect(meetingStatus(base({ connection: { status: 'left' } })).text).toBe(
      'You left the room',
    );
    expect(meetingStatus(base({ requesting: true })).text).toBe('Connecting…');
  });

  it('puts the host refusal and every failure in words', () => {
    expect(meetingStatus(base({ refusal: 'No, sorry' }))).toEqual({
      text: 'No, sorry',
      tone: 'problem',
    });
    expect(
      meetingStatus(
        base({ connection: { status: 'failed', reason: 'room-full' } }),
      ),
    ).toEqual({ text: 'This call is full.', tone: 'problem' });
  });

  it('shows a failure message as given, and falls back calmly for an unknown reason', () => {
    expect(
      meetingFailureText({ reason: 'other', message: 'Closed by host' }, L),
    ).toBe('Closed by host');
    expect(meetingFailureText({ reason: 'other' }, L)).toBe(
      'Something went wrong.',
    );
    expect(meetingFailureText({ reason: 'brand-new' as never }, L)).toBe(
      'Something went wrong.',
    );
  });
});

describe('meetingActions', () => {
  it('offers Start only for a known empty room, else Join', () => {
    expect(meetingActions(base({ presentCount: 0 })).primary?.label).toBe(
      'Start',
    );
    expect(meetingActions(base({ presentCount: 2 })).primary?.label).toBe(
      'Join',
    );
    expect(meetingActions(base()).primary?.label).toBe('Join');
  });

  it('is busy and cancellable while the entry is requested', () => {
    const a = meetingActions(base({ presentCount: 0, requesting: true }));
    expect(a.primary).toMatchObject({
      label: 'Start',
      busy: true,
      disabled: true,
    });
    expect(a.cancel).toBe(true);
  });

  it('has nothing to offer in the call, and a way back after leaving', () => {
    for (const status of ['joining', 'joined', 'reconnecting'] as const) {
      expect(meetingActions(base({ connection: { status } }))).toEqual({
        cancel: false,
        back: false,
      });
    }
    const left = meetingActions(base({ connection: { status: 'left' } }));
    expect(left.primary).toMatchObject({
      kind: 'back',
      label: 'Back to session',
    });
    expect(left.secondary).toMatchObject({ kind: 'rejoin', label: 'Rejoin' });
    const noBack = meetingActions(
      base({ connection: { status: 'left' }, showBack: false }),
    );
    expect(noBack.primary?.label).toBe('Rejoin');
    expect(noBack.secondary).toBeUndefined();
  });

  describe('after the call ended without Exit', () => {
    const left = (cause: string, over: Partial<IMeetingStatusInput> = {}) =>
      base({
        connection: {
          status: 'left',
          cause,
        } as IMeetingStatusInput['connection'],
        ...over,
      });
    const kinds = (a: ReturnType<typeof meetingActions>) =>
      [a.primary?.kind, a.secondary?.kind, a.back ? 'back' : undefined].filter(
        Boolean,
      );

    it('ended: says so plainly, with only the way back (no Rejoin)', () => {
      expect(meetingStatus(left('ended'))).toEqual({
        text: 'The call has ended.',
        tone: 'calm',
      });
      expect(kinds(meetingActions(left('ended')))).toEqual(['back']);
      expect(
        meetingActions(left('ended', { showBack: false })).primary,
      ).toBeUndefined();
    });

    it('removed (host-confirmed): says so without blame, with no Rejoin', () => {
      expect(meetingStatus(left('removed'))).toEqual({
        text: 'You were removed from this call.',
        tone: 'calm',
      });
      expect(kinds(meetingActions(left('removed')))).toEqual(['back']);
    });

    it('displaced: says the call was opened elsewhere and offers Rejoin here, the other connection left alone', () => {
      expect(meetingStatus(left('displaced'))).toEqual({
        text: 'This call was opened in another window or device.',
        tone: 'calm',
      });
      const a = meetingActions(left('displaced'));
      expect(a.primary).toMatchObject({
        kind: 'rejoin-here',
        label: 'Rejoin here',
        note: 'Your other connection stays connected.',
        disabled: false,
      });
      expect(a.secondary).toBeUndefined();
      expect(a.back).toBe(true);
    });

    it('ended-for-you: "You\'re no longer in the call." with the way back first and Try again (a fresh entry) second', () => {
      expect(meetingStatus(left('ended-for-you'))).toEqual({
        text: "You're no longer in the call.",
        tone: 'calm',
      });
      const a = meetingActions(left('ended-for-you'));
      expect(a.primary).toMatchObject({ kind: 'back' });
      expect(a.secondary).toMatchObject({ kind: 'retry', label: 'Try again' });
      expect(a.back).toBe(false);
      const noBack = meetingActions(left('ended-for-you', { showBack: false }));
      expect(noBack.primary).toMatchObject({ kind: 'retry' });
      expect(noBack.secondary).toBeUndefined();
    });

    it('while the host is asked why: a quiet spinner and only the way back', () => {
      const asking = left('ended-for-you', { explainingEnding: true });
      expect(meetingStatus(asking)).toEqual({
        text: "You're no longer in the call.",
        tone: 'busy',
      });
      expect(kinds(meetingActions(asking))).toEqual(['back']);
      expect(
        meetingActions(
          left('ended-for-you', { explainingEnding: true, showBack: false }),
        ).primary,
      ).toBeUndefined();
    });

    it('treats a cause it does not know as ended', () => {
      expect(meetingStatus(left('moved-on')).text).toBe('The call has ended.');
      expect(kinds(meetingActions(left('moved-on')))).toEqual(['back']);
    });

    it('falls back to the English words for a label set made before them', () => {
      const old: IMeetingRoomLabels = { ...L };
      delete old.openedElsewhere;
      delete old.rejoinHere;
      delete old.rejoinHereNote;
      expect(meetingStatus(left('displaced', { labels: old })).text).toBe(
        'This call was opened in another window or device.',
      );
      expect(
        meetingActions(left('displaced', { labels: old })).primary,
      ).toMatchObject({
        label: 'Rejoin here',
        note: 'Your other connection stays connected.',
      });
    });
  });

  it('says the connection is unstable only while the adapter reports it', () => {
    const joined = { status: 'joined' } as const;
    expect(
      meetingStatus(base({ connection: joined, connectionPoor: true })),
    ).toEqual({ text: 'Your connection is unstable', tone: 'problem' });
    expect(
      meetingStatus(
        base({ connection: joined, joinedCount: 3, connectionPoor: false }),
      ).text,
    ).toBe('Connected · 3 people here');
    expect(
      meetingStatus(
        base({ connection: { status: 'reconnecting' }, connectionPoor: true }),
      ).text,
    ).toBe('Connection lost. Reconnecting…');
  });

  it('fills words added later from English, keeping the ones given', () => {
    // A set written before these words existed.
    const added = ['checkCamera', 'close', 'showEveryone'];
    const older = Object.fromEntries(
      Object.entries(L).filter(([k]) => !added.includes(k)),
    ) as unknown as IMeetingRoomLabels;
    expect(older.checkCamera).toBeUndefined();
    const r = resolveMeetingLabels({ ...older, close: 'Schließen' });
    expect(r.checkCamera).toBe('Check camera');
    expect(r.close).toBe('Schließen');
    expect(r.showEveryone(12)).toBe('Show all 12 people');
  });

  it("falls back to the set's own full control words when it has no short ones", () => {
    const de = withMeetingLabels(L, { lang: 'de', mute: 'Stummschalten' });
    const r = resolveMeetingLabels(de);
    expect(r.muteShort).toBe('Stummschalten');
    expect(r.exitShort).toBe('Exit');
    expect(
      resolveMeetingLabels({ ...de, ...MEETING_ROOM_SHORT_LABELS_DE })
        .muteShort,
    ).toBe('Mikrofon');
  });

  it('ships German and Russian short control words that fit the phone budget', () => {
    expect(MEETING_CONTROL_LABEL_BUDGET).toBe(9);
    expect(meetingControlLabelProblems(MEETING_ROOM_SHORT_LABELS_DE)).toEqual(
      [],
    );
    expect(meetingControlLabelProblems(MEETING_ROOM_SHORT_LABELS_RU)).toEqual(
      [],
    );
    expect(Object.keys(MEETING_ROOM_SHORT_LABELS_DE).sort()).toEqual(
      Object.keys(MEETING_ROOM_SHORT_LABELS_RU).sort(),
    );
  });

  it('flags every short control word over the budget, counting characters not bytes', () => {
    expect(
      meetingControlLabelProblems({
        muteShort: 'Stummschalten',
        unmuteShort: 'Включить',
        settingsShort: 'Настройки',
        exitShort: 'Einstellung',
      }),
    ).toEqual([
      'muteShort: "Stummschalten" (13)',
      'exitShort: "Einstellung" (11)',
    ]);
    // English has no short forms and needs none: its words fit.
    expect(meetingControlLabelProblems(L)).toEqual([]);
  });

  it('flags the full words a phone falls back to when a set gives no short words', () => {
    // The German set of round 1: no short words, long phrases.
    expect(
      meetingControlLabelProblems({
        ...L,
        lang: 'de',
        mute: 'Stummschalten',
        unmute: 'Stummschaltung aufheben',
        stopVideo: 'Kamera aus',
        startVideo: 'Kamera an',
        settings: 'Geräte',
        exit: 'Verlassen',
      }),
    ).toEqual([
      'mute: "Stummschalten" (13)',
      'unmute: "Stummschaltung aufheben" (23)',
      'stopVideo: "Kamera aus" (10)',
    ]);
    // A short word given replaces its long full word in the check.
    expect(
      meetingControlLabelProblems({
        ...L,
        unmute: 'Stummschaltung aufheben',
        unmuteShort: 'Mikrofon',
      }),
    ).toEqual([]);
  });

  it('says it could not confirm the leave when the adapter would not let go', () => {
    const s = meetingStatus(
      base({ connection: { status: 'left' }, leaveUnconfirmed: true }),
    );
    expect(s).toEqual({
      text: 'We could not confirm you left. Close this tab to be sure.',
      tone: 'problem',
    });
  });

  it('disables the entry before opening, with the countdown as a hint', () => {
    const a = meetingActions(base({ opensAt: '2027-03-24T18:55:00Z' }));
    expect(a.primary).toMatchObject({
      kind: 'opens-later',
      label: 'Opens at 18:55',
      disabled: true,
    });
    expect(a.hint).toBe('in 15 min');
  });

  it('refuses with "Back to session" as the one, primary, action', () => {
    expect(meetingActions(base({ refusal: 'No' }))).toEqual({
      primary: {
        kind: 'back',
        label: 'Back to session',
        disabled: false,
        busy: false,
      },
      cancel: false,
      back: false,
    });
    expect(meetingActions(base({ refusal: 'No', showBack: false }))).toEqual({
      primary: undefined,
      cancel: false,
      back: false,
    });
  });

  it('chooses the primary action for each failure', () => {
    const fail = (
      reason:
        'no-camera' | 'permission-denied-camera' | 'room-closed' | 'network',
      extra = {},
    ) =>
      meetingActions(
        base({ connection: { status: 'failed', reason, ...extra } }),
      );
    expect(fail('no-camera').primary?.kind).toBe('audio-only');
    expect(fail('no-camera').secondary?.kind).toBe('retry');
    expect(fail('permission-denied-camera').primary?.kind).toBe('retry');
    expect(fail('permission-denied-camera').secondary?.kind).toBe('audio-only');
    expect(fail('network').secondary).toBeUndefined();
    // Nothing to retry: the way back becomes the primary action.
    expect(fail('room-closed').primary?.kind).toBe('back');
    expect(fail('room-closed').back).toBe(false);
    expect(fail('network', { retryable: false }).primary?.kind).toBe('back');
    expect(fail('room-closed', { retryable: true }).primary?.kind).toBe(
      'retry',
    );
    expect(fail('network').back).toBe(true);
    const off = meetingActions(
      base({
        allowAudioOnly: false,
        connection: { status: 'failed', reason: 'no-camera' },
      }),
    );
    expect(off.primary?.kind).toBe('retry');
    expect(off.secondary).toBeUndefined();
  });

  it('backFirst (something to do elsewhere first): Back to session leads, Try again second', () => {
    const refusal = {
      status: 'failed',
      reason: 'entry-refused',
      retryable: true,
      backFirst: true,
    } as const;
    const a = meetingActions(base({ connection: refusal }));
    expect(a.primary?.kind).toBe('back');
    expect(a.secondary).toMatchObject({ kind: 'retry', label: 'Try again' });
    expect(a.back).toBe(false);
    // Without a way back, Try again is the one action.
    const alone = meetingActions(
      base({ connection: refusal, showBack: false }),
    );
    expect(alone.primary?.kind).toBe('retry');
    expect(alone.secondary).toBeUndefined();
    // Not retryable: Back only, as for any refusal.
    expect(
      meetingActions(base({ connection: { ...refusal, retryable: false } }))
        .primary?.kind,
    ).toBe('back');
  });

  it('knows which reasons are worth retrying', () => {
    expect(defaultRetryable('network')).toBe(true);
    expect(defaultRetryable('room-closed')).toBe(false);
    expect(defaultRetryable('entry-refused')).toBe(false);
  });
});

describe('a call lost to the network', () => {
  it('keeps a host set’s own reconnecting words when it has no offline words (review r1 M4)', () => {
    const de = {
      ...base({}).labels,
      reconnecting: 'Verbindung unterbrochen. Wird wiederhergestellt…',
      offlineReconnecting: undefined,
    };
    expect(
      meetingStatus(
        base({
          connection: { status: 'reconnecting' },
          offline: true,
          labels: de,
        }),
      ).text,
    ).toBe('Verbindung unterbrochen. Wird wiederhergestellt…');
    // A translation spread over the English set: its own words, not English.
    const spread = {
      ...base({}).labels,
      reconnecting: 'Verbindung unterbrochen. Wird wiederhergestellt…',
    };
    expect(
      meetingStatus(
        base({
          connection: { status: 'reconnecting' },
          offline: true,
          labels: spread,
        }),
      ).text,
    ).toBe('Verbindung unterbrochen. Wird wiederhergestellt…');
  });

  it('says "You\'re offline. Reconnecting…" while the browser is offline, the usual words otherwise, busy both ways', () => {
    const reconnecting = { status: 'reconnecting' } as const;
    expect(meetingStatus(base({ connection: reconnecting }))).toEqual({
      text: 'Connection lost. Reconnecting…',
      tone: 'busy',
    });
    expect(
      meetingStatus(base({ connection: reconnecting, offline: true })),
    ).toEqual({ text: "You're offline. Reconnecting…", tone: 'busy' });
    // Only while reconnecting: the offline ending keeps its own words.
    expect(
      meetingStatus(
        base({
          connection: { status: 'failed', reason: 'offline' },
          offline: true,
        }),
      ).text,
    ).toBe('You are offline. Reconnect to the internet.');
    // An English set without the word gets the English one.
    const older: IMeetingRoomLabels = { ...L };
    delete older.offlineReconnecting;
    expect(
      meetingStatus(
        base({ connection: reconnecting, offline: true, labels: older }),
      ).text,
    ).toBe("You're offline. Reconnecting…");
  });

  it('offers no button while it reconnects by itself', () => {
    expect(
      meetingActions(
        base({ connection: { status: 'reconnecting' }, offline: true }),
      ),
    ).toEqual({ cancel: false, back: false });
  });

  it('after giving up: the offline ending with Rejoin (not Try again) and Back to session', () => {
    const a = meetingActions(
      base({
        connection: { status: 'failed', reason: 'offline', retryable: true },
        lostCall: true,
      }),
    );
    expect(a.primary).toMatchObject({ kind: 'retry', label: 'Rejoin' });
    expect(a.back).toBe(true);
    // A failure before the call ever started keeps Try again.
    expect(
      meetingActions(
        base({ connection: { status: 'failed', reason: 'offline' } }),
      ).primary?.label,
    ).toBe('Try again');
  });

  it('ships German and Russian words for both reconnecting lines', () => {
    for (const set of [
      MEETING_ROOM_RECONNECT_LABELS_DE,
      MEETING_ROOM_RECONNECT_LABELS_RU,
    ]) {
      expect(set.reconnecting).toMatch(/…$/);
      expect(set.offlineReconnecting).toMatch(/…$/);
      expect(set.offlineReconnecting).not.toBe(set.reconnecting);
    }
    expect(MEETING_ROOM_RECONNECT_LABELS_DE.offlineReconnecting).toBe(
      'Du bist offline. Verbindung wird wiederhergestellt…',
    );
    expect(MEETING_ROOM_RECONNECT_LABELS_RU.offlineReconnecting).toBe(
      'Вы не в сети. Переподключаемся…',
    );
  });
});

describe('names and recording', () => {
  it('names at most two people and counts the rest, never inventing any', () => {
    expect(meetingNamesLine(undefined, 3, L)).toBe('');
    expect(meetingNamesLine([], 3, L)).toBe('');
    expect(meetingNamesLine(['A', 'B', 'C'], 5, L)).toBe(
      'A, B and 3 more are here',
    );
    expect(meetingNamesLine(['A'], undefined, L)).toBe('A is here');
  });

  it('words every recording state, and nothing when off', () => {
    expect(meetingRecordingText(undefined, L)).toBe('');
    expect(meetingRecordingText({ state: 'off' }, L)).toBe('');
    expect(meetingRecordingText({ state: 'waiting' }, L)).toBe(
      'Waiting for 0 to answer',
    );
    expect(meetingRecordingText({ state: 'stopping' }, L)).toBe(
      'Recording is stopping…',
    );
    // Not known: capture may be on, never "stopping".
    expect(meetingRecordingText({ state: 'unknown' }, L)).toBe(
      'Recording may be on',
    );
    // A pill word the host gives (the consent set's language) wins.
    expect(
      meetingRecordingText(
        { state: 'unknown', label: 'Aufnahme läuft möglicherweise' },
        L,
      ),
    ).toBe('Aufnahme läuft möglicherweise');
  });
});

describe('meetingPeople', () => {
  const p = (
    alias: string,
    o: Partial<IMeetingMediaParticipant> = {},
  ): IMeetingMediaParticipant => ({
    alias,
    displayName: alias === 'me' ? 'Sam Hughes' : `${alias} Person`,
    isLocal: alias === 'me',
    audioOn: true,
    videoOn: true,
    isActiveSpeaker: false,
    ...o,
  });

  it('keeps order, names you "You", and describes state in words', () => {
    const tiles = meetingPeople({
      participants: [
        p('me'),
        p('ann', { isActiveSpeaker: true, audioOn: false }),
        p('bob', { videoOn: false }),
      ],
      pinnedAlias: 'bob',
      labels: L,
    });
    expect(tiles.map((t) => t.name)).toEqual([
      'You',
      'ann Person',
      'bob Person',
    ]);
    expect(tiles.map((t) => t.initials)).toEqual(['SH', 'AP', 'BP']);
    expect(tiles[1].description).toBe('ann Person, speaking, microphone off');
    expect(tiles[2]).toMatchObject({
      pinned: true,
      description: 'bob Person, camera off, pinned',
    });
  });

  it('makes initials from the first letters, however odd the name', () => {
    const one = (name: string) =>
      meetingPeople({
        participants: [p('x', { displayName: name })],
        labels: L,
      })[0].initials;
    expect(one('  ')).toBe('?');
    expect(one('madonna')).toBe('M');
    expect(one('Игорь Петров')).toBe('ИП');
    expect(one('Ann B. Cee')).toBe('AC');
  });

  it('takes your initials from your real name, never from the "You" label', () => {
    const mine = (displayName: string, labels = L) =>
      meetingPeople({ participants: [p('me', { displayName })], labels })[0];
    // A host that names your connection by your account (the Daily
    // adapter's participantName): your initials, under the label "You".
    expect(mine('Sam Hughes')).toMatchObject({ name: 'You', initials: 'SH' });
    // A host that only had the word "You" for you: no "Y", no "?".
    expect(mine('You').initials).toBe('');
    expect(mine(' you ').initials).toBe('');
    expect(mine('').initials).toBe('');
    expect(mine('Du', { ...L, you: 'Du' }).initials).toBe('');
    // Someone else who is really called that keeps their initial.
    expect(
      meetingPeople({
        participants: [p('ann', { displayName: 'You' })],
        labels: L,
      })[0].initials,
    ).toBe('Y');
  });
});
