// Video required, slice 1 (dev and e2e only, never shipped): the REAL room
// with the REAL `DailyRoomAdapter` over the in-memory daily-js fake
// (../../src/lib/room/fake-daily.test.ts). No network, no device: the tracks
// are a painted canvas and a silent tone.
// Query: kind=one-to-one (default a group call), required=0 (default 1),
// camera=denied|missing (the camera as the browser has it), rec=1 (the call
// is being recorded, with "Change my answer"), fill=1 (the host gives the
// room the whole screen: fillScreen).
// From the page: `__camera(script)` sets the camera as the browser has it;
// `__loseCamera()` withdraws its permission in the call; `__holdCamera()`
// makes the next camera start send nothing (it stays starting).
import '../../styles/meeting-room-theme.css';
import { ChangeDetectionStrategy, Component } from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import { DailyRoomAdapter } from '@sneat/extension-meetingus-ui/daily';
import {
  IMeetingRoomEntry,
  MEETING_MEDIA_ADAPTER_FACTORY,
  MEETING_ROOM_LABELS_EN,
  MeetingCallKind,
  MeetingRoomComponent,
} from '../../src/lib/room';
import {
  DeviceScript,
  FakeDaily,
  FakeTrack,
  IRemote,
} from '../../src/lib/room/fake-daily.test';

const q = new URLSearchParams(location.search);
document.body.style.cssText =
  'margin:0;font-family:system-ui,sans-serif;background:#fff;color:#111';

const COLOURS = ['#2f5d8a', '#7a4b8f', '#3d7a55', '#8a5a2f'];
let painted = 0;

/** A live video track: a calm colour with the person's initials. */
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
    g.fillText(name, c.width / 2, c.height / 2);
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
    ? canvasTrack(initials(remote?.user_name ?? 'Sam Hughes'))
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

const oneToOne = q.get('kind') === 'one-to-one';
daily.waiting = oneToOne
  ? [{ session_id: 'r1', user_id: 'r1', user_name: 'Maria Kowalska' }]
  : daily.waiting;
daily.camera = (q.get('camera') as DeviceScript | null) ?? 'ok';

interface ILocalLike {
  local: {
    video?: { stop(): void };
    videoOn: boolean;
    videoBlocked?: object;
  };
  emitLocalUpdated(): void;
  setLocalVideo(on: boolean): unknown;
}
const call = () => daily.call as unknown as ILocalLike;
const w = window as unknown as {
  __camera: (script: DeviceScript) => void;
  __loseCamera: () => void;
  __holdCamera: () => void;
};
w.__camera = (script) => (daily.camera = script);
w.__loseCamera = () => {
  const c = call();
  daily.camera = 'denied';
  c.local.video?.stop();
  c.local.video = undefined;
  c.local.videoOn = false;
  c.local.videoBlocked = { byPermissions: true };
  c.emitLocalUpdated();
};
w.__holdCamera = () => {
  const c = call();
  const original = c.setLocalVideo.bind(c);
  c.setLocalVideo = (on: boolean) => {
    if (!on) return original(on);
    c.setLocalVideo = original;
    return c;
  };
};

@Component({
  selector: 'harness-video-required',
  imports: [MeetingRoomComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [
    {
      provide: MEETING_MEDIA_ADAPTER_FACTORY,
      useValue: () =>
        new DailyRoomAdapter({
          load: async () => daily,
          logger: { logError: () => undefined },
          participantName: (p) => p.providerName || 'You',
        }),
    },
  ],
  template: `
    <div style="padding:16px">
      <sneat-meeting-room
        [labels]="labels"
        [requestEntry]="requestEntry"
        [presentCount]="oneToOne ? 1 : 2"
        [presentNames]="oneToOne ? ['Maria'] : ['Maria', 'Daniel']"
        [videoRequired]="required"
        [callKind]="kind"
        [fillScreen]="fill"
        [allowAudioOnly]="oneToOne"
        [recording]="recording"
        [recordingAction]="recording ? 'Change my answer' : ''"
      >
        <p roomClock style="margin:8px 0;text-align:center" data-testid="clock">
          Call time left 24:10
        </p>
        <section style="padding:12px" data-testid="agenda">
          <h3 style="margin:0 0 8px">Agenda</h3>
          <p style="margin:0">Maria's turn · 3 min left</p>
        </section>
      </sneat-meeting-room>
    </div>
  `,
})
class VideoRequiredComponent {
  protected readonly labels = MEETING_ROOM_LABELS_EN;
  protected readonly oneToOne = oneToOne;
  protected readonly kind: MeetingCallKind = oneToOne ? 'one-to-one' : 'group';
  protected readonly required = q.get('required') !== '0';
  protected readonly fill = q.get('fill') === '1';
  protected readonly recording =
    q.get('rec') === '1' ? { state: 'recording' as const } : undefined;
  private entries = 0;
  protected readonly requestEntry = async (): Promise<IMeetingRoomEntry> => ({
    credential: `harness-token-${++this.entries}`,
    roomUrl: 'https://example.daily.co/grpt-harness',
    videoRequired: this.required,
  });
}

bootstrapApplication(VideoRequiredComponent).catch((e: unknown) =>
  console.error(e),
);
