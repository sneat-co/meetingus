import { signal } from '@angular/core';
import {
  IMeetingJoinRequest,
  IMeetingMediaDevices,
  IMeetingMediaParticipant,
  MeetingConnectionState,
  MeetingDeviceKind,
  MeetingMediaAdapter,
  MeetingMediaFailureReason,
} from './meeting-media-adapter';

/**
 * An in-memory adapter for tests and demos: nothing is captured or sent.
 * Script it from the test: `failNextJoinWith`, `setParticipants`,
 * `speak`, `dropConnection` / `restoreConnection`, `kick`.
 *
 * It keeps the last join request (without echoing it anywhere) so a test can
 * assert what the surface handed over; real adapters must not.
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
  private autoComplete = true;
  private destroyed = false;

  readonly connection = this.connectionState.asReadonly();
  readonly participants = this.participantList.asReadonly();
  readonly cameraOn = this.camera.asReadonly();
  readonly micOn = this.mic.asReadonly();
  readonly devices = this.deviceState.asReadonly();

  /** Every join request received, oldest first. */
  readonly joinRequests: IMeetingJoinRequest[] = [];
  /** The container of the latest join; the fake draws a marker into it. */
  lastContainer: HTMLElement | undefined;
  focusedAlias: string | undefined;
  leaveCount = 0;
  destroyCount = 0;

  /** The people already in the room when the local user joins. */
  remoteParticipants: IMeetingMediaParticipant[] = [];
  localDisplayName = 'Local';

  failNextJoinWith(reason: MeetingMediaFailureReason | undefined): void {
    this.nextFailure = reason;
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

  failConnection(reason: MeetingMediaFailureReason): void {
    this.connectionState.set({ status: 'failed', reason });
  }

  /** The room ends the local user's session (removed, room closed). */
  kick(): void {
    this.connectionState.set({ status: 'left' });
    this.participantList.set([]);
  }

  async join(request: IMeetingJoinRequest): Promise<void> {
    this.joinRequests.push(request);
    this.lastContainer = request.container;
    this.connectionState.set({ status: 'joining' });
    if (this.nextFailure) {
      const reason = this.nextFailure;
      this.nextFailure = undefined;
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
