// How each ending of a call shows (dev and e2e only, never shipped): the
// REAL room with the REAL `DailyRoomAdapter`, over the in-memory daily-js
// fake (../../src/lib/room/fake-daily.test.ts), which sends exactly the
// errors real Daily sent in the qualification run. No network, no device:
// the tracks are a painted canvas and a silent tone.
// Query: explain=ended|removed|unknown|hang (the host's answer to "why did
// the call end?"; left out, the host has no `explainEnding`).
// enter=checking|too-many: the entry goes through `MeetingEntryFlow` over a
// fake `room_enter` that says `checking_devices` `checks` times (default 1,
// `retry` s each, default 1) before admitting, or refuses `too_many_devices`
// (with `devices` as the host's limit, if given). `checkms` sets the flow's
// `maxDeviceCheckMs` (default 90 s).
// rejoin=<ms>: the room's `rejoinWithinMs` (how long it brings a call the
// network took back by itself; default 3 min).
// From the page: `__join()` presses Join; `__end(name)` sends one of
// `DAILY_ERRORS` (displaced, ejected, roomDeleted, connectionLost, ...) to
// the call; `__interrupt()` says signalling was interrupted (Daily's own
// reconnecting); `__checks(n)` makes the next n `room_enter` answers
// `checking_devices` (a departed device slot not yet freed);
// `__nextJoin(name, times)` makes the next joins fail with one.
// walk=<steps>: a scripted walk for a manual look (see walk.ts).
// me=<name>: the host's name for you (as an app passes the account name
// through `participantName`); left out, its only name for you is "You".
import '../../styles/meeting-room-theme.css';
import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import { walk } from './walk';
import { DailyRoomAdapter } from '@sneat/extension-meetingus-ui/daily';
import {
  IMeetingRoomEnterResponse,
  IMeetingRoomEntry,
  MEETING_ENTRY_LABELS_EN,
  MEETING_MEDIA_ADAPTER_FACTORY,
  MEETING_REJOIN_WITHIN_MS,
  MEETING_ROOM_LABELS_EN,
  MeetingEndingExplanation,
  MeetingEntryFlow,
  MeetingEntryWaitComponent,
  MeetingRoomComponent,
} from '../../src/lib/room';
import {
  DailyErrorName,
  FakeDaily,
  FakeTrack,
  IRemote,
} from '../../src/lib/room/fake-daily.test';

const q = new URLSearchParams(location.search);
document.body.style.cssText =
  'margin:0;font-family:system-ui,sans-serif;background:#fff;color:#111';

const COLOURS = ['#2f5d8a', '#7a4b8f', '#3d7a55', '#8a5a2f'];
let painted = 0;

/**
 * A live video track: a calm colour with the person's initials, or for your
 * own camera (`name` empty) a plain disc, as text in a mirrored self-view
 * reads backwards and would look like a defect in the screenshots.
 */
function canvasTrack(name: string): MediaStreamTrack {
  const c = document.createElement('canvas');
  c.width = 640;
  c.height = 360;
  const g = c.getContext('2d') as CanvasRenderingContext2D;
  const colour = COLOURS[painted++ % COLOURS.length];
  const paint = () => {
    g.fillStyle = colour;
    g.fillRect(0, 0, c.width, c.height);
    g.fillStyle = 'rgba(255,255,255,.85)';
    g.font = '600 96px system-ui,sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    if (name) g.fillText(name, c.width / 2, c.height / 2);
    else {
      g.beginPath();
      g.arc(c.width / 2, c.height / 2, 90, 0, 2 * Math.PI);
      g.fill();
    }
  };
  paint();
  setInterval(paint, 500);
  return c.captureStream(4).getVideoTracks()[0];
}

let audio: AudioContext | undefined;

/** A silent live audio track. */
function silentTrack(): MediaStreamTrack {
  audio ??= new AudioContext();
  const dest = audio.createMediaStreamDestination();
  const gain = audio.createGain();
  gain.gain.value = 0;
  const osc = audio.createOscillator();
  osc.connect(gain).connect(dest);
  osc.start();
  return dest.stream.getAudioTracks()[0];
}

const daily = new FakeDaily();
daily.makeTrack = (kind, remote?: IRemote) =>
  (kind === 'video'
    ? canvasTrack(remote ? initials(remote.user_name ?? '') : '')
    : silentTrack()) as unknown as FakeTrack;
daily.waiting = [
  { session_id: 'r1', user_id: 'r1', user_name: 'Maria Kowalska' },
  { session_id: 'r2', user_id: 'r2', user_name: 'Daniel O’Brien' },
];

function initials(name: string): string {
  return name
    .split(/\s+/)
    .map((w) => w[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();
}

const me = q.get('me') ?? '';
const explain = q.get('explain') as MeetingEndingExplanation | 'hang' | null;
const enter = q.get('enter');

/** A fake `room_enter`: the server's answers, word for word (sneat-work PR 83). */
let checks = Number(q.get('checks') ?? 1);

function fakeRoomEnter(): (body: {
  requestID: string;
}) => Promise<IMeetingRoomEnterResponse> {
  const retryAfter = Number(q.get('retry') ?? 1);
  let n = 0;
  return async (body) => {
    w.__events.push(`room_enter:${body.requestID}`);
    if (enter === 'too-many') {
      return {
        outcome: 'refused',
        attempt: 'refused_policy',
        reason: 'too_many_devices',
        class: 'policy',
      };
    }
    if (checks-- > 0) {
      return {
        outcome: 'refused',
        attempt: 'refused_retry',
        reason: 'checking_devices',
        class: 'retry',
        retryAfter,
      };
    }
    return {
      outcome: 'admitted',
      token: `harness-token-${++n}`,
      roomURL: 'https://example.daily.co/grpt-harness',
    };
  };
}

const w = window as unknown as {
  __join: () => void;
  __end: (name: DailyErrorName) => void;
  __interrupt: () => void;
  __checks: (n: number) => void;
  __nextJoin: (name: DailyErrorName, times?: number) => void;
  __events: string[];
};
w.__events = [];
w.__join = () =>
  document.querySelector<HTMLElement>('[data-testid="entry"]')?.click();
w.__end = (name) => daily.call.dailyError(name);
w.__interrupt = () => daily.call.network('signaling', 'interrupted');
w.__checks = (n) => (checks = n);
// The next `times` call objects' joins fail with `name` (the room retries
// an expired entry once, silently, with a fresh one).
let failing: { name: DailyErrorName; left: number } | undefined;
const make = daily.createCallObject.bind(daily);
daily.createCallObject = (o) => {
  if (failing && failing.left-- > 0) daily.nextJoin = { daily: failing.name };
  return make(o);
};
w.__nextJoin = (name, times = 1) => (failing = { name, left: times });

@Component({
  selector: 'harness-endings',
  imports: [MeetingRoomComponent, MeetingEntryWaitComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [
    {
      provide: MEETING_MEDIA_ADAPTER_FACTORY,
      useValue: () =>
        new DailyRoomAdapter({
          load: async () => daily,
          logger: { logError: () => undefined },
          participantName: (p) =>
            p.providerName || (p.isLocal ? me || 'You' : ''),
        }),
    },
  ],
  template: `
    <div style="padding:16px">
      <sneat-meeting-room
        [labels]="labels"
        [requestEntry]="flow?.request ?? requestEntry"
        [entryTimeoutMs]="flow?.entryTimeoutMs ?? 20000"
        [presentCount]="2"
        [presentNames]="['Maria', 'Daniel']"
        [explainEnding]="explainEnding"
        [rejoinWithinMs]="rejoinWithinMs"
        (entered)="w.__events.push('entered')"
        (exited)="w.__events.push('exited:' + $event.cause)"
        (failed)="w.__events.push('failed:' + $event.reason)"
      >
        @if (flow) {
          <sneat-meeting-entry-wait
            roomPrejoin
            [state]="flow.state()"
            [labels]="entryLabels"
          />
        }
      </sneat-meeting-room>
    </div>
  `,
})
class EndingsComponent {
  protected readonly labels = MEETING_ROOM_LABELS_EN;
  protected readonly w = w;
  protected readonly entryLabels = MEETING_ENTRY_LABELS_EN;
  protected readonly rejoinWithinMs = q.has('rejoin')
    ? Number(q.get('rejoin'))
    : MEETING_REJOIN_WITHIN_MS;
  protected readonly flow = enter
    ? new MeetingEntryFlow({
        send: fakeRoomEnter(),
        labels: MEETING_ENTRY_LABELS_EN,
        maxDevices: q.has('devices') ? Number(q.get('devices')) : undefined,
        maxDeviceCheckMs: q.has('checkms')
          ? Number(q.get('checkms'))
          : undefined,
        random: () => 0.5,
      })
    : undefined;
  private readonly entries = signal(0);
  protected readonly requestEntry = async (): Promise<IMeetingRoomEntry> => {
    this.entries.update((n) => n + 1);
    return {
      credential: `harness-token-${this.entries()}`,
      roomUrl: 'https://example.daily.co/grpt-harness',
    };
  };
  protected readonly explainEnding = explain
    ? (): Promise<MeetingEndingExplanation> =>
        explain === 'hang'
          ? new Promise<never>(() => undefined)
          : Promise.resolve(explain)
    : undefined;
}

bootstrapApplication(EndingsComponent).catch((e: unknown) => console.error(e));
void walk(q.get('walk'));
