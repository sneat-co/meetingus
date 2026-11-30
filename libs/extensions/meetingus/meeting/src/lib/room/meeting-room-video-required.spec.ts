import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FakeMeetingMediaAdapter } from '@sneat/extension-meetingus-ui/testing';
import {
  IMeetingMediaParticipant,
  MEETING_MEDIA_ADAPTER_FACTORY,
  MeetingMediaFailureReason,
} from './meeting-media-adapter';
import { IMeetingRecording, MEETING_ROOM_LABELS_EN } from './meeting-room-view';
import {
  IMeetingRoomEntry,
  MEETING_BACK_IN_CALL_MS,
  MEETING_CAMERA_ALLOWANCE_MS,
  MEETING_CAMERA_START_TIMEOUT_MS,
  MeetingCallKind,
  MeetingRoomComponent,
} from './meeting-room.component';

// Video required, slice 1 (commitius spec reusable-group-video-room,
// REQ:video-required and REQ:video-cut-off): one block per acceptance
// criterion, named after its AC ID.

const L = MEETING_ROOM_LABELS_EN;
const LINE = 'This group meets with cameras on.';
const NOTE =
  "You won't see, hear or talk to the group until your camera is on. Your microphone stays off until you unmute.";
const CUT_OFF =
  "Your camera is off, so you can't see, hear or talk to the group. Turn it on to come back.";
const BACK = "You're in. Your microphone is off — unmute when you're ready.";

@Component({
  imports: [MeetingRoomComponent],
  template: `
    @for (d of devices; track d) {
      <sneat-meeting-room
        [attr.data-device]="d"
        [requestEntry]="requestEntry"
        [labels]="labels"
        [presentCount]="2"
        [presentNames]="presentNames()"
        [videoRequired]="videoRequired()"
        [callKind]="callKind()"
        [viewOnly]="viewOnly()"
        [statusNote]="statusNote()"
        [allowAudioOnly]="allowAudioOnly()"
        [startCameraOn]="d === 'phone' ? false : startCameraOn()"
        [recording]="recording()"
        [recordingAction]="recordingAction()"
      >
        <p class="agenda">Maria's turn</p>
        <p roomClock class="clock">12:00 left</p>
        <div roomConsent class="consent-prompt">Change my recording answer</div>
      </sneat-meeting-room>
    }
  `,
})
class HostComponent {
  devices: string[] = ['laptop'];
  readonly labels = L;
  readonly presentNames = signal<string[] | undefined>(undefined);
  readonly videoRequired = signal(true);
  readonly callKind = signal<MeetingCallKind | undefined>('group');
  readonly viewOnly = signal(false);
  readonly statusNote = signal<string | undefined>(undefined);
  readonly allowAudioOnly = signal(false);
  readonly startCameraOn = signal(true);
  readonly recording = signal<IMeetingRecording | undefined>(undefined);
  readonly recordingAction = signal('');
  entryCalls = 0;
  /** The admission decision's value; undefined: the entry carries none. */
  admitted: boolean | undefined = true;
  /** Runs while the entry is asked for: the role may change meanwhile. */
  onEntry?: () => Promise<void> | void;
  readonly requestEntry = async (): Promise<IMeetingRoomEntry> => {
    this.entryCalls++;
    await this.onEntry?.();
    return {
      credential: 'SECRET',
      roomRef: 'room-1',
      ...(this.admitted === undefined ? {} : { videoRequired: this.admitted }),
    };
  };
}

const remote = (alias: string, name: string): IMeetingMediaParticipant => ({
  alias,
  displayName: name,
  isLocal: false,
  audioOn: true,
  videoOn: true,
  isActiveSpeaker: false,
});

describe('MeetingRoomComponent: video required', () => {
  let adapters: FakeMeetingMediaAdapter[];
  let adapter: FakeMeetingMediaAdapter;
  let fixture: ComponentFixture<HostComponent>;
  let host: HostComponent;
  let el: HTMLElement;
  let online = true;

  const setup = (configure: (h: HostComponent) => void = () => undefined) => {
    adapters = [];
    TestBed.configureTestingModule({
      providers: [
        {
          provide: MEETING_MEDIA_ADAPTER_FACTORY,
          useValue: () => {
            const a = new FakeMeetingMediaAdapter();
            a.remoteParticipants = [remote('m', 'Maria')];
            adapters.push(a);
            return a;
          },
        },
      ],
    });
    fixture = TestBed.createComponent(HostComponent);
    host = fixture.componentInstance;
    configure(host);
    el = fixture.nativeElement as HTMLElement;
    fixture.detectChanges();
    adapter = adapters[0];
  };

  /** Lets timers, promises and effects run. */
  const tick = async (ms = 0) => {
    for (let i = 0; i < 4; i++) {
      await vi.advanceTimersByTimeAsync(i === 0 ? ms : 0);
      fixture.detectChanges();
    }
  };
  const room = (device = 'laptop') =>
    el.querySelector(
      `sneat-meeting-room[data-device="${device}"]`,
    ) as HTMLElement;
  const q = <T extends HTMLElement = HTMLElement>(
    sel: string,
    device?: string,
  ) => room(device).querySelector(sel) as T | null;
  const text = (sel: string, device?: string) =>
    q(sel, device)?.textContent?.replace(/\s+/g, ' ').trim();
  const press = async (testId: string, device?: string) => {
    q(`[data-testid="${testId}"]`, device)?.click();
    await tick();
  };
  const buttons = (device?: string) =>
    Array.from(
      room(device).querySelectorAll(
        '[data-testid="invite"] sneat-meeting-room-actions button, .ended sneat-meeting-room-actions button',
      ),
    ).map((b) => b.textContent?.trim());
  const controls = (device?: string) =>
    Array.from(
      room(device).querySelectorAll('sneat-meeting-room-controls > button'),
    ).map((b) => b.getAttribute('data-testid'));
  const isCutOff = (device?: string) => !!q('[data-testid="cut-off"]', device);
  const checkCamera = async (failure: MeetingMediaFailureReason) => {
    if (failure === 'timeout') {
      adapter.holdNextPreview();
      await press('preview-toggle');
      await tick(20000);
    } else {
      adapter.failNextPreviewWith(failure);
      await press('preview-toggle');
      await tick();
    }
  };
  /** Joined, camera and microphone on. */
  const inCall = async (device?: string) => {
    await press('entry', device);
    expect(room(device).getAttribute('data-state')).toBe('joined');
  };

  beforeEach(() => {
    online = true;
    vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => online);
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
  });

  describe('AC video-required-entry', () => {
    it('a viewer in a video-required group call is never asked for a camera nor cut off', async () => {
      setup((h) => {
        h.viewOnly.set(true);
        h.admitted = true;
      });
      await tick();
      expect(text('[data-testid="video-required-line"]')).toBeUndefined();
      await press('entry');
      expect(room().getAttribute('data-state')).toBe('joined');
      expect(adapter.joinRequests[0]).toMatchObject({
        startCameraOn: false,
        viewOnly: true,
      });
      await tick(MEETING_CAMERA_ALLOWANCE_MS * 2);
      expect(isCutOff()).toBe(false);
      expect(adapter.receiving()).toBe(true);
    });

    it('a participant who becomes a viewer mid-call is let back in and offered no camera', async () => {
      setup();
      await inCall();
      await press('camera-toggle');
      expect(isCutOff()).toBe(true);
      expect(adapter.receiving()).toBe(false);
      host.viewOnly.set(true);
      await tick(MEETING_CAMERA_ALLOWANCE_MS * 2);
      expect(isCutOff()).toBe(false);
      expect(adapter.receiving()).toBe(true);
      expect(q('[data-testid="turn-camera-on"]')).toBeNull();
      expect(adapter.cameraOn()).toBe(false);
    });

    it('a camera or microphone that comes on after the switch to viewer goes off again', async () => {
      setup();
      await inCall();
      host.viewOnly.set(true);
      await tick();
      // A request made before the switch lands now.
      adapter.setCameraOn(true);
      adapter.setMicOn(true);
      await tick();
      expect(adapter.cameraOn()).toBe(false);
      expect(adapter.micOn()).toBe(false);
    });

    it('a camera start in flight when the participant becomes a viewer never comes on', async () => {
      setup();
      await inCall();
      await press('camera-toggle');
      expect(isCutOff()).toBe(true);
      adapter.holdNextCameraStart();
      await press('turn-camera-on');
      host.viewOnly.set(true);
      await tick();
      adapter.resumeCamera();
      await tick(MEETING_CAMERA_ALLOWANCE_MS * 2);
      expect(adapter.cameraOn()).toBe(false);
      expect(adapter.micOn()).toBe(false);
      expect(isCutOff()).toBe(false);
    });

    it("a viewer at the press who joins as a participant has the call's requirement", async () => {
      setup((h) => {
        h.viewOnly.set(true);
        h.admitted = undefined;
        // The role resolves while the entry is asked for.
        h.onEntry = () => {
          h.viewOnly.set(false);
          return new Promise((r) => setTimeout(r, 100));
        };
      });
      await tick();
      await press('entry');
      await tick(200);
      expect(room().getAttribute('data-state')).toBe('joined');
      expect(adapter.joinRequests[0].viewOnly).not.toBe(true);
      await press('camera-toggle');
      await tick(1000);
      expect(isCutOff()).toBe(true);
      expect(adapter.receiving()).toBe(false);
    });

    it('AC video-required-entry: X (videoRequired false) behaves exactly as today; P with a blocked camera is offered "Join without camera" and never cut off', async () => {
      setup((h) => {
        h.videoRequired.set(false);
        h.allowAudioOnly.set(true);
        h.admitted = undefined;
      });
      await tick();
      expect(text('[data-testid="video-required-line"]')).toBeUndefined();
      await checkCamera('permission-denied-camera');
      expect(text('[data-testid="preview-problem"]')).toBe(L.cameraBlocked);
      expect(buttons()).toEqual([
        'Join without camera',
        'Join',
        'Check camera',
      ]);
      await press('audio-only');
      expect(adapter.joinRequests[0]).toMatchObject({
        startCameraOn: false,
        startMicOn: true,
        selfLabel: 'You',
      });
      await tick(MEETING_CAMERA_ALLOWANCE_MS * 2);
      expect(isCutOff()).toBe(false);
      expect(controls()).toContain('mic-toggle');
      expect(adapter.receiving()).toBe(true);
    });

    it('AC video-required-entry: W, whose page said true for X, is never cut off there, even after pressing Join anyway', async () => {
      setup((h) => {
        h.videoRequired.set(true);
        h.admitted = false;
      });
      await tick();
      await checkCamera('permission-denied-camera');
      expect(buttons()[0]).toBe('Join anyway');
      await press('audio-only');
      expect(room().getAttribute('data-state')).toBe('joined');
      await tick(MEETING_CAMERA_ALLOWANCE_MS * 2);
      expect(isCutOff()).toBe(false);
      expect(controls()).toEqual(['mic-toggle', 'camera-toggle', 'exit']);
      expect(adapter.receiving()).toBe(true);
      // The admission said false: what the next screens show follows it.
      await press('exit');
      expect(text('[data-testid="video-required-line"]')).toBeUndefined();
    });

    it('AC video-required-entry: O sees "This group meets with cameras on.", joins with the camera on, is never cut off and never sees the microphone note', async () => {
      setup();
      await tick();
      expect(text('[data-testid="video-required-line"]')).toBe(LINE);
      expect(text('[data-testid="video-required-detail"]')).toBeUndefined();
      expect(room().textContent).not.toContain('Your microphone stays off');
      await inCall();
      expect(adapter.joinRequests[0]).toMatchObject({
        startCameraOn: true,
        startMicOn: true,
        selfLabel: 'You',
      });
      await tick(MEETING_CAMERA_ALLOWANCE_MS * 3);
      expect(isCutOff()).toBe(false);
      expect(room().textContent).not.toContain('Your microphone stays off');
      expect(adapter.micOn()).toBe(true);
    });

    for (const [failure, words, keepsJoin] of [
      [
        'permission-denied-camera',
        "Your camera is blocked. Allow it in your browser's site settings, then check again.",
        true,
      ],
      ['no-camera', 'No camera was found.', false],
      ['timeout', 'The camera did not start.', true],
    ] as const) {
      it(`AC video-required-entry: P (${failure}) sees the line, "${words}", Check camera again and Join anyway with its note, whatever allowAudioOnly says, and Join anyway enters cut off with camera off recorded`, async () => {
        setup((h) => h.allowAudioOnly.set(false));
        await tick();
        await checkCamera(failure);
        expect(text('[data-testid="video-required-line"]')).toBe(LINE);
        expect(text('[data-testid="video-required-detail"]')).toBe(words);
        expect(q('[data-testid="preview-problem"]')).toBeNull();
        expect(buttons()).toEqual(
          keepsJoin
            ? ['Join anyway', 'Join', 'Check camera again']
            : ['Join anyway', 'Check camera again'],
        );
        expect(
          text('[data-testid="audio-only"] + [data-testid="button-note"]'),
        ).toBe(NOTE);
        await press('audio-only');
        expect(adapter.joinRequests[0]).toMatchObject({
          startCameraOn: false,
          startMicOn: false,
          selfLabel: 'You',
        });
        expect(isCutOff()).toBe(true);
        expect(adapter.receiving()).toBe(false);
        // Recorded: the next entry starts with the camera off too.
        await press('exit');
        expect(text('[data-testid="video-required-detail"]')).toBe(
          "You'll join with your camera off.",
        );
      });
    }

    it('AC video-required-entry: Q, after Stop video and Exit, sees "You\'ll join with your camera off." and the note beside Rejoin, and Rejoin is cut off with the camera still off', async () => {
      setup();
      await inCall();
      await press('camera-toggle');
      expect(isCutOff()).toBe(true);
      await press('exit');
      expect(room().getAttribute('data-view')).toBe('ended');
      expect(text('[data-testid="video-required-line"]')).toBe(LINE);
      expect(text('[data-testid="video-required-detail"]')).toBe(
        "You'll join with your camera off.",
      );
      expect(buttons()).toEqual(['Back to session', 'Rejoin']);
      expect(text('.ended .with-note')).toBe(`Rejoin ${NOTE}`);
      await press('entry');
      expect(adapter.joinRequests[1]).toMatchObject({
        startCameraOn: false,
        startMicOn: false,
        selfLabel: 'You',
      });
      expect(isCutOff()).toBe(true);
      expect(adapter.cameraOn()).toBe(false);
    });

    it("AC video-required-entry: the host's startCameraOn false shows the notice on the invitation before Join", async () => {
      setup((h) => h.startCameraOn.set(false));
      await tick();
      expect(text('[data-testid="video-required-detail"]')).toBe(
        "You'll join with your camera off.",
      );
      expect(text('[data-testid="button-note"]')).toBe(NOTE);
    });

    it('AC video-required-entry: Z, whose page said false before true was fixed, sees the line with Join after pressing Join, and is placed in the call, camera on, only after pressing it', async () => {
      setup((h) => {
        h.videoRequired.set(false);
        h.admitted = true;
      });
      await tick();
      expect(text('[data-testid="video-required-line"]')).toBeUndefined();
      await press('entry');
      expect(adapter.joinRequests.length).toBe(0);
      expect(room().getAttribute('data-view')).toBe('invite');
      expect(text('[data-testid="video-required-line"]')).toBe(LINE);
      expect(buttons()[0]).toBe('Join');
      await press('entry');
      // The admitted entry is used as it is: no second admission.
      expect(host.entryCalls).toBe(1);
      expect(adapter.joinRequests.length).toBe(1);
      expect(adapter.joinRequests[0].startCameraOn).toBe(true);
      expect(room().getAttribute('data-state')).toBe('joined');
    });

    it("Z's held participant entry is not used once Z becomes a viewer: a viewer's is asked for", async () => {
      setup((h) => {
        h.videoRequired.set(false);
        h.admitted = true;
      });
      await press('entry');
      expect(host.entryCalls).toBe(1);
      expect(adapter.joinRequests.length).toBe(0);
      host.viewOnly.set(true);
      await tick();
      await press('entry');
      expect(host.entryCalls).toBe(2);
      expect(adapter.joinRequests[0]).toMatchObject({ viewOnly: true });
    });

    it("AC video-required-entry: Z's held entry is asked for again only when it expired meanwhile", async () => {
      setup((h) => {
        h.videoRequired.set(false);
        h.admitted = true;
      });
      await press('entry');
      expect(host.entryCalls).toBe(1);
      adapter.failNextJoinWith('entry-expired');
      await press('entry');
      expect(host.entryCalls).toBe(2);
      expect(adapter.joinRequests.length).toBe(2);
      expect(room().getAttribute('data-state')).toBe('joined');
    });

    it('AC video-required-entry: a host that sets videoRequired but no callKind gets the non-cutting behaviour (nobody is cut off) and no one-to-one wording', async () => {
      setup((h) => {
        h.callKind.set(undefined);
        h.presentNames.set(['Maria', 'Daniel']);
      });
      await tick();
      expect(q('[data-testid="video-required-line"]')).toBeNull();
      await inCall();
      await press('camera-toggle');
      await tick(MEETING_CAMERA_ALLOWANCE_MS * 2);
      expect(isCutOff()).toBe(false);
      expect(adapter.receiving()).toBe(true);
      expect(q('[data-testid="one-to-one-notice"]')).toBeNull();
      expect(room().textContent).not.toContain("can't see you");
    });

    it('AC video-required-entry: the admission mismatch never holds a one-to-one call', async () => {
      setup((h) => {
        h.videoRequired.set(false);
        h.callKind.set('one-to-one');
        h.admitted = true;
      });
      await inCall();
      expect(host.entryCalls).toBe(1);
    });
  });

  describe('AC video-cut-off', () => {
    const recorded = (h: HostComponent) => {
      h.recording.set({ state: 'recording' });
      h.recordingAction.set('Change my answer');
    };
    const twoCameras = () =>
      adapter.setDevices({
        cameras: [
          { id: 'c1', label: 'Built-in' },
          { id: 'c2', label: 'USB' },
        ],
        microphones: [{ id: 'm1', label: 'Mic' }],
        speakers: [{ id: 's1', label: 'Speakers' }],
      });
    /** Exactly what a cut-off device shows (VR-Q12). */
    const expectCutOffScreen = () => {
      expect(isCutOff()).toBe(true);
      expect(text('[data-testid="camera-notice-message"]')).toBe(CUT_OFF);
      expect(text('[data-testid="turn-camera-on"]')).toBe('Turn camera on');
      expect(controls()).toEqual(['settings', 'exit']);
      expect(q('[data-testid="recording"]')).not.toBeNull();
      expect(text('[data-testid="room-consent"]')).toContain(
        'Change my recording answer',
      );
      expect(text('.clock')).toBe('12:00 left');
      // Nothing else: no names, people, agenda, status, picture.
      expect(q('sneat-meeting-room-people')).toBeNull();
      expect(text('[data-testid="status"]')).toBe('');
      expect(q<HTMLElement>('.aside')?.style.display).toBe('none');
      expect(
        q<HTMLElement>('[data-testid="room-media"]')?.style.visibility,
      ).toBe('hidden');
      expect(adapter.receiving()).toBe(false);
    };

    it('AC video-cut-off: A presses Stop video and within 1 s is cut off: exactly the message, Turn camera on, Settings, Exit, the clock, the recording indicator and the consent control; no microphone control; nothing played; no audio leaves the device', async () => {
      setup(recorded);
      twoCameras();
      await inCall();
      await press('camera-toggle');
      await tick(1000);
      expectCutOffScreen();
      expect(q('[data-testid="camera-hint"]')).toBeNull();
      expect(adapter.micOn()).toBe(false);
      expect(adapter.cameraOn()).toBe(false);
      // Settings: device pickers only.
      await press('settings');
      expect(
        Array.from(
          room().querySelectorAll('sneat-meeting-room-settings select'),
        ).map((s) => s.getAttribute('data-testid')),
      ).toEqual(['camera-select']);
      expect(q('sneat-meeting-room-settings button')).toBeNull();
      const main = q('.main')?.textContent ?? '';
      expect(main).not.toContain('Maria');
      expect(main).not.toContain('Mute');
      expect(main).not.toContain('people here');
    });

    it('AC video-cut-off: Settings shows on a cut-off device even with one camera', async () => {
      setup();
      await inCall();
      await press('camera-toggle');
      expect(controls()).toEqual(['settings', 'exit']);
      // It opens on the device it has, never an empty panel.
      await press('settings');
      expect(
        Array.from(
          room().querySelectorAll('sneat-meeting-room-settings select'),
        ).map((s) => s.getAttribute('data-testid')),
      ).toContain('camera-select');
    });

    it('AC video-cut-off: B\'s browser withdraws the camera: cut off with the device hint; Turn camera on while still blocked says "We couldn\'t start your camera" with the help at the refusal; granting it again changes nothing; a network drop rejoins cut off, muted, camera off', async () => {
      setup(recorded);
      await inCall();
      adapter.loseCamera('permission-denied-camera');
      await tick(1000);
      expectCutOffScreen();
      expect(text('[data-testid="camera-hint"]')).toBe(L.cameraBlocked);
      expect(adapter.micOn()).toBe(false);
      adapter.failNextCameraStartWith('permission-denied-camera');
      await press('turn-camera-on');
      expect(text('[data-testid="camera-start-failed"]')).toBe(
        "We couldn't start your camera. Your camera is blocked. Allow it in your browser's site settings, then check again.",
      );
      expect(isCutOff()).toBe(true);
      expect(text('[data-testid="turn-camera-on"]')).toBe('Turn camera on');
      // Granting it again (nothing the room sees) changes nothing.
      await tick(MEETING_CAMERA_START_TIMEOUT_MS);
      expect(isCutOff()).toBe(true);
      expect(adapter.cameraOn()).toBe(false);
      // The network drops: back by itself, cut off, muted, camera off.
      adapter.failConnection('network');
      await tick(100);
      expect(adapter.joinRequests.length).toBe(2);
      expect(adapter.joinRequests[1]).toMatchObject({
        startCameraOn: false,
        startMicOn: false,
        selfLabel: 'You',
      });
      expect(room().getAttribute('data-state')).toBe('joined');
      expectCutOffScreen();
    });

    it('AC video-cut-off: Turn camera on on a camera that never sends gives up at 10 s and stays cut off; a late start sends nothing', async () => {
      setup();
      await inCall();
      await press('camera-toggle');
      adapter.holdNextCameraStart();
      await press('turn-camera-on');
      // Only Turn camera on asks the adapter to wait for the outcome.
      expect(adapter.lastCameraRequest).toEqual({ awaitOutcome: true });
      expect(text('[data-testid="turn-camera-on"]')).toBe(
        'Starting your camera…',
      );
      await tick(MEETING_CAMERA_START_TIMEOUT_MS - 100);
      expect(q('[data-testid="camera-start-failed"]')).toBeNull();
      await tick(100);
      expect(text('[data-testid="camera-start-failed"]')).toBe(
        "We couldn't start your camera. The camera did not start.",
      );
      expect(isCutOff()).toBe(true);
      adapter.resumeCamera();
      await tick();
      expect(adapter.cameraSending()).toBe(false);
      expect(isCutOff()).toBe(true);
    });

    it('AC video-cut-off: A presses Turn camera on on a camera that stays starting: "Starting your camera…" and still cut off; once sending, within 1 s A sees and hears everyone, sees "You\'re in. Your microphone is off…", and is heard only after Unmute; a drop before Unmute rejoins muted, after it with the microphone on', async () => {
      setup();
      await inCall();
      await press('camera-toggle');
      adapter.holdNextCameraStart();
      await press('turn-camera-on');
      expect(text('[data-testid="turn-camera-on"]')).toBe(
        'Starting your camera…',
      );
      expect(
        q<HTMLButtonElement>('[data-testid="turn-camera-on"]')?.disabled,
      ).toBe(true);
      await tick(MEETING_CAMERA_ALLOWANCE_MS + 1000);
      expect(isCutOff()).toBe(true);
      expect(adapter.receiving()).toBe(false);
      adapter.resumeCamera();
      await tick(1000);
      expect(isCutOff()).toBe(false);
      expect(adapter.receiving()).toBe(true);
      expect(text('[data-testid="back-in-call"]')).toBe(BACK);
      expect(adapter.micOn()).toBe(false);
      expect(controls()).toEqual(['mic-toggle', 'camera-toggle', 'exit']);
      expect(q('sneat-meeting-room-people')).not.toBeNull();
      // A drop before Unmute: back with the microphone off.
      adapter.failConnection('network');
      await tick(100);
      expect(adapter.joinRequests[1]).toMatchObject({
        startCameraOn: true,
        startMicOn: false,
        selfLabel: 'You',
      });
      await press('mic-toggle');
      expect(adapter.micOn()).toBe(true);
      expect(q('[data-testid="back-in-call"]')).toBeNull();
      adapter.failConnection('network');
      await tick(100);
      expect(adapter.joinRequests[2]).toMatchObject({
        startCameraOn: true,
        startMicOn: true,
        selfLabel: 'You',
      });
      expect(isCutOff()).toBe(false);
    });

    it('AC video-cut-off: C (as the others see them) is a "Camera off" tile, with nothing sent: the camera and microphone are switched off', async () => {
      setup();
      await inCall();
      await press('camera-toggle');
      expect(
        adapter.mediaCalls.filter((c) => !c.startsWith('receive')).slice(-3),
      ).toEqual(['camera:false', 'mic:false', 'camera:false']);
      expect(adapter.participants().find((p) => p.isLocal)).toMatchObject({
        audioOn: false,
        videoOn: false,
      });
    });

    it("AC video-cut-off: C's camera interrupted for 3 s is not cut off; for 6 s is cut off between 5 and 6 s, and the resumed hardware shows nothing until Turn camera on", async () => {
      setup();
      await inCall();
      adapter.interruptCamera();
      await tick(3000);
      adapter.resumeCamera();
      await tick();
      expect(isCutOff()).toBe(false);
      adapter.interruptCamera();
      await tick(MEETING_CAMERA_ALLOWANCE_MS - 1);
      expect(isCutOff()).toBe(false);
      await tick(1);
      expect(isCutOff()).toBe(true);
      expect(adapter.cameraOn()).toBe(false);
      adapter.resumeCamera();
      await tick(1000);
      expect(adapter.cameraSending()).toBe(false);
      expect(isCutOff()).toBe(true);
      await press('turn-camera-on');
      await tick();
      expect(isCutOff()).toBe(false);
    });

    it('AC video-cut-off: a camera starting at entry counts as on for up to 5 s', async () => {
      setup();
      // A camera that is on but sends nothing at entry.
      adapter.onJoin = () => queueMicrotask(() => adapter.interruptCamera());
      await inCall();
      await tick(MEETING_CAMERA_ALLOWANCE_MS - 500);
      adapter.resumeCamera();
      await tick(MEETING_CAMERA_ALLOWANCE_MS);
      expect(isCutOff()).toBe(false);
    });

    it('AC video-cut-off: the allowance is suspended while the provider reconnects', async () => {
      setup();
      await inCall();
      adapter.dropConnection();
      adapter.interruptCamera();
      await tick(MEETING_CAMERA_ALLOWANCE_MS * 3);
      expect(isCutOff()).toBe(false);
      adapter.restoreConnection();
      adapter.resumeCamera();
      await tick(MEETING_CAMERA_ALLOWANCE_MS * 2);
      expect(isCutOff()).toBe(false);
    });
  });

  describe('AC video-cut-off (screen readers, joining, re-mute, back note)', () => {
    it("AC video-cut-off: a cut-off device's live region does not speak the host's status note, and the joining overlay shows no names", async () => {
      setup((h) => {
        h.presentNames.set(['Maria', 'Daniel']);
        h.statusNote.set('Waiting for Daniel…');
      });
      await inCall();
      await press('camera-toggle');
      expect(isCutOff()).toBe(true);
      expect(text('[data-testid="live"]')).not.toContain('Waiting for Daniel');
      // An entry that starts cut off: no names while it joins.
      await press('exit');
      adapter.holdJoin();
      await press('entry');
      expect(room().getAttribute('data-state')).toBe('joining');
      expect(q('[data-testid="joining-who"]')).toBeNull();
      expect(text('[data-testid="live"]')).not.toContain('Waiting for Daniel');
      expect(room().querySelector('.main')?.textContent).not.toContain('Maria');
    });

    it('AC video-cut-off: a microphone or camera that comes on by another route while cut off is switched off again', async () => {
      setup();
      await inCall();
      await press('camera-toggle');
      adapter.setMicOn(true);
      await tick();
      expect(adapter.micOn()).toBe(false);
      adapter.setCameraOn(true);
      await tick();
      expect(adapter.cameraOn()).toBe(false);
      expect(isCutOff()).toBe(true);
    });

    it('AC video-cut-off: "You\'re in. Your microphone is off…" shows right after the cut-off ends, not until Unmute', async () => {
      setup();
      await inCall();
      await press('camera-toggle');
      await press('turn-camera-on');
      await tick();
      expect(text('[data-testid="back-in-call"]')).toBe(BACK);
      await tick(MEETING_BACK_IN_CALL_MS);
      expect(q('[data-testid="back-in-call"]')).toBeNull();
      expect(adapter.micOn()).toBe(false);
    });
  });

  describe('AC video-one-to-one-notice', () => {
    it('AC video-one-to-one-notice: S (blocked camera) gets today\'s join screen; in the call S sees, hears and is heard, the microphone untouched, with "Your camera is off — M can\'t see you." and Turn camera on, not dismissible; Turn camera on removes it once sending, microphone unchanged', async () => {
      setup((h) => {
        h.callKind.set('one-to-one');
        h.allowAudioOnly.set(true);
      });
      await tick();
      await checkCamera('permission-denied-camera');
      expect(buttons()).toEqual([
        'Join without camera',
        'Join',
        'Check camera',
      ]);
      expect(q('[data-testid="video-required-line"]')).toBeNull();
      expect(room().textContent).not.toContain(LINE);
      expect(room().textContent).not.toContain("won't see, hear or talk");
      await press('audio-only');
      expect(adapter.joinRequests[0]).toMatchObject({
        startCameraOn: false,
        startMicOn: true,
        selfLabel: 'You',
      });
      await tick(1000);
      expect(isCutOff()).toBe(false);
      expect(adapter.receiving()).toBe(true);
      expect(adapter.micOn()).toBe(true);
      expect(text('[data-testid="camera-notice-message"]')).toBe(
        "Your camera is off — Maria can't see you.",
      );
      const notice = q('[data-testid="one-to-one-notice"]');
      expect(
        Array.from(notice?.querySelectorAll('button') ?? []).map((b) =>
          b.textContent?.trim(),
        ),
      ).toEqual(['Turn camera on']);
      expect(controls()).toEqual(['mic-toggle', 'camera-toggle', 'exit']);
      await tick(60000);
      expect(q('[data-testid="one-to-one-notice"]')).not.toBeNull();
      await press('turn-camera-on');
      await tick(1000);
      expect(q('[data-testid="one-to-one-notice"]')).toBeNull();
      expect(adapter.micOn()).toBe(true);
      expect(adapter.cameraOn()).toBe(true);
    });

    it('AC video-one-to-one-notice: a refused Turn camera on fails as in a group call', async () => {
      setup((h) => h.callKind.set('one-to-one'));
      await inCall();
      await press('camera-toggle');
      expect(q('[data-testid="one-to-one-notice"]')).not.toBeNull();
      adapter.failNextCameraStartWith('no-camera');
      await press('turn-camera-on');
      expect(text('[data-testid="camera-start-failed"]')).toBe(
        "We couldn't start your camera. No camera was found.",
      );
      expect(adapter.micOn()).toBe(true);
    });

    it('AC video-one-to-one-notice: after a refused Turn camera on, the ordinary Start video clears the notice within 1 s of the camera sending', async () => {
      setup((h) => h.callKind.set('one-to-one'));
      await inCall();
      await press('camera-toggle');
      adapter.failNextCameraStartWith('permission-denied-camera');
      await press('turn-camera-on');
      expect(q('[data-testid="camera-start-failed"]')).not.toBeNull();
      // The permission is fixed; the person uses Start video in the row.
      await press('camera-toggle');
      await tick(1000);
      expect(adapter.cameraSending()).toBe(true);
      expect(q('[data-testid="one-to-one-notice"]')).toBeNull();
      // And it comes back (fresh, no old failure) if the camera goes off again.
      await press('camera-toggle');
      expect(q('[data-testid="one-to-one-notice"]')).not.toBeNull();
      expect(q('[data-testid="camera-start-failed"]')).toBeNull();
    });
  });

  describe('AC video-cut-off-devices-and-rejoin', () => {
    it("AC video-cut-off-devices-and-rejoin: per device: P's phone (camera off) is cut off; P's laptop is never cut off and, after losing the network for 20 s, comes back with the camera on", async () => {
      setup((h) => (h.devices = ['laptop', 'phone']));
      const [laptop, phone] = adapters;
      await press('entry', 'laptop');
      await press('entry', 'phone');
      expect(phone.joinRequests[0]).toMatchObject({
        startCameraOn: false,
        startMicOn: false,
        selfLabel: 'You',
      });
      expect(isCutOff('phone')).toBe(true);
      expect(phone.receiving()).toBe(false);
      expect(isCutOff('laptop')).toBe(false);
      online = false;
      window.dispatchEvent(new Event('offline'));
      laptop.dropConnection();
      await tick(10000);
      laptop.failConnection('offline');
      await tick(10000);
      expect(isCutOff('laptop')).toBe(false);
      online = true;
      window.dispatchEvent(new Event('online'));
      await tick(100);
      expect(room('laptop').getAttribute('data-state')).toBe('joined');
      expect(laptop.joinRequests[1].startCameraOn).toBe(true);
      await tick(MEETING_CAMERA_ALLOWANCE_MS * 2);
      expect(isCutOff('laptop')).toBe(false);
      expect(laptop.receiving()).toBe(true);
    });

    it('AC video-cut-off-devices-and-rejoin: R (Stop video) rejoins after the group setting was switched off: the re-entry carries true, R is back cut off, microphone off, showing exactly the cut-off screen, and the reconnecting overlay showed no Mute', async () => {
      setup((h) => h.presentNames.set(['Maria']));
      await inCall();
      await press('camera-toggle');
      expect(isCutOff()).toBe(true);
      host.videoRequired.set(false);
      await tick();
      expect(isCutOff()).toBe(true);
      let release!: () => void;
      adapter.joinGate = new Promise<void>((r) => (release = r));
      adapter.failConnection('network');
      await tick();
      expect(q('[data-testid="rejoining"]')).not.toBeNull();
      expect(q('[data-testid="mic-toggle"]')).toBeNull();
      expect(q('[data-testid="camera-toggle"]')).toBeNull();
      expect(q('[data-testid="turn-camera-on"]')).toBeNull();
      expect(controls()).toEqual(['settings', 'exit']);
      release();
      adapter.joinGate = undefined;
      await tick(100);
      expect(host.entryCalls).toBe(2);
      expect(adapter.joinRequests[1]).toMatchObject({
        startCameraOn: false,
        startMicOn: false,
        selfLabel: 'You',
      });
      expect(room().getAttribute('data-state')).toBe('joined');
      expect(isCutOff()).toBe(true);
      expect(text('[data-testid="camera-notice-message"]')).toBe(CUT_OFF);
      expect(controls()).toEqual(['settings', 'exit']);
      expect(text('.clock')).toBe('12:00 left');
      expect(q<HTMLElement>('.aside')?.style.display).toBe('none');
      expect(q('sneat-meeting-room-people')).toBeNull();
      expect(adapter.micOn()).toBe(false);
    });
  });
});
