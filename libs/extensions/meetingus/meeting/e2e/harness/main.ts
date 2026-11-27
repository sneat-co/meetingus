// The room with a recording-consent prompt, for the layout test: the
// library's own components, the fake media adapter and the fixtures (the
// testing entry's own `@sneat/extension-meetingus-ui` import is aliased to the same
// sources by vite.config.mts).
// Query: cs=<consent state> lang=en|de|ru ag=turn|topic (the agenda beside
// the call: a turn, or the backend's agenda-items golden with a running topic
// seen by the master) present=<n> pnames=<a,b> toolbar=1 dark=1
// notice=<the consent client's notice, e.g. changed or retrying>.
// rec=<recording state>: the call's recording state over cs's own (e.g. a
// "can't be shown" line while the call records: cs=mismatch&rec=recording).
// cs=none: no consent question (the plain room, for the room-state shots).
// walk=<steps>: a scripted walk for a manual look (see walk.ts).
// fill=1: the host gives the room the whole screen (fillScreen).
// col=<px>: the room in a column that wide, beside a sidebar (a desktop
// layout where the room is narrow but the window is not).
// join=hang: the fake's join() never settles (window.__joinWorks() lets the
// next join through); jt=<ms>: the room's joinTimeoutMs.
import '../../styles/meeting-room-theme.css';
import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import { walk } from './walk';
import {
  IMeetingAgendaView,
  IMeetingConsentState,
  IMeetingMediaParticipant,
  IMeetingRoomLabels,
  MeetingConsentNotice,
  MEETING_AGENDA_LABELS_DE,
  MEETING_AGENDA_LABELS_EN,
  MEETING_AGENDA_LABELS_RU,
  MEETING_CONSENT_LABELS_DE,
  MEETING_CONSENT_LABELS_EN,
  MEETING_CONSENT_LABELS_RU,
  MEETING_JOIN_TIMEOUT_MS,
  MEETING_MEDIA_ADAPTER_FACTORY,
  MEETING_ROOM_LABELS_EN,
  MEETING_ROOM_SHORT_LABELS_DE,
  MEETING_ROOM_SHORT_LABELS_RU,
  MeetingAgendaComponent,
  MeetingConsentComponent,
  MeetingRecordingStatusComponent,
  MeetingRoomComponent,
  meetingConsentRecording,
} from '../../src/lib/room';
import {
  FakeMeetingMediaAdapter,
  agendaAt,
  agendaView,
  consentDisclosure,
  consentRequest,
  runningAgenda,
} from '../../testing/src';
import itemsGolden from '../../src/lib/room/testdata/agenda-view-items-wire.json';

const q = new URLSearchParams(location.search);
const LANG = (q.get('lang') ?? 'en') as 'en' | 'de' | 'ru';
const dark = q.get('dark') === '1';
document.documentElement.lang = LANG;
document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
document.body.style.cssText =
  'margin:0;font-family:system-ui,sans-serif;' +
  (dark ? 'background:#121212;color:#eee' : 'background:#fff;color:#111');

// The words of the room that set the controls' and status line's width.
const ROOM: Record<string, Partial<IMeetingRoomLabels>> = {
  de: {
    ...MEETING_ROOM_SHORT_LABELS_DE,
    join: 'Beitreten',
    exit: 'Verlassen',
    mute: 'Stummschalten',
    unmute: 'Stummschaltung aufheben',
    stopVideo: 'Video beenden',
    startVideo: 'Video starten',
    settings: 'Einstellungen',
    connectedAlone: 'Verbunden · du bist allein hier',
    connected: (n: number) => `Verbunden · ${n} Personen hier`,
    recordingAsking: 'Aufnahme wird angefragt',
    recordingOn: 'Aufnahme',
  },
  ru: {
    ...MEETING_ROOM_SHORT_LABELS_RU,
    join: 'Присоединиться',
    exit: 'Выйти',
    mute: 'Выключить микрофон',
    unmute: 'Включить микрофон',
    stopVideo: 'Выключить видео',
    startVideo: 'Включить видео',
    settings: 'Настройки',
    connectedAlone: 'Подключено · вы здесь один',
    connected: (n: number) => `Подключено · людей в комнате: ${n}`,
    recordingAsking: 'Запрос на запись',
    recordingOn: 'Запись',
  },
};
const CL = {
  en: MEETING_CONSENT_LABELS_EN,
  de: MEETING_CONSENT_LABELS_DE,
  ru: MEETING_CONSENT_LABELS_RU,
}[LANG];
const AL = {
  en: MEETING_AGENDA_LABELS_EN,
  de: MEETING_AGENDA_LABELS_DE,
  ru: MEETING_AGENDA_LABELS_RU,
}[LANG];
const NAMES =
  LANG === 'ru'
    ? {
        A: 'Мария',
        B: 'Даниил',
        C: 'Сэм',
        D: 'Айко',
        E: 'Томас',
        'c-u1': 'Мария',
        'c-mentor1': 'Айко',
      }
    : {
        A: 'Maria',
        B: 'Daniel',
        C: 'Sam',
        D: 'Aiko',
        E: 'Tomás',
        'c-u1': 'Maria',
        'c-mentor1': 'Aiko',
      };

const FACTS = {
  company: 'Petamatic Limited',
  moderators: {
    en: 'CommittedMe moderators',
    de: 'CommittedMe-Moderatoren',
    ru: 'модераторы CommittedMe',
  }[LANG],
  privacyEmail: 'privacy@committedme.com',
  groupName: LANG === 'ru' ? 'Утренние строители' : 'Morning builders',
  approver: 'creator' as const,
  missedMembersCanWatch: false,
  oneToOne: false,
};
const req = (scope: 'series' | 'call', facts = {}, over = {}) => ({
  ...consentRequest(
    scope,
    consentDisclosure(LANG, { ...over, facts: { ...FACTS, ...facts } }),
  ),
  askedBy: LANG === 'ru' ? 'Мария' : 'Maria',
});
const series = req('series');
const CONSENT: Record<string, IMeetingConsentState> = {
  series: { request: series, mine: 'needed', recording: 'waiting' },
  single: { request: req('call'), mine: 'needed', recording: 'waiting' },
  series121: {
    request: req('series', { oneToOne: true }),
    mine: 'needed',
    recording: 'waiting',
  },
  single121: {
    request: req('call', { oneToOne: true }),
    mine: 'needed',
    recording: 'waiting',
  },
  recording: { request: series, mine: 'series', recording: 'recording' },
  no: { request: series, mine: 'no', recording: 'waiting' },
  change: { request: series, mine: 'series', recording: 'recording' },
  mismatch: {
    request: req('series', {}, { locale: LANG === 'en' ? 'fr' : 'en' }),
    mine: 'needed',
    recording: 'waiting',
  },
  facts: {
    request: req('series', { privacyEmail: '' }),
    mine: 'needed',
    recording: 'waiting',
  },
  // The client could not reproduce the server's disclosure hash.
  unverified: {
    request: { ...series, unverified: true },
    mine: 'needed',
    recording: 'waiting',
  },
  // A yes in force beside a request that cannot be shown: still withdrawable.
  yesunverified: {
    request: { ...series, unverified: true },
    mine: 'series',
    recording: 'recording',
  },
  // Joined while the others record: asked, told recording is on.
  askedrec: { request: series, mine: 'needed', recording: 'recording' },
  // Asked while recording is not known: capture may be on.
  askedunknown: { request: series, mine: 'needed', recording: 'unknown' },
  // Nothing shown yet and the service down: "Recording may be on" alone.
  unknownonly: { recording: 'unknown', canControlRecording: false },
  // Not known, seen by whoever controls recording: Stop, never Start.
  unknownhost: {
    request: series,
    mine: 'series',
    recording: 'unknown',
    canControlRecording: true,
  },
  // The server did not answer (or sent a value this app does not know).
  unknown: { request: series, mine: 'series', recording: 'unknown' },
  // A request that cannot be shown, in each recording state: the problem
  // line says "Recording stays off." only when recording is known off.
  unverifiedrec: {
    request: { ...series, unverified: true },
    mine: 'needed',
    recording: 'recording',
  },
  unverifiedunknown: {
    request: { ...series, unverified: true },
    mine: 'needed',
    recording: 'unknown',
  },
  mismatchrec: {
    request: req('series', {}, { locale: LANG === 'en' ? 'fr' : 'en' }),
    mine: 'needed',
    recording: 'recording',
  },
  mismatchunknown: {
    request: req('series', {}, { locale: LANG === 'en' ? 'fr' : 'en' }),
    mine: 'needed',
    recording: 'unknown',
  },
};

const fake = new FakeMeetingMediaAdapter();
fake.localDisplayName = 'Sam Hughes';
if (q.get('join') === 'hang') fake.joinGate = new Promise(() => undefined);
(window as unknown as { __joinWorks: () => void }).__joinWorks = () => {
  fake.joinGate = undefined;
};
fake.setDevices({
  cameras: [
    { id: 'c1', label: 'FaceTime HD Camera (Built-in)' },
    { id: 'c2', label: 'Logitech BRIO 4K Webcam' },
  ],
  microphones: [
    { id: 'm1', label: 'MacBook Pro Microphone' },
    { id: 'm2', label: 'AirPods Pro' },
  ],
  speakers: [
    { id: 's1', label: 'MacBook Pro Speakers' },
    { id: 's2', label: 'AirPods Pro' },
  ],
  selectedCameraId: 'c1',
  selectedMicrophoneId: 'm1',
  selectedSpeakerId: 's1',
});
const PEOPLE = [
  'Maria Kowalska',
  'Daniel O’Brien',
  'Aiko Tanaka',
  'Priya Raman',
  'Tomás Álvarez',
];
/** The call's people once joined: the viewer and n - 1 others. */
(window as unknown as { __setPeople: (n: number) => void }).__setPeople = (
  n,
) => {
  const others: IMeetingMediaParticipant[] = PEOPLE.slice(0, n - 1).map(
    (displayName, i) => ({
      alias: `r${i}`,
      displayName,
      isLocal: false,
      audioOn: true,
      videoOn: true,
      isActiveSpeaker: i === 0,
    }),
  );
  fake.setParticipants([
    {
      alias: 'local',
      displayName: fake.localDisplayName,
      isLocal: true,
      audioOn: true,
      videoOn: true,
      isActiveSpeaker: false,
    },
    ...others,
  ]);
};

const topicView = (
  itemsGolden as unknown as {
    skipApplied: { view: IMeetingAgendaView };
  }
).skipApplied.view;
const agenda =
  q.get('ag') === 'topic'
    ? topicView
    : q.get('ag') === 'turn'
      ? agendaView(
          runningAgenda(210, {
            master: 'A',
            expected: ['A', 'B', 'C', 'D', 'E'].map((id) => ({
              id,
              state: 'connected' as const,
            })),
          }),
          { early_end_propose: true },
          'C',
        )
      : undefined;

@Component({
  selector: 'harness-room',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    MeetingRoomComponent,
    MeetingConsentComponent,
    MeetingRecordingStatusComponent,
    MeetingAgendaComponent,
  ],
  providers: [{ provide: MEETING_MEDIA_ADAPTER_FACTORY, useValue: () => fake }],
  template: `
    @if (toolbar) {
      <header
        style="position:sticky;top:0;z-index:5;box-sizing:border-box;height:56px;display:flex;align-items:center;padding:0 16px;border-bottom:1px solid #c8c7cc;font-weight:600"
      >
        Morning builders · Daily stand-up
      </header>
    }
    <div
      style="padding:16px"
      [style.width.px]="col"
      [style.box-sizing]="col ? 'border-box' : null"
    >
      <sneat-meeting-room
        [fillScreen]="fill"
        [joinTimeoutMs]="joinTimeoutMs"
        [requestEntry]="entry"
        [presentCount]="present"
        [presentNames]="names"
        [recording]="recording()"
        [labels]="labels"
        timeZone="Europe/Dublin"
        hourCycle="h23"
        [recordingAction]="action()"
        (recordingPressed)="changing.set(true)"
        (entered)="inCall.set(true)"
      >
        @if (consent) {
          <sneat-meeting-consent
            roomConsent
            [state]="consent"
            [labels]="consentLabels"
            [inCall]="inCall()"
            [(changing)]="changing"
            [(deferred)]="deferred"
            timeZone="Europe/Dublin"
            [locale]="locale"
            [notice]="notice"
          />
        }
        @if (consent && consent.mine !== 'needed') {
          <sneat-meeting-recording-status
            [state]="consent"
            [labels]="consentLabels"
            (changeAnswer)="changing.set(true)"
          />
        }
        @if (agenda) {
          <sneat-meeting-agenda
            [view]="agenda"
            [labels]="agendaLabels"
            [names]="agendaNames"
            [now]="agendaNow"
            timeZone="Europe/Dublin"
            hourCycle="h23"
          />
        }
      </sneat-meeting-room>
    </div>
  `,
})
class HarnessRoomComponent {
  protected readonly toolbar = q.get('toolbar') === '1';
  protected readonly fill = q.get('fill') === '1';
  protected readonly joinTimeoutMs = q.has('jt')
    ? Number(q.get('jt'))
    : MEETING_JOIN_TIMEOUT_MS;
  protected readonly col = q.has('col') ? Number(q.get('col')) : null;
  protected readonly present = q.has('present')
    ? Number(q.get('present'))
    : undefined;
  protected readonly names = q.get('pnames')?.split(',');
  protected readonly labels: IMeetingRoomLabels = {
    ...MEETING_ROOM_LABELS_EN,
    ...ROOM[LANG],
  };
  protected readonly consent: IMeetingConsentState | undefined = ((
    c = CONSENT[q.get('cs') ?? 'series'],
  ) =>
    c && q.has('rec')
      ? { ...c, recording: q.get('rec') as IMeetingConsentState['recording'] }
      : c)();
  protected readonly consentLabels = CL;
  protected readonly notice = (q.get('notice') ?? undefined) as
    MeetingConsentNotice | undefined;
  protected readonly locale = LANG === 'en' ? 'en-GB' : LANG;
  protected readonly agenda = agenda;
  protected readonly agendaLabels = AL;
  protected readonly agendaNames = NAMES;
  protected readonly agendaNow = new Date(
    q.get('ag') === 'topic' ? topicView.timeline.serverNow : agendaAt(210),
  );
  protected readonly inCall = signal(false);
  protected readonly changing = signal(q.get('cs') === 'change');
  protected readonly deferred = signal(false);
  protected readonly recording = () =>
    this.consent ? meetingConsentRecording(this.consent, CL) : undefined;
  protected readonly action = () =>
    this.consent?.mine && this.consent.mine !== 'needed' ? CL.changeAnswer : '';
  protected readonly entry = () => Promise.resolve({ credential: 'harness' });
}

bootstrapApplication(HarnessRoomComponent).catch((e: unknown) =>
  console.error(e),
);
void walk(q.get('walk'));
