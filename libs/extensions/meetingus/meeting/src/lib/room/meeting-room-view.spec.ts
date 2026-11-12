import {
  IMeetingMediaParticipant,
  MeetingConnectionState,
  MeetingMediaFailureReason,
} from './meeting-media-adapter';
import {
  MEETING_NARROW_WIDTH,
  formatMeetingTime,
  meetingEntryModel,
  meetingRecovery,
  meetingRoomLabels,
  meetingStatusLine,
  meetingTileLayout,
  opensInText,
} from './meeting-room-view';

const now = new Date('2027-03-24T18:40:00Z');
const idle: MeetingConnectionState = { status: 'idle' };

function p(
  alias: string,
  patch: Partial<IMeetingMediaParticipant> = {},
): IMeetingMediaParticipant {
  return {
    alias,
    displayName: alias,
    isLocal: false,
    audioOn: true,
    videoOn: true,
    isActiveSpeaker: false,
    ...patch,
  };
}

describe('formatMeetingTime', () => {
  it('formats HH:MM in the zone, from a Date or a string', () => {
    expect(formatMeetingTime('2027-03-24T18:55:00Z', 'UTC')).toBe('18:55');
    expect(formatMeetingTime(new Date('2027-03-24T00:05:00Z'), 'UTC')).toBe(
      '00:05',
    );
    expect(formatMeetingTime('2027-03-24T18:55:00Z', 'Asia/Tokyo')).toBe(
      '03:55',
    );
  });
  it('uses the viewer zone by default', () => {
    expect(formatMeetingTime('2027-03-24T18:55:00Z')).toMatch(/^\d\d:\d\d$/);
  });
});

describe('opensInText', () => {
  const at = (iso: string) => opensInText(iso, now);
  it('is undefined once open', () => {
    expect(at('2027-03-24T18:40:00Z')).toBeUndefined();
    expect(at('2027-03-24T18:00:00Z')).toBeUndefined();
  });
  it('rounds up to whole minutes', () => {
    expect(at('2027-03-24T18:40:01Z')).toBe('in 1 min');
    expect(at('2027-03-24T18:52:00Z')).toBe('in 12 min');
    expect(at('2027-03-24T18:52:30Z')).toBe('in 13 min');
  });
  it('switches to hours', () => {
    expect(at('2027-03-24T19:40:00Z')).toBe('in 1 h');
    expect(at('2027-03-24T20:45:00Z')).toBe('in 2 h 5 min');
    expect(opensInText(new Date('2027-03-24T19:40:00Z'), now)).toBe('in 1 h');
  });
  it('honours label overrides', () => {
    expect(
      opensInText('2027-03-24T18:50:00Z', now, {
        ...meetingRoomLabels(),
        inMinutes: 'dans {minutes} min',
      }),
    ).toBe('dans 10 min');
  });
});

describe('meetingEntryModel', () => {
  const base = { now, timeZone: 'UTC', connection: idle };

  it('says Start when nobody is present, or the count is unknown', () => {
    for (const presentCount of [0, undefined]) {
      expect(meetingEntryModel({ ...base, presentCount })).toEqual({
        kind: 'start',
        label: 'Start',
        disabled: false,
        hidden: false,
      });
    }
  });
  it('says Join when someone is present', () => {
    expect(meetingEntryModel({ ...base, presentCount: 2 })).toMatchObject({
      kind: 'join',
      label: 'Join',
      disabled: false,
    });
  });
  it('is disabled with the opening time and countdown before opening', () => {
    expect(
      meetingEntryModel({
        ...base,
        presentCount: 2,
        opensAt: '2027-03-24T18:55:00Z',
      }),
    ).toEqual({
      kind: 'opens-later',
      label: 'Opens at 18:55',
      disabled: true,
      hidden: false,
      hint: 'in 15 min',
    });
  });
  it('is enabled once the opening time has passed', () => {
    expect(
      meetingEntryModel({
        ...base,
        opensAt: '2027-03-24T18:30:00Z',
      }).kind,
    ).toBe('start');
  });
  it('hides the button and shows the host refusal text', () => {
    expect(
      meetingEntryModel({
        ...base,
        refusal: 'This session is not available to you',
        opensAt: '2027-03-24T18:55:00Z',
      }),
    ).toEqual({
      kind: 'refused',
      label: '',
      disabled: true,
      hidden: true,
      hint: 'This session is not available to you',
    });
  });
  it('offers Try again after a failure', () => {
    expect(
      meetingEntryModel({
        ...base,
        connection: { status: 'failed', reason: 'network' },
      }),
    ).toMatchObject({ kind: 'retry', label: 'Try again', disabled: false });
  });
  it('rejoins after leaving', () => {
    expect(
      meetingEntryModel({
        ...base,
        presentCount: 3,
        connection: { status: 'left' },
      }).label,
    ).toBe('Join');
  });
  it('is hidden while in the room', () => {
    for (const status of ['joining', 'joined', 'reconnecting'] as const) {
      expect(
        meetingEntryModel({ ...base, connection: { status } }),
      ).toMatchObject({ kind: 'in-room', hidden: true });
    }
  });
  it('takes label overrides', () => {
    expect(
      meetingEntryModel({ ...base, labels: { start: 'Commencer' } }).label,
    ).toBe('Commencer');
  });
});

describe('meetingRecovery', () => {
  const cases: [MeetingMediaFailureReason, string, boolean][] = [
    [
      'permission-denied-camera',
      'Camera blocked — allow it in your browser settings, then Try again',
      false,
    ],
    [
      'permission-denied-microphone',
      'Microphone blocked — allow it in your browser settings, then Try again',
      false,
    ],
    ['no-camera', 'No camera found — join with audio only', true],
    [
      'no-microphone',
      'No microphone found — connect one, then Try again',
      false,
    ],
    ['room-full', 'This room is full', false],
    ['token-rejected', 'Your entry has expired. Try again', false],
    [
      'network',
      'Connection problem. Check your network, then Try again',
      false,
    ],
    ['entry-refused', "You can't enter right now", false],
  ];
  it.each(cases)('%s', (reason, message, audio) => {
    expect(meetingRecovery(reason)).toEqual({
      reason,
      message,
      offerAudioOnly: audio,
    });
  });
  it('prefers the host refusal text for entry-refused', () => {
    expect(meetingRecovery('entry-refused', {}, 'Top up to join').message).toBe(
      'Top up to join',
    );
  });
});

describe('meetingStatusLine', () => {
  const base = { now, timeZone: 'UTC', connection: idle };
  const line = (patch: object) => meetingStatusLine({ ...base, ...patch });

  it('describes the idle room', () => {
    expect(line({})).toBe('Nobody is here yet');
    expect(line({ presentCount: 1 })).toBe('1 person is here');
    expect(line({ presentCount: 4 })).toBe('4 people are here');
  });
  it('shows the opening before it opens', () => {
    expect(line({ opensAt: '2027-03-24T18:55:00Z' })).toBe(
      'Opens at 18:55 · in 15 min',
    );
    expect(line({ opensAt: '2027-03-24T18:00:00Z', presentCount: 1 })).toBe(
      '1 person is here',
    );
  });
  it('shows the refusal', () => {
    expect(line({ refusal: 'Not booked' })).toBe('Not booked');
  });
  it('covers every connection state', () => {
    expect(line({ connection: { status: 'joining' } })).toBe('Joining…');
    expect(line({ connection: { status: 'joined' } })).toBe(
      'Connected · you are the only one here',
    );
    expect(line({ connection: { status: 'joined' }, joinedCount: 3 })).toBe(
      'Connected · 3 people here',
    );
    expect(line({ connection: { status: 'reconnecting' } })).toBe(
      'Connection lost. Reconnecting…',
    );
    expect(line({ connection: { status: 'left' } })).toBe('You left the room');
    expect(
      line({ connection: { status: 'failed', reason: 'room-full' } }),
    ).toBe('This room is full');
  });
  it('lets a refusal show after leaving', () => {
    expect(line({ connection: { status: 'left' }, refusal: 'Closed' })).toBe(
      'Closed',
    );
  });
  it('does not change second to second', () => {
    const a = line({ opensAt: '2027-03-24T18:55:00Z' });
    const b = meetingStatusLine({
      ...base,
      now: new Date(now.getTime() + 20000),
      opensAt: '2027-03-24T18:55:00Z',
    });
    expect(b).toBe(a);
  });
});

describe('meetingTileLayout', () => {
  const people = [
    p('me', { isLocal: true, displayName: 'Ann Lee' }),
    p('b', { displayName: 'Bo' }),
    p('c', { displayName: 'Cy', isActiveSpeaker: true, audioOn: false }),
    p('d', { displayName: 'Di', videoOn: false }),
  ];

  it('is empty without people', () => {
    expect(meetingTileLayout({ participants: [] })).toEqual({
      large: undefined,
      strip: [],
      stripMode: 'side',
    });
  });
  it('puts the active speaker large, the rest in stable order', () => {
    const l = meetingTileLayout({ participants: people });
    expect(l.large?.alias).toBe('c');
    expect(l.strip.map((t) => t.alias)).toEqual(['me', 'b', 'd']);
  });
  it('prefers a pinned participant over the speaker', () => {
    const l = meetingTileLayout({ participants: people, pinnedAlias: 'd' });
    expect(l.large?.alias).toBe('d');
    expect(l.strip.map((t) => t.alias)).toEqual(['me', 'b', 'c']);
  });
  it('without a speaker shows the first other person, else you', () => {
    const quiet = people.map((x) => ({ ...x, isActiveSpeaker: false }));
    expect(meetingTileLayout({ participants: quiet }).large?.alias).toBe('b');
    expect(meetingTileLayout({ participants: [quiet[0]] }).large?.alias).toBe(
      'me',
    );
  });
  it('ignores an unknown pin', () => {
    expect(
      meetingTileLayout({ participants: people, pinnedAlias: 'zzz' }).large
        ?.alias,
    ).toBe('c');
  });
  it('labels your tile "You" and describes state in words', () => {
    const l = meetingTileLayout({ participants: people });
    const me = l.strip[0];
    expect(me).toMatchObject({ name: 'You', initials: 'AL', isLocal: true });
    expect(me.description).toBe('You');
    expect(l.large?.description).toBe('Cy, speaking, microphone off');
    expect(l.strip[2].description).toBe('Di, camera off');
  });
  it('translates the local label', () => {
    const l = meetingTileLayout({
      participants: [p('me', { isLocal: true })],
      labels: { you: 'Vous' },
    });
    expect(l.large?.name).toBe('Vous');
  });
  it('scrolls the strip at 390px and below, only', () => {
    const mode = (width?: number) =>
      meetingTileLayout({ participants: people, width }).stripMode;
    expect(mode(MEETING_NARROW_WIDTH)).toBe('scroll');
    expect(mode(320)).toBe('scroll');
    expect(mode(391)).toBe('side');
    expect(mode(undefined)).toBe('side');
  });
  it('makes initials from one name, two names and odd input', () => {
    const initials = (displayName: string) =>
      meetingTileLayout({ participants: [p('x', { displayName })] }).large
        ?.initials;
    expect(initials('ann')).toBe('A');
    expect(initials('ann marie lee')).toBe('AL');
    expect(initials('  ')).toBe('?');
    expect(initials('éva')).toBe('É');
  });
  it('lays out seven people: one large and six in the strip', () => {
    const seven = Array.from({ length: 7 }, (_, i) => p(`p${i}`));
    const l = meetingTileLayout({ participants: seven, width: 390 });
    expect(1 + l.strip.length).toBe(7);
  });
});
