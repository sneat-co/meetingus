// The setup check before joining (dev and e2e only, never shipped): the
// REAL room over the fake media adapter, whose preview is a painted
// silhouette and whose microphone level is scripted. No device is touched.
// Query: opens=<minutes> (the room opens that many minutes from now: the
// check during the countdown), lang=en|de|ru, check=0 (setupCheck off),
// one=1 (one device of each kind).
// From the page: `__speak(ms)` makes the level move like a voice for that
// long; `__level(x)` sets it (0 to 1).
import '../../styles/meeting-room-theme.css';
import { ChangeDetectionStrategy, Component } from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import {
  IMeetingRoomLabels,
  MEETING_MEDIA_ADAPTER_FACTORY,
  MEETING_ROOM_CHECK_LABELS_DE,
  MEETING_ROOM_CHECK_LABELS_RU,
  MEETING_ROOM_LABELS_EN,
  MeetingRoomComponent,
} from '../../src/lib/room';
import { FakeMeetingMediaAdapter } from '../../testing/src';

const q = new URLSearchParams(location.search);
const LANG = (q.get('lang') ?? 'en') as 'en' | 'de' | 'ru';
document.documentElement.lang = LANG;
document.body.style.cssText =
  'margin:0;font-family:system-ui,sans-serif;background:#fff;color:#111';

const fake = new FakeMeetingMediaAdapter();
fake.localDisplayName = 'Sam Hughes';
fake.setDevices(
  q.get('one') === '1'
    ? {
        cameras: [{ id: 'c1', label: 'FaceTime HD Camera (Built-in)' }],
        microphones: [{ id: 'm1', label: 'MacBook Pro Microphone' }],
        speakers: [{ id: 's1', label: 'MacBook Pro Speakers' }],
        selectedCameraId: 'c1',
        selectedMicrophoneId: 'm1',
        selectedSpeakerId: 's1',
      }
    : {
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
      },
);

const w = window as unknown as {
  __speak: (ms: number) => Promise<void>;
  __level: (x: number) => void;
};
w.__level = (x) => fake.setMicLevel(x);
/** Syllables and pauses, like a voice saying "Hello, can you hear me?". */
w.__speak = (ms) =>
  new Promise<void>((done) => {
    const start = performance.now();
    const step = () => {
      const t = performance.now() - start;
      if (t >= ms) {
        fake.setMicLevel(0);
        return done();
      }
      const syllable = Math.max(0, Math.sin(t / 95)) ** 2;
      const phrase = Math.sin(t / 700) > -0.6 ? 1 : 0.05;
      fake.setMicLevel(0.02 + 0.32 * syllable * phrase);
      setTimeout(step, 60);
    };
    step();
  });

const ROOM: Record<string, Partial<IMeetingRoomLabels>> = {
  en: {},
  de: {
    lang: 'de',
    join: 'Beitreten',
    camera: 'Kamera',
    microphone: 'Mikrofon',
    speakers: 'Lautsprecher',
    ...MEETING_ROOM_CHECK_LABELS_DE,
  },
  ru: {
    lang: 'ru',
    join: 'Присоединиться',
    camera: 'Камера',
    microphone: 'Микрофон',
    speakers: 'Динамики',
    ...MEETING_ROOM_CHECK_LABELS_RU,
  },
};

@Component({
  selector: 'harness-check',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MeetingRoomComponent],
  providers: [{ provide: MEETING_MEDIA_ADAPTER_FACTORY, useValue: () => fake }],
  template: `
    <div style="padding:16px;max-width:1100px;margin:0 auto">
      <sneat-meeting-room
        [requestEntry]="entry"
        [labels]="labels"
        [presentCount]="2"
        [presentNames]="['Maria', 'Daniel']"
        [opensAt]="opensAt"
        [setupCheck]="check"
        timeZone="Europe/Dublin"
        hourCycle="h23"
      />
    </div>
  `,
})
class HarnessCheckComponent {
  protected readonly labels: IMeetingRoomLabels = {
    ...MEETING_ROOM_LABELS_EN,
    ...ROOM[LANG],
  };
  protected readonly check = q.get('check') !== '0';
  protected readonly opensAt = q.has('opens')
    ? new Date(Date.now() + Number(q.get('opens')) * 60000)
    : undefined;
  protected readonly entry = () => Promise.resolve({ credential: 'harness' });
}

bootstrapApplication(HarnessCheckComponent).catch((e: unknown) =>
  console.error(e),
);
