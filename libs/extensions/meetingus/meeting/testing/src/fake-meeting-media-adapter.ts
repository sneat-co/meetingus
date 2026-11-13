import { signal } from '@angular/core';
import {
  IMeetingJoinRequest,
  IMeetingMediaDevices,
  IMeetingMediaParticipant,
  MEETING_MEDIA_ROOT_CLASS,
  MeetingConnectionState,
  MeetingDeviceKind,
  MeetingLeftCause,
  MeetingMediaAdapter,
  MeetingMediaFailureReason,
} from '@sneat/ext-meeting';

/** What the fake keeps of a join request: the credential is never kept. */
export type RecordedJoinRequest = Omit<IMeetingJoinRequest, 'credential'> & {
  readonly credential: '[redacted]';
};

/**
 * An in-memory adapter for tests and demos: nothing is captured or sent.
 * Script it from the test: `failNextJoinWith`, `setParticipants`, `speak`,
 * `dropConnection` / `restoreConnection`, `kick`. It follows the adapter
 * contract: `join` after `destroy` rejects.
 *
 * It draws nothing but an empty root element (class
 * `sneat-meeting-media-root`) into the container, so a demo can paint tiles.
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
  private nextFailure: MeetingMediaFailureReason | undefined;
  private failuresLeft = 0;
  private autoComplete = true;
  private destroyed = false;

  readonly connection = this.connectionState.asReadonly();
  readonly participants = this.participantList.asReadonly();
  readonly cameraOn = this.camera.asReadonly();
  readonly micOn = this.mic.asReadonly();
  readonly devices = this.deviceState.asReadonly();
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

  setDevices(devices: IMeetingMediaDevices): void {
    this.deviceState.set(devices);
  }

  /** The room ends the local user's session (removed, room closed). */
  kick(cause: MeetingLeftCause = 'removed'): void {
    this.connectionState.set({ status: 'left', cause });
    this.participantList.set([]);
  }

  async join(request: IMeetingJoinRequest): Promise<void> {
    if (this.destroyed) throw new Error('adapter destroyed');
    this.onJoin?.(request);
    this.joinRequests.push({ ...request, credential: '[redacted]' });
    this.connectionState.set({ status: 'joining' });
    if (this.joinGate) await this.joinGate;
    if (this.destroyed) throw new Error('adapter destroyed');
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
    this.camera.set(request.startCameraOn);
    this.mic.set(request.startMicOn);
    if (this.autoComplete) {
      this.completeJoin();
    }
  }

  async leave(): Promise<void> {
    this.leaveCount++;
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
    this.participantList.set([]);
  }

  setCameraOn(on: boolean): void {
    this.camera.set(on);
    this.updateLocal({ videoOn: on });
  }

  setMicOn(on: boolean): void {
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
