import { signal } from '@angular/core';
import {
  IMeetingCameraRequest,
  IMeetingFailure,
  IMeetingJoinRequest,
  IMeetingMediaDevices,
  IMeetingMediaParticipant,
  IMeetingPreviewOptions,
  MEETING_MEDIA_ROOT_CLASS,
  MeetingConnectionQuality,
  MeetingConnectionState,
  MeetingDeviceKind,
  MeetingLeftCause,
  MeetingMediaAdapter,
  MeetingMediaFailureReason,
} from '@sneat/extension-meetingus-ui';

/** What the fake keeps of a join request: the credential is never kept. */
export type RecordedJoinRequest = Omit<IMeetingJoinRequest, 'credential'> & {
  readonly credential: '[redacted]';
};

/**
 * An in-memory adapter for tests and demos: nothing is captured or sent.
 * Script it from the test: `failNextJoinWith`, `setParticipants`, `speak`,
 * `dropConnection` / `restoreConnection`, `kick`, `setConnectionQuality`,
 * `failNextPreviewWith`, `holdNextPreview`, `keepPreviewForJoin`,
 * `setMicLevel`, and for a video-required room `interruptCamera` /
 * `resumeCamera`, `holdNextCameraStart`, `failNextCameraStartWith`,
 * `loseCamera` (it records `setReceiving` in `receiving`). It follows the adapter contract: `join` and
 * `preview` after `destroy` reject.
 *
 * In the call it draws nothing but an empty root element (class
 * `sneat-meeting-media-root`) into the container, so a demo can paint tiles.
 * Its `preview` draws a placeholder (a silhouette, no camera is touched).
 */
export class FakeMeetingMediaAdapter implements MeetingMediaAdapter {
  private readonly connectionState = signal<MeetingConnectionState>({
    status: 'idle',
  });
  private readonly participantList = signal<
    readonly IMeetingMediaParticipant[]
  >([]);
  private readonly camera = signal(false);
  private readonly mic = signal(false);
  private readonly deviceState = signal<IMeetingMediaDevices>({
    cameras: [{ id: 'cam-1', label: 'Fake camera' }],
    microphones: [{ id: 'mic-1', label: 'Fake microphone' }],
    speakers: [{ id: 'spk-1', label: 'Fake speakers' }],
    selectedCameraId: 'cam-1',
    selectedMicrophoneId: 'mic-1',
    selectedSpeakerId: 'spk-1',
  });
  private readonly quality = signal<MeetingConnectionQuality | undefined>(
    undefined,
  );
  private readonly sending = signal(false);
  private readonly camProblem = signal<IMeetingFailure | undefined>(undefined);
  private readonly receivingState = signal(true);
  /** `setCameraOn(true)` turns the camera on but it sends nothing yet. */
  private cameraHeld = false;
  private nextCameraFailure: MeetingMediaFailureReason | undefined;
  private nextFailure: MeetingMediaFailureReason | undefined;
  private nextPreviewFailure: MeetingMediaFailureReason | undefined;
  private failuresLeft = 0;
  private autoComplete = true;
  private destroyed = false;
  /** Bumped by `leave`: a join held at `joinGate` across it never joins. */
  private leaves = 0;

  readonly connection = this.connectionState.asReadonly();
  readonly participants = this.participantList.asReadonly();
  readonly cameraOn = this.camera.asReadonly();
  readonly micOn = this.mic.asReadonly();
  readonly devices = this.deviceState.asReadonly();
  readonly connectionQuality = this.quality.asReadonly();
  readonly cameraSending = this.sending.asReadonly();
  readonly cameraProblem = this.camProblem.asReadonly();
  /** Whether others' audio and video play here (`setReceiving`). */
  readonly receiving = this.receivingState.asReadonly();
  /** Every `setMicOn` / `setCameraOn` / `setReceiving` call, oldest first. */
  readonly mediaCalls: string[] = [];
  private readonly level = signal<number | undefined>(undefined);
  /** Scripted with `setMicLevel`; only while a preview with the microphone shows. */
  readonly micLevel = this.level.asReadonly();
  /** The options of the latest `preview` call. */
  lastPreviewOptions: IMeetingPreviewOptions | undefined;
  drawsParticipantNames = false;
  drawsOwnControls = false;

  /** Every join request received, oldest first, credentials redacted. */
  readonly joinRequests: RecordedJoinRequest[] = [];
  /** Test hook: sees the real request (credential included) when it arrives. */
  onJoin: ((request: IMeetingJoinRequest) => void) | undefined;
  /** Test hook: `join` waits for this before it does anything else. */
  joinGate: Promise<void> | undefined;
  /** The root element drawn into the container of the latest join. */
  lastContainer: HTMLElement | undefined;
  focusedAlias: string | undefined;
  leaveCount = 0;
  destroyCount = 0;
  /** Make the next `leave()` reject. */
  failNextLeave = false;
  /** How often `preview` was called, and whether one is showing now. */
  previewCount = 0;
  previewActive = false;
  /** The reason of every preview abort, oldest first (`'join'` on Join). */
  readonly previewAbortReasons: unknown[] = [];
  /**
   * Model a provider that keeps the preview's camera for the call (as a
   * Daily call object does): on an abort with reason `'join'` the camera stays
   * held (`previewHeldForJoin`) until `join` takes it over, or, as the
   * contract requires, is let go when no `join` follows in that task (counted
   * in `previewKeptWithoutJoin`) or on `leave` / `destroy`.
   */
  keepPreviewForJoin = false;
  previewHeldForJoin = false;
  /** How often a camera kept for `'join'` saw no `join` follow in the same task. */
  previewKeptWithoutJoin = 0;
  /** The latest `join` reused the camera of the preview. */
  joinReusedPreview = false;
  private previewHold: Promise<void> | undefined;

  /** The people already in the room when the local user joins. */
  remoteParticipants: IMeetingMediaParticipant[] = [];
  localDisplayName = 'Local';

  /** Fail the next `times` joins (default one) with this reason. */
  failNextJoinWith(
    reason: MeetingMediaFailureReason | undefined,
    times = 1,
  ): void {
    this.nextFailure = reason;
    this.failuresLeft = reason ? times : 0;
  }

  /** Stay in `joining` until `completeJoin()` is called. */
  holdJoin(hold = true): void {
    this.autoComplete = !hold;
  }

  completeJoin(): void {
    this.connectionState.set({ status: 'joined' });
    this.publishParticipants();
  }

  setParticipants(list: readonly IMeetingMediaParticipant[]): void {
    this.remoteParticipants = list.filter((p) => !p.isLocal).map((p) => p);
    this.participantList.set(list);
  }

  addRemote(participant: IMeetingMediaParticipant): void {
    this.participantList.update((l) => [...l, participant]);
  }

  speak(alias: string | undefined): void {
    this.participantList.update((l) =>
      l.map((p) => ({ ...p, isActiveSpeaker: p.alias === alias })),
    );
  }

  dropConnection(): void {
    this.connectionState.set({ status: 'reconnecting' });
  }

  restoreConnection(): void {
    this.connectionState.set({ status: 'joined' });
  }

  failConnection(
    reason: MeetingMediaFailureReason,
    extra: { message?: string; retryable?: boolean } = {},
  ): void {
    this.connectionState.set({ status: 'failed', reason, ...extra });
  }

  setConnectionQuality(quality: MeetingConnectionQuality | undefined): void {
    this.quality.set(quality);
  }

  /** Make the next `preview` reject with this reason. */
  failNextPreviewWith(reason: MeetingMediaFailureReason | undefined): void {
    this.nextPreviewFailure = reason;
  }

  /**
   * Keep the next `preview` waiting (a permission prompt left open) until the
   * returned function is called, or its signal aborts.
   */
  holdNextPreview(): () => void {
    let release!: () => void;
    this.previewHold = new Promise<void>((r) => (release = r));
    return () => release();
  }

  /**
   * The microphone's level (0 to 1) for the setup check's bar. Shown only
   * while a preview started with `{ microphone: true }` is up; let go with
   * it (back to `undefined`).
   */
  setMicLevel(level: number | undefined): void {
    if (this.previewMic && this.previewActive) this.level.set(level);
    this.pendingLevel = level;
  }
  private previewMic = false;
  private pendingLevel: number | undefined;

  async preview(
    container: HTMLElement,
    signal: AbortSignal,
    options?: IMeetingPreviewOptions,
  ): Promise<void> {
    if (this.destroyed) throw new Error('adapter destroyed');
    this.previewCount++;
    this.lastPreviewOptions = options;
    signal.addEventListener(
      'abort',
      () => this.previewAbortReasons.push(signal.reason),
      { once: true },
    );
    const hold = this.previewHold;
    this.previewHold = undefined;
    if (hold) {
      await new Promise<void>((resolve) => {
        hold.then(resolve);
        signal.addEventListener('abort', () => resolve(), { once: true });
      });
    }
    if (this.nextPreviewFailure) {
      const reason = this.nextPreviewFailure;
      this.nextPreviewFailure = undefined;
      throw { reason };
    }
    if (signal.aborted) return;
    const doc = container.ownerDocument;
    const root = doc.createElement('div');
    root.className = MEETING_MEDIA_ROOT_CLASS;
    root.dataset['fakePreview'] = '';
    root.style.cssText =
      'display:grid;place-items:end center;overflow:hidden;' +
      'background:radial-gradient(circle at 50% 35%,#4a5568,#1a202c 70%)';
    const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 100 80');
    svg.setAttribute('aria-hidden', 'true');
    svg.style.cssText = 'width:62%;height:auto;fill:#cbd5e0;opacity:.85';
    const path = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute(
      'd',
      'M50 12a15 15 0 1 1 0 30a15 15 0 1 1 0-30ZM18 80c2-18 15-28 32-28s30 10 32 28Z',
    );
    svg.append(path);
    root.append(svg);
    container.replaceChildren(root);
    this.previewActive = true;
    this.previewMic = !!options?.microphone;
    if (this.previewMic) this.level.set(this.pendingLevel ?? 0);
    signal.addEventListener(
      'abort',
      () => {
        container.replaceChildren();
        this.previewMic = false;
        this.level.set(undefined);
        if (this.keepPreviewForJoin && signal.reason === 'join') {
          this.previewHeldForJoin = true;
          // The contract: tracks kept for 'join' are let go when no `join`
          // follows in the same task. Counted, so a test can see it happen.
          const joins = this.joinRequests.length;
          setTimeout(() => {
            if (this.previewHeldForJoin && this.joinRequests.length === joins) {
              this.previewHeldForJoin = false;
              this.previewActive = false;
              this.previewKeptWithoutJoin++;
            }
          });
        } else {
          this.previewActive = false;
        }
      },
      { once: true },
    );
  }

  /**
   * The camera stays on but stops sending (a frozen or covered-up driver):
   * `cameraOn` stays `true`, `cameraSending` goes `false`.
   */
  interruptCamera(): void {
    this.sending.set(false);
  }

  /**
   * The camera hardware sends again after an interruption: only if it is
   * still switched on (a camera the room switched off stays dark).
   */
  resumeCamera(): void {
    if (this.camera()) this.sending.set(true);
  }

  /**
   * The next `setCameraOn(true)` turns the camera on but nothing is sent
   * until `resumeCamera()` (a camera that is slow to start).
   */
  holdNextCameraStart(hold = true): void {
    this.cameraHeld = hold;
  }

  /** The next `setCameraOn(true)` fails with this reason (the browser refuses). */
  failNextCameraStartWith(reason: MeetingMediaFailureReason | undefined): void {
    this.nextCameraFailure = reason;
  }

  /**
   * The browser takes the camera away in the call (permission withdrawn,
   * or the device unplugged): off, with the reason.
   */
  loseCamera(
    reason: MeetingMediaFailureReason = 'permission-denied-camera',
  ): void {
    this.camera.set(false);
    this.sending.set(false);
    this.camProblem.set({ reason });
    this.updateLocal({ videoOn: false });
  }

  setReceiving(on: boolean): void {
    this.mediaCalls.push(`receive:${on}`);
    this.receivingState.set(on);
  }

  setDevices(devices: IMeetingMediaDevices): void {
    this.deviceState.set(devices);
  }

  /** The call ends around the local user (`ended`, `removed`, `displaced`, `ended-for-you`). */
  kick(cause: MeetingLeftCause = 'removed'): void {
    this.connectionState.set({ status: 'left', cause });
    this.participantList.set([]);
  }

  async join(request: IMeetingJoinRequest): Promise<void> {
    if (this.destroyed) throw new Error('adapter destroyed');
    this.onJoin?.(request);
    this.joinRequests.push({ ...request, credential: '[redacted]' });
    this.joinReusedPreview = this.previewHeldForJoin;
    this.previewHeldForJoin = false;
    this.previewActive = false;
    this.connectionState.set({ status: 'joining' });
    const leaves = this.leaves;
    if (this.joinGate) await this.joinGate;
    if (this.destroyed) throw new Error('adapter destroyed');
    if (leaves !== this.leaves) return;
    const root = request.container.ownerDocument.createElement('div');
    root.className = MEETING_MEDIA_ROOT_CLASS;
    request.container.replaceChildren(root);
    this.lastContainer = root;
    if (this.nextFailure) {
      const reason = this.nextFailure;
      if (--this.failuresLeft <= 0) this.nextFailure = undefined;
      this.connectionState.set({ status: 'failed', reason });
      return;
    }
    const viewOnly = request.viewOnly === true;
    this.camera.set(!viewOnly && request.startCameraOn);
    this.sending.set(!viewOnly && request.startCameraOn);
    this.mic.set(!viewOnly && request.startMicOn);
    if (this.autoComplete) {
      this.completeJoin();
    }
  }

  async leave(): Promise<void> {
    this.leaveCount++;
    this.leaves++;
    this.previewHeldForJoin = false;
    this.previewActive = false;
    if (this.failNextLeave) {
      this.failNextLeave = false;
      throw new Error('leave failed');
    }
    this.connectionState.set({ status: 'left' });
    this.participantList.set([]);
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.destroyCount++;
    this.previewHeldForJoin = false;
    this.previewActive = false;
    this.participantList.set([]);
  }

  /** The request of the latest `setCameraOn` (`awaitOutcome` for Turn camera on). */
  lastCameraRequest: IMeetingCameraRequest | undefined;

  setCameraOn(on: boolean, request?: IMeetingCameraRequest): void {
    this.mediaCalls.push(`camera:${on}`);
    this.lastCameraRequest = request;
    if (on) {
      this.camProblem.set(undefined);
      const failure = this.nextCameraFailure;
      this.nextCameraFailure = undefined;
      if (failure) {
        this.camera.set(false);
        this.sending.set(false);
        this.camProblem.set({ reason: failure });
        return;
      }
    }
    this.camera.set(on);
    this.sending.set(on && !this.cameraHeld);
    if (on) this.cameraHeld = false;
    this.updateLocal({ videoOn: on });
  }

  setMicOn(on: boolean): void {
    this.mediaCalls.push(`mic:${on}`);
    this.mic.set(on);
    this.updateLocal({ audioOn: on });
  }

  selectDevice(kind: MeetingDeviceKind, id: string): void {
    this.deviceState.update((d) => {
      switch (kind) {
        case 'camera':
          return { ...d, selectedCameraId: id };
        case 'microphone':
          return { ...d, selectedMicrophoneId: id };
        default:
          return { ...d, selectedSpeakerId: id };
      }
    });
  }

  focusParticipant(alias: string | undefined): void {
    this.focusedAlias = alias;
  }

  private publishParticipants(): void {
    if (this.participantList().some((p) => p.isLocal)) return;
    this.participantList.set([
      {
        alias: 'local',
        displayName: this.localDisplayName,
        isLocal: true,
        audioOn: this.mic(),
        videoOn: this.camera(),
        isActiveSpeaker: false,
      },
      ...this.remoteParticipants,
    ]);
  }

  private updateLocal(patch: Partial<IMeetingMediaParticipant>): void {
    this.participantList.update((l) =>
      l.map((p) => (p.isLocal ? { ...p, ...patch } : p)),
    );
  }
}
