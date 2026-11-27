import { signal } from '@angular/core';
import type {
  DailyCall,
  DailyCallOptions,
  DailyEvent,
  DailyEventObject,
  DailyFactoryOptions,
  DailyParticipant,
} from '@daily-co/daily-js';
import type { IErrorLogger } from '@sneat/core';
import type {
  IMeetingCameraRequest,
  IMeetingFailure,
  IMeetingJoinRequest,
  IMeetingMediaDevices,
  IMeetingMediaParticipant,
  IMeetingPreviewOptions,
  MeetingConnectionQuality,
  MeetingConnectionState,
  MeetingDeviceKind,
  MeetingMediaAdapter,
} from '@sneat/extension-meetingus-ui';
import {
  DAILY_ROOM_HOST,
  DailyNameFn,
  IDailyMediaWanted,
  IDailyRoomMessages,
  blockedTrackFailure,
  cameraFailure,
  dailyRoomUrl,
  defaultDailyName,
  describeDailyError,
  fatalState,
  joinRejectionFailure,
  participantKey,
  sameParticipants,
  toDevices,
  toParticipants,
  trackOn,
  trackShown,
} from './daily-mapping';
import { DailyStage, IDailyTile } from './daily-stage';

/** The part of a daily-js call object this adapter uses, and nothing else. */
export type DailyCallPort = Pick<
  DailyCall,
  | 'join'
  | 'destroy'
  | 'participants'
  | 'setLocalAudio'
  | 'setLocalVideo'
  | 'startCamera'
  | 'setInputDevicesAsync'
  | 'setOutputDeviceAsync'
  | 'enumerateDevices'
  | 'getInputDevices'
  | 'on'
  | 'off'
> &
  // Optional: a host's own port (a fake, an older daily-js) may leave them
  // out; the roster count check then logs nothing, `setReceiving(false)`
  // only stops playing (it cannot stop receiving), and the setup check
  // shows no microphone level.
  Partial<
    Pick<
      DailyCall,
      | 'participantCounts'
      | 'updateParticipants'
      | 'setSubscribeToTracksAutomatically'
      | 'startLocalAudioLevelObserver'
      | 'stopLocalAudioLevelObserver'
    >
  >;

/** The part of the daily-js default export this adapter uses. */
export interface DailyApi {
  createCallObject(options?: DailyFactoryOptions): DailyCallPort;
  supportedBrowser(): { readonly supported: boolean };
  getCallInstance(): unknown;
}

export interface DailyRoomAdapterOptions {
  /**
   * Loads daily-js. Left out: `import('@daily-co/daily-js')`, on the first
   * "Check camera" or join, so a page that never starts a call never loads it.
   */
  readonly load?: () => Promise<DailyApi>;
  /**
   * The name of a connection. Left out: Daily's `user_name`, which is only
   * ever what the server put in the token (the adapter never sets one). The
   * room's backend sends none today, so pass the host's alias map here.
   */
  readonly participantName?: DailyNameFn;
  /** Every Daily error, redacted. Left out: `console.warn`. */
  readonly logger?: Pick<IErrorLogger, 'logError'>;
  /** The host's words where the room has no label of its own. */
  readonly messages?: IDailyRoomMessages;
  /** Write names on the video tiles (the room's people strip stays). Default true. */
  readonly namesOnTiles?: boolean;
  /** How long a `bad` network must last before it shows. Default 4000 ms. */
  readonly poorConnectionAfterMs?: number;
  /** Hosts a credential may be sent to. Default: `*.daily.co`. */
  readonly roomHost?: RegExp;
  /**
   * How long `setCameraOn(true, { awaitOutcome: true })` waits for Daily's
   * answer before a snapshot is believed again. Default 10000 ms.
   */
  readonly cameraSettleMs?: number;
}

type Wait = {
  resolve(): void;
  reject(failure: IMeetingFailure): void;
};

/** One daily-js call object, from creation to `destroy()`. */
interface ISession {
  readonly call: DailyCallPort;
  readonly stage: DailyStage;
  readonly off: (() => void)[];
  readonly down: Set<string>;
  readonly gone: Promise<void>;
  endGone(): void;
  mode: 'preview' | 'call';
  /** A viewer: never captures, lists devices or publishes. */
  viewOnly: boolean;
  wanted: IDailyMediaWanted;
  /** Kept only to cut it out of logs; dropped when the session goes. */
  credential?: string;
  speaker?: string;
  joinedOnce: boolean;
  previewWait?: Wait;
  closed: boolean;
  /** Settles once the session is let go and the state that follows is set. */
  finish?: Promise<void>;
  /** Bumped per device refresh: only the latest answer is shown. */
  deviceAsk: number;
  /** When the credential was issued (epoch ms), for a refused join's log. */
  issuedAt?: number;
  /** Roster checks in a row where Daily's list and its count disagreed. */
  ghostChecks: number;
  ghostLogged: boolean;
}

const RELEASE_TIMEOUT_MS = 5000;

/**
 * How often the roster is checked against Daily's own snapshot while in the
 * call: an event that never reached the page (a tab frozen with the lid
 * closed) must not leave a person on screen. The check reads an in-memory
 * object and redraws only when someone came or went.
 */
export const DAILY_ROSTER_CHECK_MS = 5000;

/** Checks in a row (10 s) before a list/count disagreement is logged. */
const GHOST_CHECKS = 2;

/**
 * daily-js allows one call object per page. Every adapter creates its next
 * one only after the previous one (of any adapter) is destroyed.
 */
let released: Promise<void> = Promise.resolve();

function chainRelease(done: Promise<unknown>): void {
  released = released.then(
    () => done.then(noop, noop),
    () => done.then(noop, noop),
  );
}

function noop(): void {
  /* nothing */
}

function isFailure(e: unknown): e is IMeetingFailure {
  return (
    !!e &&
    typeof e === 'object' &&
    typeof (e as { reason?: unknown }).reason === 'string' &&
    !(e instanceof Error)
  );
}

const defaultLoad = (): Promise<DailyApi> =>
  import('@daily-co/daily-js').then((m) => m.default as DailyApi);

const consoleLogger: Pick<IErrorLogger, 'logError'> = {
  logError: (e, message) => console.warn(message, e),
};

/**
 * The room's adapter for Daily, as a call object: Daily carries the media,
 * the room and this adapter draw everything (no Daily Prebuilt UI). It
 * exposes only the camera, the microphone, device choice and leaving: no
 * recording, transcription, screen share, chat or app messages, ever.
 *
 * Lifecycle: one daily-js call object per preview or call, created on the
 * person's press and destroyed when it ends (leave, failure, Hide, destroy),
 * so nothing captures between calls. A preview's call object is handed to
 * the call when the room aborts it with `'join'` and calls `join` in the
 * same task; otherwise it is destroyed.
 */
export class DailyRoomAdapter implements MeetingMediaAdapter {
  private readonly state = signal<MeetingConnectionState>({ status: 'idle' });
  private readonly people = signal<readonly IMeetingMediaParticipant[]>([], {
    equal: sameParticipants,
  });
  private readonly camera = signal(false);
  private readonly mic = signal(false);
  private readonly deviceState = signal<IMeetingMediaDevices>({
    cameras: [],
    microphones: [],
    speakers: [],
  });
  private readonly quality = signal<MeetingConnectionQuality | undefined>(
    undefined,
  );
  private readonly sending = signal(false);
  private readonly camProblem = signal<IMeetingFailure | undefined>(undefined);
  /** Others' audio and video play here (`setReceiving`). */
  private receiving = true;
  /**
   * `setCameraOn(true)` was asked and Daily has not settled it: until its
   * local video leaves `off`/`blocked` (or a `camera-error` refuses), a
   * snapshot still showing the old state is not an answer.
   */
  private cameraAsked = false;
  private cameraSettleTimer: ReturnType<typeof setTimeout> | undefined;

  readonly connection = this.state.asReadonly();
  readonly participants = this.people.asReadonly();
  readonly cameraOn = this.camera.asReadonly();
  readonly micOn = this.mic.asReadonly();
  readonly devices = this.deviceState.asReadonly();
  readonly connectionQuality = this.quality.asReadonly();
  /** The local camera track is `playable`: pictures are going out. */
  readonly cameraSending = this.sending.asReadonly();
  /** Why the camera last stopped or would not start in the call. */
  readonly cameraProblem = this.camProblem.asReadonly();
  private readonly level = signal<number | undefined>(undefined);
  /** Daily's local audio level, while a preview with the microphone runs. */
  readonly micLevel = this.level.asReadonly();
  /** The room's people strip stays: it carries the flags and pinning. */
  readonly drawsParticipantNames = false;
  readonly drawsOwnControls = false;

  private readonly loader: () => Promise<DailyApi>;
  private readonly name: DailyNameFn;
  private readonly logger: Pick<IErrorLogger, 'logError'>;
  private readonly messages: IDailyRoomMessages;
  private readonly roomHost: RegExp;
  private loading: Promise<DailyApi> | undefined;
  /**
   * The latest `open()`, settled once its caller has taken (or let go of)
   * the call object: the next `open()` starts only then, so a superseded
   * preview is released before a join creates its own call object.
   */
  private opening: Promise<void> = Promise.resolve();
  private destroyed = false;
  /** Bumped by `leave` and `destroy`: a join or preview of an older one stops. */
  private gen = 0;
  private session: ISession | undefined;
  private previewSession: ISession | undefined;
  /** A preview's call object kept for the `join` of the same task. */
  private held: ISession | undefined;
  private focused: string | undefined;
  private readonly chosen: Partial<Record<MeetingDeviceKind, string>> = {};
  private poorTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly options: DailyRoomAdapterOptions = {}) {
    this.loader = options.load ?? defaultLoad;
    this.name = options.participantName ?? defaultDailyName;
    this.logger = options.logger ?? consoleLogger;
    this.messages = options.messages ?? {};
    this.roomHost = options.roomHost ?? DAILY_ROOM_HOST;
  }

  async join(request: IMeetingJoinRequest): Promise<void> {
    if (this.destroyed) throw new Error('adapter destroyed');
    // Synchronously, before any await: the preview kept for this join.
    let kept = this.takeHeld();
    this.level.set(undefined);
    // A viewer never inherits a preview's live camera: let it go.
    if (kept && request.viewOnly === true) {
      void this.release(kept);
      kept = undefined;
    }
    if (kept) {
      const held = kept;
      held.call.stopLocalAudioLevelObserver?.();
      // A setup check's microphone: muted before the call, when it starts muted.
      if (held.wanted.audio && !request.startMicOn) {
        this.safely('setLocalAudio', held, () =>
          held.call.setLocalAudio(false),
        );
      }
    }
    const stray = this.previewSession;
    this.previewSession = undefined;
    if (stray) void this.release(stray);
    // A second join replaces the first call: never two capturing at once.
    const earlier = this.session;
    this.session = undefined;
    if (earlier) void this.release(earlier);
    const gen = this.gen;
    this.focused = undefined;
    this.people.set([]);
    this.quality.set(undefined);
    this.state.set({ status: 'joining' });
    const url = dailyRoomUrl(request.roomUrl, this.roomHost);
    if (!url) {
      if (kept) await this.release(kept);
      this.log('join', new Error('the room URL is not an https Daily room'));
      return this.settle(gen, {
        status: 'failed',
        reason: 'provider-unavailable',
        retryable: false,
      });
    }
    let s: ISession;
    try {
      s =
        kept ??
        (await this.open(
          request.container.ownerDocument,
          request.viewOnly === true,
        ));
      s.stage.selfLabel = request.selfLabel;
    } catch (e) {
      if (this.destroyed) throw new Error('adapter destroyed', { cause: e });
      return this.settle(gen, { status: 'failed', ...this.failureOf(e) });
    }
    if (this.destroyed || gen !== this.gen) {
      await this.release(s);
      if (this.destroyed) throw new Error('adapter destroyed');
      return;
    }
    s.mode = 'call';
    const viewOnly = request.viewOnly === true;
    // A viewer never sends: whatever the request says, both stay off.
    const wantCamera = !viewOnly && request.startCameraOn;
    const wantMic = !viewOnly && request.startMicOn;
    s.viewOnly = viewOnly;
    s.wanted = { video: wantCamera, audio: wantMic };
    s.credential = request.credential;
    s.issuedAt = request.credentialIssuedAt;
    this.session = s;
    this.watchRoster(s, request.container.ownerDocument);
    request.container.replaceChildren(s.stage.root);
    const options: DailyCallOptions = {
      url,
      token: request.credential,
      startVideoOff: !wantCamera,
      startAudioOff: !wantMic,
    };
    if (viewOnly) {
      // No local input at all (not only off): nothing to capture or ask for.
      options.videoSource = false;
      options.audioSource = false;
    } else {
      if (!kept && this.chosen.camera) options.videoSource = this.chosen.camera;
      if (this.chosen.microphone) options.audioSource = this.chosen.microphone;
    }
    try {
      await Promise.race([s.call.join(options), s.gone]);
    } catch (e) {
      if (!s.closed) {
        this.log('join', e, s);
        this.logRefusal(s, dailyErrorType(e) ?? 'rejected');
        this.endSession(s, { status: 'failed', ...joinRejectionFailure() });
      }
    }
    if (s.closed) {
      await s.finish;
      if (this.destroyed) throw new Error('adapter destroyed');
      return;
    }
    if (kept) {
      // The preview started the camera only; now the call's own choice.
      this.safely('setLocalAudio', s, () => s.call.setLocalAudio(wantMic));
      this.safely('setLocalVideo', s, () => s.call.setLocalVideo(wantCamera));
    }
    this.markJoined(s);
    s.stage.resume();
    if (this.chosen.speaker) this.applySpeaker(s, this.chosen.speaker);
    void this.refreshDevices(s);
  }

  async leave(): Promise<void> {
    this.gen++;
    const sessions = [this.session, this.previewSession, this.takeHeld()];
    this.session = undefined;
    this.previewSession = undefined;
    this.level.set(undefined);
    await Promise.all(
      sessions.map((s) => (s ? this.release(s) : Promise.resolve())),
    );
    if (this.state().status !== 'failed') this.state.set({ status: 'left' });
    this.afterCall();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.gen++;
    for (const s of [this.session, this.previewSession, this.takeHeld()]) {
      if (s) void this.release(s);
    }
    this.session = undefined;
    this.previewSession = undefined;
    this.level.set(undefined);
    this.afterCall();
  }

  setCameraOn(on: boolean, request?: IMeetingCameraRequest): void {
    const s = this.session;
    if (s?.viewOnly) return;
    if (on) this.camProblem.set(undefined);
    // Only a camera the room waits for (Turn camera on), of a live call:
    // until Daily answers, or for at most `cameraSettleMs`.
    this.cameraAsked = on && !!request?.awaitOutcome && !!s && !s.closed;
    clearTimeout(this.cameraSettleTimer);
    this.cameraSettleTimer = undefined;
    if (this.cameraAsked && s) {
      this.cameraSettleTimer = setTimeout(() => {
        this.cameraSettleTimer = undefined;
        if (!this.cameraAsked) return;
        this.cameraAsked = false;
        if (this.session === s && !s.closed) this.refresh(s);
      }, this.options.cameraSettleMs ?? 10000);
    }
    this.camera.set(on);
    if (!on) this.sending.set(false);
    if (!s || s.closed) return;
    this.people.update((l) =>
      l.map((p) => (p.isLocal ? { ...p, videoOn: on } : p)),
    );
    this.safely('setLocalVideo', s, () => s.call.setLocalVideo(on));
  }

  /**
   * Whether others' audio and video play and show here: off, the stage
   * detaches every remote track (nothing is played or drawn) while the call
   * stays connected. Kept across calls.
   */
  setReceiving(on: boolean): void {
    if (this.receiving === on) return;
    this.receiving = on;
    const s = this.session;
    if (!s || s.closed) return;
    this.applyReceiving(s);
    this.refresh(s);
  }

  /**
   * Off: unsubscribe from every remote track and from anyone who joins
   * later, so nothing is downloaded, not only nothing played. On: back to
   * Daily's default (subscribed automatically).
   */
  private applyReceiving(s: ISession): void {
    const on = this.receiving;
    const call = s.call;
    if (call.setSubscribeToTracksAutomatically) {
      this.safely('setSubscribeToTracksAutomatically', s, () =>
        call.setSubscribeToTracksAutomatically?.(on),
      );
    }
    if (call.updateParticipants) {
      this.safely('updateParticipants', s, () =>
        call.updateParticipants?.({ '*': { setSubscribedTracks: on } }),
      );
    }
  }

  setMicOn(on: boolean): void {
    const s = this.session;
    if (s?.viewOnly) return;
    this.mic.set(on);
    if (!s || s.closed) return;
    this.people.update((l) =>
      l.map((p) => (p.isLocal ? { ...p, audioOn: on } : p)),
    );
    this.safely('setLocalAudio', s, () => s.call.setLocalAudio(on));
  }

  selectDevice(kind: MeetingDeviceKind, id: string): void {
    this.chosen[kind] = id;
    this.deviceState.update((d) => ({
      ...d,
      ...(kind === 'camera'
        ? { selectedCameraId: id }
        : kind === 'microphone'
          ? { selectedMicrophoneId: id }
          : { selectedSpeakerId: id }),
    }));
    const s = this.session ?? this.previewSession;
    if (!s || s.closed) return;
    if (kind === 'speaker') return this.applySpeaker(s, id);
    if (s.viewOnly) return;
    s.call
      .setInputDevicesAsync(
        kind === 'camera' ? { videoDeviceId: id } : { audioDeviceId: id },
      )
      .catch((e) => this.log('setInputDevicesAsync', e, s))
      .finally(() => void this.refreshDevices(s));
  }

  focusParticipant(alias: string | undefined): void {
    this.focused = alias;
    if (this.session) this.refresh(this.session);
  }

  async preview(
    container: HTMLElement,
    signal: AbortSignal,
    options?: IMeetingPreviewOptions,
  ): Promise<void> {
    const withMic = !!options?.microphone;
    if (this.destroyed) throw new Error('adapter destroyed');
    if (signal.aborted) return;
    if (this.session) throw { reason: 'other' } satisfies IMeetingFailure;
    const gen = this.gen;
    // Check, Hide, Check: the earlier one goes first.
    const earlier = this.previewSession ?? this.takeHeld();
    this.previewSession = undefined;
    if (earlier) void this.release(earlier);
    let s: ISession;
    try {
      s = await this.open(container.ownerDocument);
    } catch (e) {
      if (signal.aborted || this.destroyed) return;
      throw this.failureOf(e);
    }
    if (signal.aborted || this.destroyed || gen !== this.gen) {
      await this.release(s);
      return;
    }
    s.mode = 'preview';
    s.wanted = { video: true, audio: withMic };
    this.previewSession = s;
    signal.addEventListener(
      'abort',
      () => this.previewAborted(s, container, signal.reason),
      { once: true },
    );
    try {
      await new Promise<void>((resolve, reject) => {
        s.previewWait = { resolve, reject };
        void s.gone.then(resolve);
        const options: DailyCallOptions = {
          startVideoOff: false,
          startAudioOff: !withMic,
        };
        if (this.chosen.camera) options.videoSource = this.chosen.camera;
        if (withMic && this.chosen.microphone) {
          options.audioSource = this.chosen.microphone;
        }
        s.call.startCamera(options).then(
          () => {
            this.refresh(s);
            void this.refreshDevices(s);
            if (withMic && !s.closed) {
              s.call
                .startLocalAudioLevelObserver?.(100)
                ?.catch((e: unknown) =>
                  this.log('startLocalAudioLevelObserver', e, s),
                );
            }
          },
          (e: unknown) => {
            this.log('startCamera', e, s);
            const error = (e as { error?: { type?: string } } | null)?.error;
            reject(
              (error?.type
                ? cameraFailure(
                    error as { type: string },
                    s.wanted,
                    this.messages,
                  )
                : undefined) ?? { reason: 'other', retryable: true },
            );
          },
        );
      });
    } catch (failure) {
      s.previewWait = undefined;
      if (this.previewSession === s) this.level.set(undefined);
      if (this.previewSession === s) this.previewSession = undefined;
      await this.release(s);
      if (signal.aborted) return;
      throw failure;
    }
    s.previewWait = undefined;
    if (signal.aborted || s.closed) return;
    container.replaceChildren(s.stage.root);
    s.stage.resume();
  }

  private previewAborted(
    s: ISession,
    container: HTMLElement,
    reason: unknown,
  ): void {
    if (s.stage.root.parentNode === container) container.replaceChildren();
    if (this.previewSession !== s) return;
    this.level.set(undefined);
    this.previewSession = undefined;
    // Kept only once the picture showed: never `join` over a camera starting.
    if (reason === 'join' && !this.destroyed && !s.previewWait && !s.closed) {
      this.held = s;
      setTimeout(() => {
        if (this.held !== s) return;
        this.held = undefined;
        void this.release(s);
      });
      return;
    }
    void this.release(s);
  }

  private takeHeld(): ISession | undefined {
    const s = this.held;
    this.held = undefined;
    return s;
  }

  private load(): Promise<DailyApi> {
    this.loading ??= this.loader().catch((e: unknown) => {
      this.loading = undefined;
      this.log('load', e);
      throw {
        reason:
          typeof navigator !== 'undefined' && navigator.onLine === false
            ? 'offline'
            : 'provider-unavailable',
        retryable: true,
      } satisfies IMeetingFailure;
    });
    return this.loading;
  }

  /**
   * A new call object, its listeners and its stage, once the previous
   * `open()` of this adapter is settled and its caller has kept or let go of
   * its call object (Check camera, then Join, before daily-js has loaded).
   */
  private open(doc: Document, viewOnly = false): Promise<ISession> {
    const before = this.opening;
    const next = before.then(() => this.create(doc, viewOnly));
    // Resolves a turn after `next`: its caller (which awaits `next` itself)
    // runs first and releases a call object it no longer wants.
    this.opening = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private async create(doc: Document, viewOnly = false): Promise<ISession> {
    const daily = await this.load();
    await released;
    if (this.destroyed) throw new Error('adapter destroyed');
    if (!daily.supportedBrowser().supported) {
      throw {
        reason: 'provider-unavailable',
        retryable: false,
        message: this.messages.unsupportedBrowser,
      } satisfies IMeetingFailure;
    }
    if (daily.getCallInstance()) {
      // Not ours: daily-js allows one per page, and we never share it.
      this.log('open', new Error('another Daily call object is alive'));
      throw {
        reason: 'provider-unavailable',
        retryable: true,
      } satisfies IMeetingFailure;
    }
    const call = daily.createCallObject({
      // No 'unsafe-eval' in the host's CSP (see the README).
      dailyConfig: { avoidEval: true },
    });
    let endGone: () => void = noop;
    const gone = new Promise<void>((r) => (endGone = r));
    const s: ISession = {
      call,
      off: [],
      down: new Set(),
      gone,
      endGone,
      mode: 'preview',
      // Before `wire`: no device event can list devices for a viewer.
      viewOnly,
      wanted: { video: false, audio: false },
      joinedOnce: false,
      closed: false,
      deviceAsk: 0,
      ghostChecks: 0,
      ghostLogged: false,
      stage: new DailyStage(doc, {
        names: this.options.namesOnTiles ?? true,
        onPlayFailed: (kind, e) => this.log(`play ${kind}`, e, s),
      }),
    };
    this.wire(s);
    return s;
  }

  private on<T extends DailyEvent>(
    s: ISession,
    event: T,
    handler: (e: DailyEventObject<T>) => void,
  ): void {
    const h = (e: DailyEventObject<T>) => {
      if (s.closed) return;
      try {
        handler(e);
      } catch (err) {
        this.log(`on ${event}`, err, s);
      }
    };
    s.call.on(event, h);
    s.off.push(() => s.call.off(event, h));
  }

  private wire(s: ISession): void {
    const refresh = () => this.refresh(s);
    this.on(s, 'joined-meeting', () => this.markJoined(s));
    this.on(s, 'local-audio-level', (e) => {
      if (s === this.previewSession) this.level.set(e.audioLevel);
    });
    this.on(s, 'participant-joined', refresh);
    this.on(s, 'participant-updated', refresh);
    this.on(s, 'participant-left', (e) => {
      s.down.delete(`p2p:${e.participant?.session_id ?? ''}`);
      refresh();
      this.syncReconnecting(s);
    });
    this.on(s, 'track-started', refresh);
    this.on(s, 'track-stopped', refresh);
    this.on(s, 'started-camera', refresh);
    this.on(s, 'active-speaker-change', (e) => {
      s.speaker = e.activeSpeaker?.peerId;
      refresh();
    });
    this.on(s, 'network-connection', (e) => {
      const key =
        e.type === 'peer-to-peer' ? `p2p:${e.session_id ?? ''}` : e.type;
      if (e.event === 'interrupted') s.down.add(key);
      else if (e.event === 'connected') s.down.delete(key);
      this.syncReconnecting(s);
      // Back from an interruption: whatever happened meanwhile is in
      // Daily's snapshot, not in the events that reached us.
      if (e.event === 'connected') refresh();
    });
    this.on(s, 'network-quality-change', (e) => {
      if (s === this.session) this.onQuality(e.networkState);
    });
    this.on(s, 'available-devices-updated', () => void this.refreshDevices(s));
    this.on(s, 'selected-devices-updated', () => void this.refreshDevices(s));
    this.on(s, 'camera-error', (e) => {
      this.log('camera-error', e.error, s);
      if (s.previewWait) {
        const f = cameraFailure(e.error, s.wanted, this.messages);
        if (f) s.previewWait.reject(f);
        return;
      }
      if (s.mode === 'call' && this.state().status === 'joining') {
        const f = cameraFailure(e.error, s.wanted, this.messages);
        if (f) return this.endSession(s, { status: 'failed', ...f });
      }
      if (s.mode === 'call' && s === this.session) {
        const f = cameraFailure(
          e.error,
          { video: true, audio: false },
          this.messages,
        );
        if (f) {
          this.cameraAsked = false;
          this.camProblem.set(f);
        }
      }
      refresh();
    });
    this.on(s, 'nonfatal-error', (e) => {
      this.log(`nonfatal-error ${e.type}`, e, s);
      if (e.type === 'input-settings-error') void this.refreshDevices(s);
    });
    this.on(s, 'error', (e) => {
      this.log('error', e, s);
      if (s.mode === 'call' && !s.joinedOnce) {
        this.logRefusal(s, e.error?.type);
      }
      // Daily's message is the one field that tells a displaced device from
      // the other ejects ("Duplicate user_id" vs "Meeting has ended").
      const next = fatalState(
        e.error?.type,
        s.joinedOnce,
        e.error?.msg || e.errorMsg,
      );
      if (s.previewWait) {
        s.previewWait.reject(
          next.status === 'failed'
            ? { reason: next.reason, retryable: next.retryable }
            : { reason: 'other' },
        );
        return;
      }
      // Daily has ended the call itself: say so now, not after destroy().
      this.endSession(s, next, true);
    });
    this.on(s, 'left-meeting', () => {
      // Not ours (ours detach first): the call ended around the person.
      if (s.mode === 'call') {
        this.endSession(s, { status: 'left', cause: 'ended' });
      }
    });
  }

  /**
   * Keeps the roster true to Daily's snapshot (`participants()`), whatever
   * events were missed: on the page being shown again, on the browser
   * coming back online, and every `DAILY_ROSTER_CHECK_MS` while in the call
   * (plus every reconnect, in `wire`). Stops when the session is released.
   */
  private watchRoster(s: ISession, doc: Document): void {
    const win = doc.defaultView;
    const now = () => {
      if (s.joinedOnce) this.refresh(s);
    };
    const onVisible = () => {
      if (doc.visibilityState !== 'hidden') now();
    };
    doc.addEventListener('visibilitychange', onVisible);
    win?.addEventListener('online', now);
    const timer = setInterval(() => this.checkRoster(s), DAILY_ROSTER_CHECK_MS);
    s.off.push(() => {
      clearInterval(timer);
      doc.removeEventListener('visibilitychange', onVisible);
      win?.removeEventListener('online', now);
    });
  }

  /** The periodic check: redraws only when the snapshot has other people. */
  private checkRoster(s: ISession): void {
    if (s.closed || s !== this.session || !s.joinedOnce) return;
    let all: DailyParticipant[];
    try {
      all = Object.values(s.call.participants() ?? {});
    } catch (e) {
      this.log('participants', e, s);
      return;
    }
    const ids = new Set(all.map((p) => p.session_id || participantKey(p)));
    const drawn = s.stage.drawn();
    if (ids.size !== drawn.size || [...ids].some((id) => !drawn.has(id))) {
      this.refresh(s);
    }
    this.checkCounts(s, all.length);
  }

  /**
   * Diagnostics only: Daily's own list against its server count. When they
   * disagree for `GHOST_CHECKS` checks in a row, log it once per call (a
   * person kept in Daily's own snapshot cannot be told from a real one here).
   */
  private checkCounts(s: ISession, listed: number): void {
    let present: number | undefined;
    try {
      present = s.call.participantCounts?.()?.present;
    } catch {
      return;
    }
    if (typeof present !== 'number' || present === listed) {
      s.ghostChecks = 0;
      return;
    }
    if (++s.ghostChecks < GHOST_CHECKS || s.ghostLogged) return;
    s.ghostLogged = true;
    this.log('roster', {
      type: 'mismatch',
      msg: `participants() lists ${listed}, participantCounts().present is ${present}`,
    });
  }

  /**
   * Diagnostics only: a join Daily refused, with how old the credential was
   * (when the host said when it was issued) and Daily's error type. Never
   * the credential.
   */
  private logRefusal(s: ISession, type: string | undefined): void {
    const age =
      s.issuedAt === undefined
        ? 'unknown'
        : `${((Date.now() - s.issuedAt) / 1000).toFixed(1)} s`;
    this.log(
      'join refused',
      { type: type || 'unknown', msg: `entry age ${age}` },
      s,
    );
  }

  private markJoined(s: ISession): void {
    if (s !== this.session || s.closed) return;
    s.joinedOnce = true;
    if (this.state().status === 'joining') this.state.set({ status: 'joined' });
    if (!this.receiving) this.applyReceiving(s);
    this.refresh(s);
    this.syncReconnecting(s);
  }

  private syncReconnecting(s: ISession): void {
    if (s !== this.session || s.closed) return;
    const status = this.state().status;
    if (s.down.size && status === 'joined') {
      this.state.set({ status: 'reconnecting' });
    } else if (!s.down.size && status === 'reconnecting') {
      this.state.set({ status: 'joined' });
    }
  }

  private onQuality(networkState: string | undefined): void {
    if (networkState === 'bad') {
      if (this.poorTimer || this.quality() === 'poor') return;
      this.poorTimer = setTimeout(() => {
        this.poorTimer = undefined;
        if (this.session) this.quality.set('poor');
      }, this.options.poorConnectionAfterMs ?? 4000);
      return;
    }
    clearTimeout(this.poorTimer);
    this.poorTimer = undefined;
    if (networkState) this.quality.set('good');
  }

  /** Daily's participants into the room's signals and the stage. */
  private refresh(s: ISession): void {
    if (s.closed) return;
    let all: DailyParticipant[];
    try {
      all = Object.values(s.call.participants() ?? {});
    } catch (e) {
      this.log('participants', e, s);
      return;
    }
    const ordered = [
      ...all.filter((p) => p.local),
      ...all.filter((p) => !p.local),
    ];
    const local = ordered.find((p) => p.local);
    if (s.mode === 'preview') {
      s.stage.render(
        local ? [this.tile(local, local.session_id, '', false)] : [],
      );
      if (!s.previewWait || !local) return;
      if (trackShown(local.tracks?.video)) return s.previewWait.resolve();
      const blocked = blockedTrackFailure(local.tracks?.video, this.messages);
      if (blocked) {
        this.log('preview', {
          type: 'blocked',
          msg: JSON.stringify(local.tracks?.video?.blocked ?? {}),
        });
        s.previewWait.reject(blocked);
      }
      return;
    }
    if (s !== this.session) return;
    const list = toParticipants(ordered, s.speaker, this.name);
    this.people.set(list);
    if (local) {
      const video = local.tracks?.video;
      // A camera asked for and not settled yet: the old `off`/`blocked`
      // snapshot is not Daily's answer (a camera-error is).
      const settling =
        this.cameraAsked &&
        (!video || video.state === 'off' || video.state === 'blocked');
      if (!settling) {
        if (trackOn(video)) this.cameraAsked = false;
        this.camera.set(trackOn(video));
        const blocked = blockedTrackFailure(video, this.messages);
        if (blocked) this.camProblem.set(blocked);
      }
      this.sending.set(video?.state === 'playable');
      this.mic.set(trackOn(local.tracks?.audio));
    }
    s.stage.render(
      ordered.map((p, i) =>
        this.tile(
          p,
          list[i].alias,
          list[i].displayName,
          list[i].isActiveSpeaker,
        ),
      ),
      this.focused,
    );
  }

  private tile(
    p: DailyParticipant,
    key: string,
    name: string,
    speaking: boolean,
  ): IDailyTile {
    const video = p.tracks?.video;
    const audio = p.tracks?.audio;
    // Not receiving (a cut-off device): nothing of anyone else plays.
    if (!p.local && !this.receiving) {
      return {
        sessionId: p.session_id || participantKey(p),
        key,
        name,
        isLocal: false,
        video: undefined,
        audio: undefined,
        speaking,
      };
    }
    return {
      sessionId: p.session_id || participantKey(p),
      key,
      name,
      isLocal: !!p.local,
      video: trackShown(video) ? video.persistentTrack : undefined,
      audio:
        !p.local && audio?.persistentTrack && trackOn(audio)
          ? audio.persistentTrack
          : undefined,
      speaking,
    };
  }

  private async refreshDevices(s: ISession): Promise<void> {
    // A viewer has no device choice to offer: never list devices.
    if (s.viewOnly) return;
    const ask = ++s.deviceAsk;
    try {
      const [{ devices }, selected] = await Promise.all([
        s.call.enumerateDevices(),
        s.call.getInputDevices(),
      ]);
      // A slower, older answer never overwrites a newer one.
      if (s.closed || ask !== s.deviceAsk) return;
      this.deviceState.set(
        toDevices(devices ?? [], {
          camera: this.chosen.camera
            ? { deviceId: this.chosen.camera }
            : (selected?.camera as { deviceId?: string }),
          mic: this.chosen.microphone
            ? { deviceId: this.chosen.microphone }
            : (selected?.mic as { deviceId?: string }),
          speaker: this.chosen.speaker
            ? { deviceId: this.chosen.speaker }
            : (selected?.speaker as { deviceId?: string }),
        }),
      );
    } catch (e) {
      if (!s.closed) this.log('devices', e, s);
    }
  }

  private applySpeaker(s: ISession, id: string): void {
    s.stage.setSink(id);
    s.call
      .setOutputDeviceAsync({ outputDeviceId: id })
      .catch((e) => this.log('setOutputDeviceAsync', e, s));
  }

  /**
   * Ends a session that Daily (or a failed join) ended, then shows `next`:
   * once it is released, or at once when Daily has already ended the call
   * (`now`), so the room never shows a dead call while destroy() settles.
   */
  private endSession(
    s: ISession,
    next: MeetingConnectionState,
    now = false,
  ): void {
    if (s.closed) return;
    const gen = this.gen;
    if (this.session === s) this.session = undefined;
    const show = () => {
      if (gen !== this.gen || this.destroyed || this.session) return;
      this.state.set(next);
      this.afterCall();
    };
    const released = this.release(s);
    if (now) show();
    s.finish = now ? released : released.then(show);
  }

  /**
   * Lets the call object go: listeners off, stage emptied, `destroy()` (it
   * leaves the call when one is on and releases the camera and microphone).
   * Idempotent; resolves when Daily confirms or after a bounded wait.
   */
  private release(s: ISession): Promise<void> {
    if (s.closed) return s.finish ?? Promise.resolve();
    s.closed = true;
    s.credential = undefined;
    s.previewWait = undefined;
    for (const off of s.off.splice(0)) {
      try {
        off();
      } catch {
        /* the call object is going anyway */
      }
    }
    s.stage.clear();
    s.endGone();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const done = Promise.race([
      Promise.resolve()
        .then(() => s.call.destroy())
        .catch((e: unknown) => this.log('destroy', e)),
      new Promise<void>((r) => {
        timer = setTimeout(() => {
          this.log('destroy', new Error('destroy did not settle in time'));
          r();
        }, RELEASE_TIMEOUT_MS);
      }),
    ]).finally(() => clearTimeout(timer));
    chainRelease(done);
    s.finish = done;
    return done;
  }

  private afterCall(): void {
    clearTimeout(this.poorTimer);
    this.poorTimer = undefined;
    this.people.set([]);
    this.quality.set(undefined);
    this.camera.set(false);
    this.sending.set(false);
    this.camProblem.set(undefined);
    this.cameraAsked = false;
    clearTimeout(this.cameraSettleTimer);
    this.cameraSettleTimer = undefined;
    this.mic.set(false);
  }

  private settle(gen: number, next: MeetingConnectionState): void {
    if (gen !== this.gen || this.destroyed) return;
    this.state.set(next);
    this.afterCall();
  }

  private failureOf(e: unknown): IMeetingFailure {
    if (isFailure(e)) return e;
    this.log('open', e);
    return { reason: 'provider-unavailable', retryable: true };
  }

  private safely(op: string, s: ISession, fn: () => unknown): void {
    try {
      fn();
    } catch (e) {
      this.log(op, e, s);
    }
  }

  /** Logs a redacted description only: never a token or a URL's query. */
  private log(op: string, error: unknown, s?: ISession): void {
    const safe = describeDailyError(
      op,
      error,
      s?.credential ? [s.credential] : [],
    );
    try {
      this.logger.logError(safe, `DailyRoomAdapter: ${op}`, { show: false });
    } catch {
      /* a logger must never break the call */
    }
  }
}

/** Daily's error type on a rejected `join()` (`{error: {type}}` or `{type}`), if any. */
function dailyErrorType(e: unknown): string | undefined {
  if (!e || typeof e !== 'object') return undefined;
  const o = e as { type?: unknown; error?: { type?: unknown } };
  const t = o.error?.type ?? o.type;
  return typeof t === 'string' && t ? t : undefined;
}
