// Test helper (not a spec file): an in-memory stand-in for daily-js, only
// the surface `DailyRoomAdapter` uses, with the documented semantics
// (docs.daily.co, daily-js 0.94): one call object per page until
// `destroy()` resolves; `startCamera()` before `join()` keeps the tracks;
// events arrive after the call that caused them (a microtask later); a
// fatal `error` carries Daily's real type and words (`DAILY_ERRORS`, as
// recorded against real Daily) and no `left-meeting` follows it (real
// Daily sends `left-meeting` only for our own leave); methods throw after
// `destroy()`; `participants()` keys remote people by `session_id`; a
// track's `persistentTrack` stays while its `state` changes. Nothing here
// touches a device or the network.
import type {
  DailyCallOptions,
  DailyEvent,
  DailyFactoryOptions,
  DailyParticipant,
  DailyTrackState,
} from '@daily-co/daily-js';
import type { DailyApi, DailyCallPort } from '@sneat/extension-meetingus-ui/daily';

let nextTrack = 1;

export class FakeTrack {
  readonly id = `track-${nextTrack++}`;
  readyState: 'live' | 'ended' = 'live';
  enabled = true;
  constructor(
    readonly kind: 'audio' | 'video',
    readonly label = `${kind} device`,
  ) {}
  stop(): void {
    this.readyState = 'ended';
  }
}

export type DeviceScript = 'ok' | 'denied' | 'missing' | 'in-use';

type Handler = (e: Record<string, unknown>) => void;

export interface IRemote {
  session_id: string;
  user_id: string;
  user_name: string;
  audio?: boolean;
  video?: boolean;
}

const tick = () => new Promise<void>((r) => setTimeout(r));

/**
 * The fatal errors real Daily sent (daily-js 0.94.0, 2026-11-13, see
 * docs/daily-qualification.md): `error.msg` and the event's `errorMsg`, word
 * for word. Every eject but a displaced device reads "Meeting has ended".
 */
export const DAILY_ERRORS = {
  /** The same `user_id` joined elsewhere (`enforce_unique_user_ids`). */
  displaced: {
    type: 'ejected',
    msg: 'Duplicate user_id',
    errorMsg: 'Duplicate user_id',
  },
  /**
   * In the call: a server eject, a ban, the room's `exp` passing (with
   * `eject_at_room_exp`) or the token's (with `eject_at_token_exp`). At
   * join: a banned user's entry.
   */
  ejected: {
    type: 'ejected',
    msg: 'Meeting has ended',
    errorMsg: 'Meeting has ended',
  },
  /** The room was deleted (how the server closes a call). */
  roomDeleted: {
    type: 'no-room',
    msg: 'Exiting meeting because room was deleted',
    errorMsg: 'Meeting has ended',
  },
  /** At join, after the room's `exp`. */
  roomExpired: {
    type: 'exp-room',
    msg: 'This room is no longer available',
    errorMsg: 'This room is no longer available',
  },
  /** At join, with a token past its `exp`. */
  tokenExpired: {
    type: 'exp-token',
    msg: 'This meeting is no longer available',
    errorMsg: 'This meeting is no longer available',
  },
  /** At join, with `max_participants` reached. */
  full: {
    type: 'meeting-full',
    msg: 'Meeting is full',
    errorMsg: 'Meeting is full',
  },
  /**
   * Signalling gone for good after about 22 s of trying to reconnect (a real
   * device, Wi-Fi off 20 s, 2026-11-13: "signaling connection failed (on
   * reconnect)", ~11.5 s after `reconnecting`).
   */
  connectionLost: {
    type: 'connection-error',
    msg: 'signaling connection failed',
    errorMsg: 'signaling connection failed',
    details: { on: 'reconnect' },
  },
} as const satisfies Record<
  string,
  { type: string; msg: string; errorMsg: string; details?: object }
>;

export type DailyErrorName = keyof typeof DAILY_ERRORS;

/** The methods a call object of the adapter may ever call. */
export const DAILY_METHODS_USED = new Set([
  'join',
  'destroy',
  'participants',
  'participantCounts',
  'setLocalAudio',
  'setLocalVideo',
  'startCamera',
  'setInputDevicesAsync',
  'setOutputDeviceAsync',
  'enumerateDevices',
  'getInputDevices',
  'on',
  'off',
  'updateParticipants',
  'setSubscribeToTracksAutomatically',
  // The setup check's microphone level (optional on the port).
  'startLocalAudioLevelObserver',
  'stopLocalAudioLevelObserver',
]);

export class FakeDailyCall {
  readonly listeners = new Map<string, Set<Handler>>();
  destroyed = false;
  meetingState = 'new';
  joinOptions: DailyCallOptions | undefined;
  startCameraOptions: DailyCallOptions | undefined;
  /** Every method name read on this call object, through the proxy. */
  readonly accessed = new Set<string>();
  readonly local: {
    session_id: string;
    user_id: string;
    user_name: string;
    video?: FakeTrack;
    audio?: FakeTrack;
    videoOn: boolean;
    audioOn: boolean;
    videoBlocked?: DailyTrackState['blocked'];
    audioBlocked?: DailyTrackState['blocked'];
  };
  readonly remotes = new Map<
    string,
    IRemote & { tracks: Record<string, FakeTrack> }
  >();
  selected = { camera: 'cam-1', mic: 'mic-1', speaker: 'spk-1' };
  outputDeviceId: string | undefined;
  private destroyDone: Promise<void> | undefined;

  constructor(
    readonly daily: FakeDaily,
    readonly factoryOptions: DailyFactoryOptions | undefined,
  ) {
    this.local = {
      session_id: `local-${daily.created}`,
      user_id: '',
      user_name: '',
      videoOn: false,
      audioOn: false,
    };
  }

  // ---- the daily-js surface -------------------------------------------

  on(event: DailyEvent, handler: Handler) {
    this.alive();
    let set = this.listeners.get(event);
    if (!set) this.listeners.set(event, (set = new Set()));
    set.add(handler);
    return this;
  }

  off(event: DailyEvent, handler: Handler) {
    this.listeners.get(event)?.delete(handler);
    return this;
  }

  /** Daily's server-side counts; `present` counts everyone, you included. */
  participantCounts(): { present: number; hidden: number } {
    this.alive();
    return {
      present: this.daily.presentOverride ?? this.remotes.size + 1,
      hidden: 0,
    };
  }

  participants(): Record<string, DailyParticipant> {
    this.alive();
    this.daily.participantsReads++;
    const out: Record<string, DailyParticipant> = {
      local: this.localParticipant(),
    };
    for (const r of this.remotes.values())
      out[r.session_id] = this.remoteParticipant(r);
    return out;
  }

  /** The local audio level observer runs (the setup check). */
  levelObserver = false;

  async startLocalAudioLevelObserver(interval?: number) {
    this.alive();
    void interval;
    this.levelObserver = true;
  }

  stopLocalAudioLevelObserver() {
    this.levelObserver = false;
  }

  /** Daily's `local-audio-level` event, as its observer sends it. */
  emitAudioLevel(audioLevel: number) {
    if (this.levelObserver) this.emit('local-audio-level', { audioLevel });
  }

  async startCamera(options: DailyCallOptions = {}) {
    this.alive();
    this.startCameraOptions = options;
    if (this.daily.startCameraRejects) {
      await tick();
      throw {
        error: { type: 'permissions', msg: 'denied', blockedMedia: ['video'] },
      };
    }
    if (this.daily.startCameraHangs) return new Promise<never>(() => undefined);
    await tick();
    this.alive();
    this.acquire(!options.startVideoOff, !options.startAudioOff);
    this.emit('started-camera', {});
    this.emitLocalUpdated();
    return this.getInputDevicesSync();
  }

  async join(options: DailyCallOptions = {}) {
    this.alive();
    this.joinOptions = options;
    this.meetingState = 'joining-meeting';
    this.local.user_id = this.daily.tokenUserId;
    this.local.user_name = this.daily.tokenUserName;
    if (!this.local.video && !this.local.audio) {
      this.acquire(!options.startVideoOff, !options.startAudioOff);
    }
    // Tracks kept from startCamera() stay as they were (per the docs, a
    // later startAudioOff has no effect); the caller sets them itself.
    await (this.daily.joinGate ?? tick());
    if (this.destroyed) throw new Error('call object destroyed');
    const outcome = this.daily.nextJoin;
    this.daily.nextJoin = 'ok';
    if (outcome === 'hang') return new Promise<never>(() => undefined);
    if (outcome === 'reject')
      throw new Error(`join failed for ${options.url}?t=${options.token}`);
    if (outcome !== 'ok') {
      if ('daily' in outcome) {
        this.dailyError(outcome.daily);
        throw new Error(`fatal ${DAILY_ERRORS[outcome.daily].type}`);
      }
      this.fatal(
        outcome.fatal,
        outcome.msg ?? `fatal ${outcome.fatal} token=${options.token}`,
      );
      throw new Error(`fatal ${outcome.fatal}`);
    }
    this.meetingState = 'joined-meeting';
    for (const r of this.daily.waiting) this.addRemoteSilently(r);
    this.emit('joined-meeting', { participants: this.participants() });
    return this.participants();
  }

  destroy(): Promise<void> {
    if (this.destroyDone) return this.destroyDone;
    const run = async () => {
      if (this.daily.destroyGate) await this.daily.destroyGate;
      await tick();
      if (this.meetingState === 'joined-meeting') {
        this.meetingState = 'left-meeting';
        this.emit('left-meeting', {});
      }
      this.local.video?.stop();
      this.local.audio?.stop();
      this.destroyed = true;
      this.emit('call-instance-destroyed', {});
      this.listeners.clear();
    };
    this.destroyDone = run();
    return this.destroyDone;
  }

  /** Remote tracks are subscribed (`updateParticipants` '*' setSubscribedTracks). */
  subscribed = true;
  /** `setSubscribeToTracksAutomatically`. */
  autoSubscribe = true;
  /** A held camera acquisition (`FakeDaily.holdCameraAcquire`). */
  private pendingCamera: (() => void) | undefined;

  updateParticipants(
    updates: Record<string, { setSubscribedTracks?: unknown }>,
  ) {
    this.alive();
    const all = updates['*']?.setSubscribedTracks;
    if (all !== undefined) {
      this.subscribed = all !== false;
      void tick().then(() => {
        for (const r of this.remotes.values()) {
          this.emit('participant-updated', {
            participant: this.remoteParticipant(r),
          });
        }
      });
    }
    return this;
  }

  setSubscribeToTracksAutomatically(enabled: boolean) {
    this.alive();
    this.autoSubscribe = enabled;
    return this;
  }

  /** The held camera acquisition completes (see `holdCameraAcquire`). */
  finishCameraAcquire(): void {
    const done = this.pendingCamera;
    this.pendingCamera = undefined;
    done?.();
  }

  /**
   * The browser takes the camera away in the call (permission revoked, or
   * the device unplugged): the local video reads `blocked`.
   */
  loseCamera(by: 'byPermissions' | 'byDeviceMissing' = 'byPermissions'): void {
    this.local.video?.stop();
    this.local.video = undefined;
    this.local.videoOn = false;
    this.local.videoBlocked = { [by]: true } as DailyTrackState['blocked'];
    this.emitLocalUpdated();
  }

  setLocalVideo(on: boolean) {
    this.alive();
    if (on && this.daily.holdCameraAcquire) {
      this.daily.holdCameraAcquire = false;
      this.pendingCamera = () => this.setLocalVideo(true);
      return this;
    }
    if (on && this.daily.camera !== 'ok') {
      void tick().then(() => this.cameraError(['video']));
      return this;
    }
    if (on && (!this.local.video || this.local.video.readyState === 'ended')) {
      this.local.video = this.daily.track('video');
      this.local.videoBlocked = undefined;
    }
    this.local.videoOn = on;
    void tick().then(() => this.emitLocalUpdated());
    return this;
  }

  setLocalAudio(on: boolean) {
    this.alive();
    if (on && this.daily.mic !== 'ok') {
      void tick().then(() => this.cameraError(['audio']));
      return this;
    }
    if (on && (!this.local.audio || this.local.audio.readyState === 'ended')) {
      this.local.audio = this.daily.track('audio');
    }
    this.local.audioOn = on;
    void tick().then(() => this.emitLocalUpdated());
    return this;
  }

  async enumerateDevices() {
    this.alive();
    // The list as it was when asked; the answer may come late.
    const list = this.daily.deviceList.map((d) => ({ ...d, toJSON: () => d }));
    const delay = this.daily.enumerateDelays.shift();
    await (delay ? new Promise((r) => setTimeout(r, delay)) : tick());
    return { devices: list };
  }

  async getInputDevices() {
    this.alive();
    return this.getInputDevicesSync();
  }

  async setInputDevicesAsync(devices: {
    videoDeviceId?: string | false | null;
    audioDeviceId?: string | false | null;
  }) {
    this.alive();
    await tick();
    const known = (id: string) =>
      this.daily.deviceList.some((d) => d.deviceId === id);
    if (typeof devices.videoDeviceId === 'string') {
      if (!known(devices.videoDeviceId))
        throw new Error(`no device ${devices.videoDeviceId}`);
      this.selected.camera = devices.videoDeviceId;
      if (this.local.video) {
        this.local.video.stop();
        this.local.video = this.daily.track('video');
      }
    }
    if (typeof devices.audioDeviceId === 'string') {
      if (!known(devices.audioDeviceId))
        throw new Error(`no device ${devices.audioDeviceId}`);
      this.selected.mic = devices.audioDeviceId;
      if (this.local.audio) {
        this.local.audio.stop();
        this.local.audio = this.daily.track('audio');
      }
    }
    this.emit('selected-devices-updated', {
      devices: this.getInputDevicesSync(),
    });
    this.emitLocalUpdated();
    return this.getInputDevicesSync();
  }

  async setOutputDeviceAsync(audioDevice: { outputDeviceId: string }) {
    this.alive();
    this.outputDeviceId = audioDevice.outputDeviceId;
    this.selected.speaker = audioDevice.outputDeviceId;
    return this.getInputDevicesSync();
  }

  // ---- scripting from tests -------------------------------------------

  emit(event: string, payload: Record<string, unknown>): void {
    for (const h of [...(this.listeners.get(event) ?? [])]) {
      h({ action: event, callClientId: 'fake', ...payload });
    }
  }

  addRemote(r: IRemote): void {
    const added = this.addRemoteSilently(r);
    const p = this.remoteParticipant(added);
    this.emit('participant-joined', { participant: p });
    for (const type of ['audio', 'video'] as const) {
      const t = added.tracks[type];
      if (t) this.emit('track-started', { participant: p, track: t, type });
    }
  }

  updateRemote(sessionId: string, patch: Partial<IRemote>): void {
    const r = this.remotes.get(sessionId);
    if (!r) return;
    Object.assign(r, patch);
    this.emit('participant-updated', {
      participant: this.remoteParticipant(r),
    });
  }

  removeRemote(sessionId: string): void {
    const r = this.remotes.get(sessionId);
    if (!r) return;
    this.remotes.delete(sessionId);
    this.emit('participant-left', { participant: this.remoteParticipant(r) });
  }

  /**
   * Daily's own snapshot (`participants()`) drops the person, but no
   * `participant-left` reaches this page: what a tab frozen while the laptop
   * lid was closed (or a signalling reconnect) misses.
   */
  dropRemoteSilently(sessionId: string): void {
    this.remotes.delete(sessionId);
  }

  speak(sessionId: string): void {
    this.emit('active-speaker-change', {
      activeSpeaker: { peerId: sessionId },
    });
  }

  network(
    type: 'signaling' | 'sfu' | 'peer-to-peer',
    event: 'interrupted' | 'connected',
    sessionId?: string,
  ): void {
    this.emit('network-connection', { type, event, session_id: sessionId });
  }

  /** Daily's `networkState` values (daily-js 0.94 types). */
  quality(networkState: 'good' | 'warning' | 'bad' | 'unknown'): void {
    this.emit('network-quality-change', {
      networkState,
      networkStateReasons: [],
    });
  }

  /**
   * A fatal error: the call ends, tracks stop. Only `error` is sent (real
   * Daily sends no `left-meeting` after it); `errorMsg` defaults to `msg`.
   */
  fatal(
    type: string,
    msg = `fatal ${type}`,
    errorMsg = msg,
    details?: object,
  ): void {
    this.meetingState = 'error';
    this.local.video?.stop();
    this.local.audio?.stop();
    this.emit('error', {
      errorMsg,
      error: details ? { type, msg, details } : { type, msg },
    });
  }

  /** One of the fatal errors real Daily sent, word for word. */
  dailyError(name: DailyErrorName): void {
    const e: { type: string; msg: string; errorMsg: string; details?: object } =
      DAILY_ERRORS[name];
    this.fatal(e.type, e.msg, e.errorMsg, e.details);
  }

  cameraError(media: ('video' | 'audio')[], type?: string): void {
    const script = media.includes('audio') ? this.daily.mic : this.daily.camera;
    const t =
      type ??
      (script === 'missing'
        ? 'not-found'
        : script === 'in-use'
          ? 'cam-in-use'
          : 'permissions');
    const error =
      t === 'permissions'
        ? {
            type: t,
            msg: 'Permissions denied',
            blockedBy: 'user',
            blockedMedia: media,
          }
        : t === 'not-found'
          ? { type: t, msg: 'No device found.', missingMedia: media }
          : { type: t, msg: 'in use' };
    this.emit('camera-error', { error, errorMsg: { errorMsg: error.msg } });
  }

  // ---- internals --------------------------------------------------------

  private alive(): void {
    if (this.destroyed)
      throw new Error('call object destroyed: method called after destroy()');
  }

  private acquire(video: boolean, audio: boolean): void {
    const blocked = (s: DeviceScript) =>
      s === 'denied'
        ? { byPermissions: true }
        : s === 'missing'
          ? { byDeviceMissing: true }
          : s === 'in-use'
            ? { byDeviceInUse: true }
            : undefined;
    const failed: ('video' | 'audio')[] = [];
    if (video) {
      if (this.daily.camera === 'ok') {
        this.local.video = this.daily.track('video');
        this.local.videoOn = true;
      } else {
        this.local.videoBlocked = blocked(this.daily.camera);
        failed.push('video');
      }
    }
    if (audio) {
      if (this.daily.mic === 'ok') {
        this.local.audio = this.daily.track('audio');
        this.local.audioOn = true;
      } else {
        this.local.audioBlocked = blocked(this.daily.mic);
        failed.push('audio');
      }
    }
    for (const m of failed) this.cameraError([m]);
  }

  private trackState(
    on: boolean,
    track: FakeTrack | undefined,
    blocked: DailyTrackState['blocked'],
  ): DailyTrackState {
    if (blocked && !track)
      return { subscribed: true, state: 'blocked', blocked };
    if (!track)
      return { subscribed: true, state: 'off', off: { byUser: true } };
    return {
      subscribed: true,
      state: on && track.readyState === 'live' ? 'playable' : 'off',
      off: on ? undefined : { byUser: true },
      track: on ? (track as unknown as MediaStreamTrack) : undefined,
      persistentTrack: track as unknown as MediaStreamTrack,
    };
  }

  private localParticipant(): DailyParticipant {
    return {
      session_id: this.local.session_id,
      user_id: this.local.user_id || this.local.session_id,
      user_name: this.local.user_name,
      local: true,
      owner: false,
      tracks: {
        audio: this.trackState(
          this.local.audioOn,
          this.local.audio,
          this.local.audioBlocked,
        ),
        video: this.trackState(
          this.local.videoOn,
          this.local.video,
          this.local.videoBlocked,
        ),
      },
    } as unknown as DailyParticipant;
  }

  private remoteParticipant(
    r: IRemote & { tracks: Record<string, FakeTrack> },
  ): DailyParticipant {
    return {
      session_id: r.session_id,
      user_id: r.user_id || r.session_id,
      user_name: r.user_name,
      local: false,
      owner: false,
      tracks: {
        audio: this.subscribed
          ? this.trackState(r.audio !== false, r.tracks['audio'], undefined)
          : { subscribed: false, state: 'off', off: { byUser: false } },
        video: this.subscribed
          ? this.trackState(r.video !== false, r.tracks['video'], undefined)
          : { subscribed: false, state: 'off', off: { byUser: false } },
      },
    } as unknown as DailyParticipant;
  }

  private addRemoteSilently(r: IRemote) {
    const added = {
      ...r,
      // Remote media: never counted as this device capturing.
      tracks: {
        audio: this.daily.remoteTrack(r, 'audio'),
        video: this.daily.remoteTrack(r, 'video'),
      },
    };
    this.remotes.set(r.session_id, added);
    return added;
  }

  private emitLocalUpdated(): void {
    if (this.destroyed) return;
    this.emit('participant-updated', { participant: this.localParticipant() });
  }

  private getInputDevicesSync() {
    const find = (id: string) =>
      this.daily.deviceList.find((d) => d.deviceId === id) ?? {};
    return {
      camera: find(this.selected.camera),
      mic: find(this.selected.mic),
      speaker: find(this.selected.speaker),
    };
  }
}

/** The daily-js default export, faked: a factory with the one-per-page rule. */
export class FakeDaily implements DailyApi {
  supported = true;
  camera: DeviceScript = 'ok';
  mic: DeviceScript = 'ok';
  startCameraRejects = false;
  startCameraHangs = false;
  /**
   * `setLocalVideo(true)` does not change the snapshot until
   * `call.finishCameraAcquire()`: the local video still reads as it was
   * (`blocked`, say) while Daily re-acquires the camera, as real daily-js does.
   */
  holdCameraAcquire = false;
  nextJoin:
    | 'ok'
    | 'reject'
    | 'hang'
    | { fatal: string; msg?: string }
    | { daily: DailyErrorName } = 'ok';
  /**
   * Makes the tracks (a page in a real browser passes real ones, so the
   * stage can play them). Left out: `FakeTrack`.
   */
  makeTrack?: (kind: 'audio' | 'video', remote?: IRemote) => FakeTrack;
  joinGate: Promise<void> | undefined;
  /** Milliseconds each next `enumerateDevices()` answer takes (then a tick). */
  enumerateDelays: number[] = [];
  destroyGate: Promise<void> | undefined;
  /** The server-issued identity the token carries. */
  tokenUserId = 'AbCdEfGhIjKlMnOpQrStUvWxYz012345-1';
  tokenUserName = '';
  /** People already in the room when the local user joins. */
  waiting: IRemote[] = [];
  /** `participantCounts().present` as Daily's server says it; left out, the snapshot's. */
  presentOverride: number | undefined;
  /** How often any call object's `participants()` was read. */
  participantsReads = 0;
  deviceList = [
    {
      deviceId: 'cam-1',
      kind: 'videoinput',
      label: 'Front camera',
      groupId: 'g1',
    },
    { deviceId: 'cam-2', kind: 'videoinput', label: '', groupId: 'g2' },
    {
      deviceId: 'mic-1',
      kind: 'audioinput',
      label: 'Built-in microphone',
      groupId: 'g1',
    },
    {
      deviceId: 'spk-1',
      kind: 'audiooutput',
      label: 'Speakers',
      groupId: 'g1',
    },
  ] as MediaDeviceInfo[];
  readonly calls: FakeDailyCall[] = [];
  readonly tracks: FakeTrack[] = [];
  created = 0;
  /** A call object made outside the adapter (another widget on the page). */
  foreign = false;

  createCallObject(options?: DailyFactoryOptions): DailyCallPort {
    if (this.getCallInstance())
      throw new Error('Duplicate DailyIframe instances are not allowed');
    this.created++;
    const call = new FakeDailyCall(this, options);
    this.calls.push(call);
    return new Proxy(call, {
      get(target, prop, receiver) {
        const v = Reflect.get(target, prop, receiver);
        if (typeof prop === 'string' && typeof v === 'function')
          target.accessed.add(prop);
        return typeof v === 'function' ? v.bind(target) : v;
      },
    }) as unknown as DailyCallPort;
  }

  supportedBrowser() {
    return { supported: this.supported };
  }

  getCallInstance(): unknown {
    if (this.foreign) return {};
    return this.calls.find((c) => !c.destroyed);
  }

  track(kind: 'audio' | 'video'): FakeTrack {
    const t = this.makeTrack?.(kind) ?? new FakeTrack(kind);
    this.tracks.push(t);
    return t;
  }

  /** A remote person's track: never counted as this device capturing. */
  remoteTrack(r: IRemote, kind: 'audio' | 'video'): FakeTrack {
    return this.makeTrack?.(kind, r) ?? new FakeTrack(kind);
  }

  /** The call object in use now. */
  get call(): FakeDailyCall {
    return this.calls[this.calls.length - 1];
  }

  /** A camera or microphone is still capturing. */
  capturing(): boolean {
    return this.tracks.some((t) => t.readyState === 'live');
  }

  liveCalls(): number {
    return this.calls.filter((c) => !c.destroyed).length;
  }
}
