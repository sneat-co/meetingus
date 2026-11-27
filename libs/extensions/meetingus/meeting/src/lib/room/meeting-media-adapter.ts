import { InjectionToken, Signal } from '@angular/core';

/**
 * The provider-neutral seam between the room surface and whatever carries
 * the call (a hosted prebuilt frame, a call object, a test fake). The
 * surface knows nothing about the provider; an adapter knows nothing about
 * the surface beyond the container it is given to draw into.
 *
 * Rules every adapter follows:
 * - `join` after `destroy` rejects without touching a camera or microphone.
 * - `failed` means the media has been released: nothing is capturing.
 * - Do not touch `window`, devices or the network before `join` (or the
 *   optional `preview`, which runs only on the person's press): the surface
 *   creates the adapter only in the browser, after its first render, but a
 *   host-provided instance may be built earlier.
 * - If `leave` rejects, release the media anyway: the surface cannot tell.
 * - A failure that arrives after `join` resolved is shown as it is; one that
 *   `join` itself resolves with (`entry-expired`) may be retried once.
 * - Draw ONE root element that fills the container and give it the class
 *   `sneat-meeting-media-root` (the surface also sizes a bare `iframe` or
 *   `video`). The surface sizes nothing else.
 */

/**
 * Why a join failed or the connection was lost for good. Open for growth:
 * a host may pass `other` together with its own message, and the surface
 * maps any reason it does not know to a calm generic message.
 */
export type MeetingMediaFailureReason =
  | 'permission-denied-camera'
  | 'permission-denied-microphone'
  | 'no-camera'
  | 'no-microphone'
  | 'room-full'
  | 'room-closed'
  /** The short-lived entry expired; the surface retries once, silently. */
  | 'entry-expired'
  | 'network'
  | 'offline'
  | 'timeout'
  | 'provider-unavailable'
  | 'authority-unavailable'
  /** The host app refused entry before any media was attempted. */
  | 'entry-refused'
  /** Anything else; `message` carries the host's own words. */
  | 'other';

/** A failure as the surface reports and shows it. */
export interface IMeetingFailure {
  readonly reason: MeetingMediaFailureReason;
  /** The words to show, as given. Left out: the surface's own text for `reason`. */
  readonly message?: string;
  /** Whether trying again can help. Left out: the usual answer for `reason`. */
  readonly retryable?: boolean;
  /**
   * With `retryable`: the person has to do something elsewhere first (leave
   * the call on another device), so "Back to session" leads and Try again
   * is the second way.
   */
  readonly backFirst?: boolean;
}

/** What `requestEntry` may reject with to say exactly why entry was refused. */
export type IMeetingEntryRefusal = IMeetingFailure;

/** Convenience error class carrying a typed refusal. */
export class MeetingEntryError extends Error implements IMeetingFailure {
  constructor(
    readonly reason: MeetingMediaFailureReason,
    override readonly message: string,
    readonly retryable?: boolean,
    readonly backFirst?: boolean,
  ) {
    super(message);
    this.name = 'MeetingEntryError';
  }
}

export type MeetingConnectionStatus =
  'idle' | 'joining' | 'joined' | 'reconnecting' | 'left' | 'failed';

/**
 * Why the call ended without the person pressing Exit.
 * - `ended`: the call is over (the room closed, or its time ran out).
 * - `removed`: the person was removed. Only when the host or the provider
 *   says so for certain: an adapter that cannot tell reports `ended-for-you`.
 * - `displaced`: the same entry (one device slot) was opened in another
 *   window or on another device, and that connection took this one's
 *   place. A fresh entry gets its own slot and displaces nobody.
 * - `ended-for-you`: the provider put this person out of the call without
 *   saying why (an end, a removal and an expiry look the same to it). The
 *   room asks the host (`explainEnding`) and, when it cannot tell, says
 *   "You're no longer in the call." with Try again.
 *
 * Open for growth: a cause the surface does not know shows as `ended`.
 */
export type MeetingLeftCause =
  'ended' | 'removed' | 'displaced' | 'ended-for-you';

/**
 * The host's answer to "why did the call end for this person?", from the
 * server's own room state: `ended` (the room is closing, closed, cancelled
 * or moved), `removed` (the person's entry was revoked) or `unknown` (the
 * room is still open to them: an expired credential, say).
 */
export type MeetingEndingExplanation = 'ended' | 'removed' | 'unknown';

export type MeetingConnectionState =
  | {
      readonly status: Exclude<MeetingConnectionStatus, 'failed' | 'left'>;
    }
  | {
      readonly status: 'left';
      /** Left out: `ended`. */
      readonly cause?: MeetingLeftCause;
    }
  | ({
      readonly status: 'failed';
    } & IMeetingFailure);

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
  /**
   * When the credential was issued (epoch ms), when the host said
   * (`IMeetingRoomEntry.issuedAt`). For diagnostics only: an adapter may log
   * the credential's age with a refused join, never the credential.
   */
  readonly credentialIssuedAt?: number;
  /** Where the room is: a URL, or a provider-specific reference. */
  readonly roomUrl?: string;
  readonly roomRef?: string;
  readonly startCameraOn: boolean;
  readonly startMicOn: boolean;
  /**
   * The room's word for the person's own tile ("You", `labels.you`). An
   * adapter that draws names may show it, but never makes initials of it:
   * a name the host gave that is only this word is no name.
   */
  readonly selfLabel?: string;
  /**
   * The person only watches (their credential cannot send): the adapter
   * joins with camera and microphone off, never captures or asks for them,
   * and does not list devices. Absent or false: the usual call.
   */
  readonly viewOnly?: boolean;
  /** The element to draw into. The surface never re-creates it. */
  readonly container: HTMLElement;
}

/**
 * What a `preview` is asked to start. `microphone`: the room's setup check
 * ("Check camera and mic") also wants the microphone, to show its level
 * (`micLevel`). Nothing is sent: a preview never joins the call.
 */
export interface IMeetingPreviewOptions {
  readonly microphone?: boolean;
}

/** How well the call is carried right now; only `poor` is ever shown. */
export type MeetingConnectionQuality = 'good' | 'poor';

/** How `setCameraOn(true)` is asked for (see `MeetingMediaAdapter.setCameraOn`). */
export interface IMeetingCameraRequest {
  readonly awaitOutcome?: boolean;
}

export interface MeetingMediaAdapter {
  readonly connection: Signal<MeetingConnectionState>;
  readonly participants: Signal<readonly IMeetingMediaParticipant[]>;
  readonly cameraOn: Signal<boolean>;
  readonly micOn: Signal<boolean>;
  readonly devices: Signal<IMeetingMediaDevices>;
  /** The provider already writes each person's name on their tile. */
  readonly drawsParticipantNames?: boolean;
  /** The provider draws its own microphone, camera and leave controls. */
  readonly drawsOwnControls?: boolean;
  /**
   * Optional: `poor` while the network cannot carry the call well. Report it
   * only once it has lasted a few seconds, so the hint does not flicker; the
   * surface then says "Your connection is unstable" in the status line.
   */
  readonly connectionQuality?: Signal<MeetingConnectionQuality | undefined>;
  /**
   * Optional, for a room that requires video: `true` while the local camera
   * is actually sending pictures (switched on, not blocked, frames flowing).
   * `cameraOn` stays `true` while a camera starts or is interrupted; this
   * one is `false` then. Left out: the room reads `cameraOn` as sending.
   */
  readonly cameraSending?: Signal<boolean>;
  /**
   * Optional, for a room that requires video: why the local camera last
   * stopped or would not start in the call (`permission-denied-camera`,
   * `no-camera`, or `other`), else `undefined`. Cleared when
   * `setCameraOn(true)` is called.
   */
  readonly cameraProblem?: Signal<IMeetingFailure | undefined>;
  /**
   * Optional: how loud the person's own microphone is, 0 (silence) to 1,
   * while a preview started with `{ microphone: true }` runs (the setup
   * check's level bar). `undefined` when nothing is measured. Report it a
   * few times a second (Daily: its local audio level observer).
   */
  readonly micLevel?: Signal<number | undefined>;

  /** Resolves once the attempt has started; progress and failure arrive in `connection`. */
  join(request: IMeetingJoinRequest): Promise<void>;
  leave(): Promise<void>;
  /** Releases everything, for good. Safe to call more than once. */
  destroy(): void;

  /**
   * `request.awaitOutcome` (video required: Turn camera on): the person
   * waits for this camera, so report only the provider's definitive answer
   * (sending, or a refusal in `cameraProblem`), not an intermediate state
   * read while it starts. Without it, as always.
   */
  setCameraOn(on: boolean, request?: IMeetingCameraRequest): void;
  setMicOn(on: boolean): void;
  selectDevice(kind: MeetingDeviceKind, id: string): void;
  /**
   * Optional, required for a room that requires video (`videoRequired`):
   * whether other people's audio and video play and show on this device.
   * `false`: nothing from anyone else is played or drawn (the call stays
   * connected). Remembered across `join`s until changed; on by default.
   */
  setReceiving?(on: boolean): void;
  /** Optional: show this participant large in the provider's own layout. */
  focusParticipant?(alias: string | undefined): void;
  /**
   * Optional: show the person their own camera before they join. Called only
   * after they press "Check camera" (never on its own, so no permission
   * prompt appears unasked). Draw into `container` (one root element, as for
   * `join`) and resolve once the picture shows; reject with
   * `{ reason, message? }` (for example `permission-denied-camera`). It
   * never joins the call.
   *
   * When `signal` aborts, empty the container and stop the camera, with one
   * exception: `signal.reason === 'join'` means the room calls `join` next,
   * synchronously in the same task, for a call that starts with the camera
   * on, so you MAY keep the camera tracks for that call (as a Daily call
   * object does with `startCamera()` then `join()`), to avoid the light
   * flickering off and on. An adapter that keeps them MUST release them if
   * `join` is not called within that task, and when `leave` or `destroy` is
   * called. Any other abort (no reason, Hide, `'timeout'` when the picture
   * did not show within the room's `previewTimeoutMs`, the entry refused,
   * failed or cancelled, the room going away, a call with the camera off)
   * means let go now. A `preview` that never settles is fine: the room shows
   * "Waiting for the camera…" and aborts it on timeout.
   *
   * `options.microphone` (the setup check): start the microphone too, only
   * to measure it for `micLevel`, and let it go with the camera. A preview
   * kept for `'join'` hands the microphone to the call as `startMicOn`
   * says. An adapter without `micLevel` may ignore the option.
   */
  preview?(
    container: HTMLElement,
    signal: AbortSignal,
    options?: IMeetingPreviewOptions,
  ): Promise<void>;
}

/**
 * Recommended: provide a factory where the room is hosted. The surface then
 * creates its own adapter for each mount and destroys it with the surface,
 * so a re-rendered room never receives an adapter that was destroyed.
 */
export const MEETING_MEDIA_ADAPTER_FACTORY = new InjectionToken<
  () => MeetingMediaAdapter
>('MEETING_MEDIA_ADAPTER_FACTORY');

/**
 * An adapter the host owns and keeps alive: the surface leaves the call when
 * it is destroyed but never destroys the adapter. The factory wins when both
 * are provided.
 */
export const MEETING_MEDIA_ADAPTER = new InjectionToken<MeetingMediaAdapter>(
  'MEETING_MEDIA_ADAPTER',
);

/** Class the adapter gives its one root element inside the container. */
export const MEETING_MEDIA_ROOT_CLASS = 'sneat-meeting-media-root';
