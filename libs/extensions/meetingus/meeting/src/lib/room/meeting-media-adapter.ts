import { InjectionToken, Signal } from '@angular/core';

/**
 * The provider-neutral seam between the room surface and whatever carries
 * the call (a hosted prebuilt frame, a call object, a test fake). The
 * surface knows nothing about the provider; an adapter knows nothing about
 * the surface beyond the container it is given to draw into.
 */

/** Why a join failed or the connection was lost for good. */
export type MeetingMediaFailureReason =
  | 'permission-denied-camera'
  | 'permission-denied-microphone'
  | 'no-camera'
  | 'no-microphone'
  | 'room-full'
  | 'token-rejected'
  | 'network'
  /** The host app refused entry before any media was attempted. */
  | 'entry-refused';

export type MeetingConnectionStatus =
  'idle' | 'joining' | 'joined' | 'reconnecting' | 'left' | 'failed';

export type MeetingConnectionState =
  | {
      readonly status: Exclude<MeetingConnectionStatus, 'failed'>;
    }
  | {
      readonly status: 'failed';
      readonly reason: MeetingMediaFailureReason;
    };

export interface IMeetingMediaParticipant {
  /** Opaque per-room alias: the stable key of a participant. */
  readonly alias: string;
  readonly displayName: string;
  readonly isLocal: boolean;
  readonly audioOn: boolean;
  readonly videoOn: boolean;
  readonly isActiveSpeaker: boolean;
}

export interface IMeetingMediaDevice {
  readonly id: string;
  readonly label: string;
}

export type MeetingDeviceKind = 'camera' | 'microphone' | 'speaker';

export interface IMeetingMediaDevices {
  readonly cameras: readonly IMeetingMediaDevice[];
  readonly microphones: readonly IMeetingMediaDevice[];
  readonly speakers: readonly IMeetingMediaDevice[];
  readonly selectedCameraId?: string;
  readonly selectedMicrophoneId?: string;
  readonly selectedSpeakerId?: string;
}

export interface IMeetingJoinRequest {
  /**
   * The short-lived entry credential. It goes straight to the provider: it
   * is never put in a signal a template reads, in a URL, in storage or in a
   * log. An adapter must treat it the same way.
   */
  readonly credential: string;
  /** Where the room is: a URL, or a provider-specific reference. */
  readonly roomUrl?: string;
  readonly roomRef?: string;
  readonly startCameraOn: boolean;
  readonly startMicOn: boolean;
  /** The element to draw into. The surface never re-creates it. */
  readonly container: HTMLElement;
}

export interface MeetingMediaAdapter {
  readonly connection: Signal<MeetingConnectionState>;
  readonly participants: Signal<readonly IMeetingMediaParticipant[]>;
  readonly cameraOn: Signal<boolean>;
  readonly micOn: Signal<boolean>;
  readonly devices: Signal<IMeetingMediaDevices>;

  /** Resolves once the attempt has started; progress and failure arrive in `connection`. */
  join(request: IMeetingJoinRequest): Promise<void>;
  leave(): Promise<void>;
  /** Releases everything, for good. Safe to call more than once. */
  destroy(): void;

  setCameraOn(on: boolean): void;
  setMicOn(on: boolean): void;
  selectDevice(kind: MeetingDeviceKind, id: string): void;
  /** Optional: show this participant large in the provider's own layout. */
  focusParticipant?(alias: string | undefined): void;
}

/**
 * The adapter the surface uses. Provide it where the room is hosted (for
 * example in the route component's `providers`) so it lives and dies with
 * that one room; the surface destroys it when it is destroyed.
 */
export const MEETING_MEDIA_ADAPTER = new InjectionToken<MeetingMediaAdapter>(
  'MEETING_MEDIA_ADAPTER',
);
