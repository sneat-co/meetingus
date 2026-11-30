import type { DailyParticipant } from '@daily-co/daily-js';
import {
  DailyRoomAdapter,
  DailyRoomAdapterOptions,
} from '@sneat/extension-meetingus-ui/daily';
// Internal to the daily entry (not exported): tested by path.
import {
  cameraFailure,
  dailyRoomUrl,
  describeDailyError,
  fatalState,
  personAlias,
  redact,
  toDevices,
  toParticipants,
} from '../../../daily/src/daily-mapping';
import { DailyStage, stageColumns } from '../../../daily/src/daily-stage';
import { IMeetingJoinRequest } from './meeting-media-adapter';
import {
  DAILY_METHODS_USED,
  DailyErrorName,
  FakeDaily,
  FakeDailyCall,
  FakeTrack,
} from './fake-daily.test';

const TOKEN =
  'eyJhbGciOiJIUzI1NiJ9.eyJleHAiOjE4MDAwMDAwMDB9.c2VjcmV0LXNpZ25hdHVyZQ';
const URL_OK =
  'https://example.daily.co/grpt-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789';
const ALIAS = 'AbCdEfGhIjKlMnOpQrStUvWxYz012345';

const flush = async (n = 6) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r));
};

/** The track a `<video>` or `<audio>` plays (happy-dom's own MediaStream). */
const playing = (el: Element | null): unknown => {
  const stream = (el as HTMLMediaElement | null)
    ?.srcObject as MediaStream | null;
  return stream && [...stream.getVideoTracks(), ...stream.getAudioTracks()][0];
};

describe('Daily mapping', () => {
  it('maps every fatal error type, joined or not', () => {
    // Real Daily's words (DAILY_ERRORS): only a displaced device says why.
    expect(fatalState('ejected', true, 'Duplicate user_id')).toEqual({
      status: 'left',
      cause: 'displaced',
    });
    expect(fatalState('ejected', true, 'Meeting has ended')).toEqual({
      status: 'left',
      cause: 'ended-for-you',
    });
    expect(fatalState('ejected', true)).toEqual({
      status: 'left',
      cause: 'ended-for-you',
    });
    expect(fatalState('ejected', false, 'Meeting has ended')).toEqual({
      status: 'failed',
      reason: 'entry-refused',
    });
    expect(fatalState('exp-room', true)).toEqual({
      status: 'left',
      cause: 'ended',
    });
    expect(fatalState('exp-room', false)).toEqual({
      status: 'failed',
      reason: 'room-closed',
    });
    expect(fatalState('no-room', false)).toMatchObject({
      reason: 'room-closed',
    });
    // The room deleted mid-call is the server's normal end of a call.
    expect(
      fatalState('no-room', true, 'Exiting meeting because room was deleted'),
    ).toEqual({ status: 'left', cause: 'ended' });
    expect(fatalState('nbf-room', false)).toMatchObject({
      reason: 'room-closed',
      retryable: true,
    });
    for (const t of ['exp-token', 'nbf-token']) {
      expect(fatalState(t, true)).toEqual({
        status: 'failed',
        reason: 'entry-expired',
        retryable: true,
      });
      expect(fatalState(t, false)).toMatchObject({ reason: 'entry-expired' });
    }
    expect(fatalState('meeting-full', false)).toMatchObject({
      reason: 'room-full',
    });
    expect(fatalState('not-allowed', false)).toMatchObject({
      reason: 'entry-refused',
      retryable: true,
    });
    // A retired daily-js version: an upgrade is due, not the browser's fault.
    expect(fatalState('end-of-life', false)).toEqual({
      status: 'failed',
      reason: 'provider-unavailable',
      retryable: false,
    });
    // Displaced while still joining: the same slot opened elsewhere won, not a refusal.
    expect(fatalState('ejected', false, 'Duplicate user_id')).toEqual({
      status: 'left',
      cause: 'displaced',
    });
    expect(fatalState('connection-error', true)).toMatchObject({
      reason: 'network',
    });
    expect(fatalState('something-new', true)).toMatchObject({
      reason: 'other',
    });
    expect(fatalState(undefined, true)).toMatchObject({ reason: 'other' });
  });

  it('says offline for a connection error while the browser is offline', () => {
    const spy = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    expect(fatalState('connection-error', true)).toMatchObject({
      reason: 'offline',
    });
    spy.mockRestore();
  });

  it('maps camera errors to what was asked for, the microphone first', () => {
    const both = { video: true, audio: true };
    const camOnly = { video: true, audio: false };
    const micOnly = { video: false, audio: true };
    expect(
      cameraFailure(
        { type: 'permissions', blockedMedia: ['video', 'audio'] },
        both,
      ),
    ).toEqual({ reason: 'permission-denied-microphone' });
    expect(
      cameraFailure({ type: 'permissions', blockedMedia: ['video'] }, both),
    ).toEqual({ reason: 'permission-denied-camera' });
    expect(
      cameraFailure({ type: 'permissions', blockedMedia: ['video'] }, micOnly),
    ).toBeUndefined();
    expect(
      cameraFailure({ type: 'permissions', blockedMedia: ['audio'] }, camOnly),
    ).toBeUndefined();
    expect(
      cameraFailure({ type: 'not-found', missingMedia: ['video'] }, both),
    ).toEqual({ reason: 'no-camera' });
    expect(
      cameraFailure({ type: 'not-found', missingMedia: ['audio'] }, both),
    ).toEqual({ reason: 'no-microphone' });
    expect(
      cameraFailure({ type: 'constraints', failedMedia: ['video'] }, camOnly),
    ).toEqual({ reason: 'no-camera' });
    expect(
      cameraFailure({ type: 'cam-in-use' }, camOnly, { deviceInUse: 'In use' }),
    ).toEqual({ reason: 'other', message: 'In use', retryable: true });
    expect(cameraFailure({ type: 'cam-in-use' }, micOnly)).toBeUndefined();
    expect(cameraFailure({ type: 'mic-in-use' }, micOnly)).toMatchObject({
      reason: 'other',
    });
    expect(cameraFailure({ type: 'mic-in-use' }, camOnly)).toBeUndefined();
    expect(cameraFailure({ type: 'cam-mic-in-use' }, micOnly)).toMatchObject({
      reason: 'other',
    });
    expect(
      cameraFailure({ type: 'undefined-mediadevices' }, both),
    ).toMatchObject({ reason: 'provider-unavailable', retryable: false });
    expect(cameraFailure({ type: 'unknown' }, both)).toEqual({
      reason: 'other',
      retryable: true,
    });
    expect(
      cameraFailure({ type: 'unknown' }, { video: false, audio: false }),
    ).toBeUndefined();
    // No list of media: it hits whatever was asked for.
    expect(cameraFailure({ type: 'permissions' }, camOnly)).toEqual({
      reason: 'permission-denied-camera',
    });
  });

  it('sends the credential only to an https Daily room URL', () => {
    expect(dailyRoomUrl(URL_OK)).toBe(URL_OK);
    for (const bad of [
      undefined,
      '',
      'not a url',
      'http://example.daily.co/room',
      'https://example.daily.co.evil.test/room',
      'https://daily.co/room',
      'https://example.daily.co/room?t=x',
      'https://example.daily.co/room#x',
      'https://u:p@example.daily.co/room',
      'https://example.daily.co/a/b',
      'https://example.daily.co/',
    ]) {
      expect(dailyRoomUrl(bad)).toBeUndefined();
    }
    expect(dailyRoomUrl('https://x.daily.test/room', /\.daily\.test$/)).toBe(
      'https://x.daily.test/room',
    );
  });

  it('redacts secrets, JWTs, URL queries and token parameters', () => {
    const text = `token ${TOKEN} at https://example.daily.co/r?t=abc#frag and token=xyz and SECRET-1`;
    const out = redact(text, ['SECRET-1']);
    expect(out).not.toContain(TOKEN);
    expect(out).not.toContain('abc');
    expect(out).not.toContain('frag');
    expect(out).not.toContain('xyz');
    expect(out).not.toContain('SECRET-1');
    expect(out).toContain('https://example.daily.co/r?[redacted]');
  });

  it('describes a Daily error by its type and message only, redacted', () => {
    const e = describeDailyError('join', {
      action: 'error',
      errorMsg: 'outer',
      error: {
        type: 'connection-error',
        msg: `failed ${TOKEN}`,
        details: {
          on: 'join',
          sourceError: { token: TOKEN },
          uri: `https://x.daily.co/r?t=${TOKEN}`,
        },
      },
    });
    expect(e.message).toBe('[connection-error] failed [redacted] (on join)');
    expect(e.type).toBe('connection-error');
    expect(JSON.stringify({ ...e, m: e.message, s: e.stack })).not.toContain(
      TOKEN,
    );
    expect(describeDailyError('x', 'plain').message).toBe('plain');
    expect(describeDailyError('x', new Error('boom')).message).toBe('boom');
    expect(describeDailyError('x', null).message).toBe('unknown error');
    expect(
      describeDailyError('x', { type: 'permissions', msg: 'no' }).message,
    ).toBe('[permissions] no');
  });

  const participant = (
    over: Omit<Partial<DailyParticipant>, 'video' | 'audio'> & {
      video?: string;
      audio?: string;
    },
  ): DailyParticipant =>
    ({
      session_id: 's',
      user_id: 's',
      user_name: '',
      local: false,
      ...over,
      tracks: {
        audio: { subscribed: true, state: over.audio ?? 'playable' },
        video: { subscribed: true, state: over.video ?? 'playable' },
      },
    }) as unknown as DailyParticipant;

  it('turns Daily participants into the room model: local first, stable unique keys, server names', () => {
    const list = toParticipants(
      [
        participant({
          session_id: 'r1',
          user_id: `${ALIAS}-2`,
          user_name: 'Remote',
          video: 'off',
          audio: 'loading',
        }),
        participant({
          session_id: 'me',
          user_id: `${ALIAS}-1`,
          local: true,
          audio: 'blocked',
          video: 'interrupted',
        }),
        participant({ session_id: 'r2', user_id: '', video: 'sendable' }),
        participant({ session_id: 'r3', user_id: `${ALIAS}-2` }),
      ],
      'r2',
      (p) =>
        p.personAlias === ALIAS
          ? `Person ${p.isLocal ? 'me' : 'them'}`
          : p.providerName,
    );
    expect(list).toEqual([
      {
        alias: `${ALIAS}-1`,
        displayName: 'Person me',
        isLocal: true,
        audioOn: false,
        videoOn: true,
        isActiveSpeaker: false,
      },
      {
        alias: `${ALIAS}-2`,
        displayName: 'Person them',
        isLocal: false,
        audioOn: true,
        videoOn: false,
        isActiveSpeaker: false,
      },
      {
        alias: 'r2',
        displayName: '',
        isLocal: false,
        audioOn: true,
        videoOn: true,
        isActiveSpeaker: true,
      },
      {
        alias: `${ALIAS}-2~r3`,
        displayName: 'Person them',
        isLocal: false,
        audioOn: true,
        videoOn: true,
        isActiveSpeaker: false,
      },
    ]);
    expect(personAlias(`${ALIAS}-12`)).toBe(ALIAS);
    expect(personAlias('short-1')).toBeUndefined();
    expect(personAlias(`${ALIAS}-123`)).toBeUndefined();
  });

  it('lists devices with labels (or a numbered fallback) and the current choice', () => {
    const d = toDevices(
      [
        { deviceId: 'c1', kind: 'videoinput', label: 'Cam', groupId: '' },
        { deviceId: 'c2', kind: 'videoinput', label: '', groupId: '' },
        { deviceId: 'c2', kind: 'videoinput', label: '', groupId: '' },
        { deviceId: '', kind: 'audioinput', label: 'no id', groupId: '' },
        { deviceId: 'm1', kind: 'audioinput', label: 'Mic', groupId: '' },
        { deviceId: 's1', kind: 'audiooutput', label: '', groupId: '' },
      ] as MediaDeviceInfo[],
      { camera: { deviceId: 'c2' }, mic: {}, speaker: undefined },
    );
    expect(d).toEqual({
      cameras: [
        { id: 'c1', label: 'Cam' },
        { id: 'c2', label: 'Camera 2' },
      ],
      microphones: [{ id: 'm1', label: 'Mic' }],
      speakers: [{ id: 's1', label: 'Speaker 1' }],
      selectedCameraId: 'c2',
      selectedMicrophoneId: undefined,
      selectedSpeakerId: undefined,
    });
  });

  it('lays tiles out in up to four columns', () => {
    expect([0, 1, 2, 3, 4, 5, 9, 10, 12].map(stageColumns)).toEqual([
      1, 1, 2, 2, 2, 3, 3, 4, 4,
    ]);
  });
});

describe('DailyStage', () => {
  afterEach(() => vi.restoreAllMocks());

  it('plays the voices the browser held back on the next press, once', async () => {
    const blocked = Object.assign(new Error('needs a gesture'), {
      name: 'NotAllowedError',
    });
    let refuse = true;
    const play = vi
      .spyOn(HTMLMediaElement.prototype, 'play')
      .mockImplementation(() =>
        refuse ? Promise.reject(blocked) : Promise.resolve(),
      );
    const failed: string[] = [];
    const stage = new DailyStage(document, {
      names: true,
      onPlayFailed: (kind) => failed.push(kind),
    });
    document.body.append(stage.root);
    stage.render([
      {
        sessionId: 'r1',
        key: 'r1',
        name: 'Remote',
        isLocal: false,
        audio: new FakeTrack('audio') as unknown as MediaStreamTrack,
        speaking: false,
      },
    ]);
    await flush();
    expect(failed).toEqual(['audio']);
    const before = play.mock.calls.length;
    refuse = false;
    document.dispatchEvent(new Event('pointerdown'));
    await flush();
    expect(play.mock.calls.length).toBe(before + 1);
    document.dispatchEvent(new Event('keydown'));
    await flush();
    expect(play.mock.calls.length).toBe(before + 1);
    stage.clear();
  });

  it("paints its gutters, empty cells and tiles from the host's tokens, today's colours by default", () => {
    const stage = new DailyStage(document, {
      names: true,
      onPlayFailed: () => undefined,
    });
    document.body.append(stage.root);
    // Three people in two columns: one cell stays empty (the root shows).
    stage.render(
      ['a', 'b', 'c'].map((id) => ({
        sessionId: id,
        key: id,
        name: id,
        isLocal: id === 'a',
        speaking: false,
      })),
    );
    const css = (el: Element) =>
      (el.getAttribute('style') ?? '').replace(/\s+/g, '');
    const root = css(stage.root);
    expect(root).toContain('background:var(--smr-tiles-bg,#000)');
    expect(root).not.toMatch(/background:#000/);
    const tiles = [...stage.root.querySelectorAll('.sneat-daily-tile')];
    expect(tiles).toHaveLength(3);
    for (const tile of tiles) {
      expect(css(tile)).toContain('background:var(--smr-tile-bg,#202124)');
      expect(css(tile)).toContain('color:var(--smr-tile-text,#e8eaed)');
    }
    stage.clear();
  });
});

describe('DailyRoomAdapter', () => {
  let daily: FakeDaily;
  let loads: number;
  let logged: { error: unknown; message?: string }[];
  let container: HTMLElement;
  let adapters: DailyRoomAdapter[];

  const make = (options: DailyRoomAdapterOptions = {}) => {
    const a = new DailyRoomAdapter({
      load: async () => {
        loads++;
        return daily;
      },
      logger: { logError: (error, message) => logged.push({ error, message }) },
      ...options,
    });
    adapters.push(a);
    return a;
  };
  const request = (
    over: Partial<IMeetingJoinRequest> = {},
  ): IMeetingJoinRequest => ({
    credential: TOKEN,
    roomUrl: URL_OK,
    startCameraOn: true,
    startMicOn: true,
    container,
    ...over,
  });
  const joined = async (
    a: DailyRoomAdapter,
    over: Partial<IMeetingJoinRequest> = {},
  ) => {
    await a.join(request(over));
    await flush();
    expect(a.connection().status).toBe('joined');
  };
  const logs = () =>
    JSON.stringify(
      logged.map((l) => ({
        m: l.message,
        e: String(l.error),
        s: (l.error as Error)?.stack,
      })),
    );

  beforeEach(() => {
    daily = new FakeDaily();
    loads = 0;
    logged = [];
    adapters = [];
    container = document.createElement('div');
    document.body.append(container);
  });
  afterEach(async () => {
    for (const a of adapters) a.destroy();
    await flush();
    container.remove();
    vi.useRealTimers();
  });

  describe('join', () => {
    it('joins a viewer with no local input at all, never starting or listing devices', async () => {
      const a = make();
      a.selectDevice('camera', 'cam-2');
      a.selectDevice('microphone', 'mic-1');
      await flush();
      const enumerate = vi.spyOn(FakeDailyCall.prototype, 'enumerateDevices');
      const inputs = vi.spyOn(FakeDailyCall.prototype, 'getInputDevices');
      const startCamera = vi.spyOn(FakeDailyCall.prototype, 'startCamera');
      try {
        daily.camera = 'denied';
        daily.mic = 'denied';
        await joined(a, {
          startCameraOn: true,
          startMicOn: true,
          viewOnly: true,
        });
        expect(daily.call.joinOptions).toEqual({
          url: URL_OK,
          token: TOKEN,
          startVideoOff: true,
          startAudioOff: true,
          videoSource: false,
          audioSource: false,
        });
        expect(a.cameraOn()).toBe(false);
        expect(a.micOn()).toBe(false);
        expect(daily.capturing()).toBe(false);
        // Later device events, toggles and picks change nothing either.
        daily.call.emit('available-devices-updated', {});
        daily.call.emit('selected-devices-updated', {});
        a.setCameraOn(true);
        a.setMicOn(true);
        a.selectDevice('camera', 'cam-2');
        await flush();
        expect(a.cameraOn()).toBe(false);
        expect(a.micOn()).toBe(false);
        expect(daily.capturing()).toBe(false);
        expect(enumerate).not.toHaveBeenCalled();
        expect(inputs).not.toHaveBeenCalled();
        expect(startCamera).not.toHaveBeenCalled();
      } finally {
        enumerate.mockRestore();
        inputs.mockRestore();
        startCamera.mockRestore();
      }
    });

    it('lets go of a preview camera instead of handing it to a viewer', async () => {
      const a = make();
      const ac = new AbortController();
      await a.preview(container, ac.signal);
      const camera = daily.call.local.video as FakeTrack;
      ac.abort('join');
      await a.join(request({ viewOnly: true }));
      await flush();
      expect(a.connection().status).toBe('joined');
      expect(camera.readyState).not.toBe('live');
      expect(daily.capturing()).toBe(false);
    });

    it('loads daily-js only on join, then joins the room URL with the token and the start settings', async () => {
      const a = make();
      a.setCameraOn(true);
      a.selectDevice('camera', 'cam-2');
      await flush();
      expect(loads).toBe(0);
      expect(daily.created).toBe(0);
      await joined(a, { startCameraOn: false, startMicOn: true });
      expect(loads).toBe(1);
      expect(daily.call.factoryOptions).toEqual({
        dailyConfig: { avoidEval: true },
      });
      expect(daily.call.joinOptions).toEqual({
        url: URL_OK,
        token: TOKEN,
        startVideoOff: true,
        startAudioOff: false,
        videoSource: 'cam-2',
      });
      expect(a.cameraOn()).toBe(false);
      expect(a.micOn()).toBe(true);
    });

    it('refuses a room URL that is not an https Daily room: no call object, the token goes nowhere', async () => {
      const a = make();
      await a.join(request({ roomUrl: 'https://attacker.example/room' }));
      expect(a.connection()).toEqual({
        status: 'failed',
        reason: 'provider-unavailable',
        retryable: false,
      });
      expect(daily.created).toBe(0);
      await a.join(request({ roomUrl: undefined, roomRef: 'room-1' }));
      expect(a.connection().status).toBe('failed');
      expect(daily.created).toBe(0);
      expect(logs()).not.toContain('attacker');
    });

    it('says the browser cannot carry the call, in the host words, without a call object', async () => {
      daily.supported = false;
      const a = make({
        messages: { unsupportedBrowser: 'Use a current browser.' },
      });
      await a.join(request());
      expect(a.connection()).toEqual({
        status: 'failed',
        reason: 'provider-unavailable',
        retryable: false,
        message: 'Use a current browser.',
      });
      expect(daily.created).toBe(0);
    });

    it('fails calmly when daily-js cannot load, and loads again on the next try', async () => {
      let fail = true;
      const a = make({
        load: async () => {
          loads++;
          if (fail) throw new Error(`chunk failed ?t=${TOKEN}`);
          return daily;
        },
      });
      await a.join(request());
      expect(a.connection()).toEqual({
        status: 'failed',
        reason: 'provider-unavailable',
        retryable: true,
      });
      fail = false;
      await joined(a);
      expect(loads).toBe(2);
      expect(logs()).not.toContain(TOKEN);
    });

    it('never shares the page with a call object it did not make', async () => {
      daily.foreign = true;
      const a = make();
      await a.join(request());
      expect(a.connection()).toMatchObject({
        status: 'failed',
        reason: 'provider-unavailable',
      });
      expect(daily.created).toBe(0);
    });

    it('resolves a join Daily refuses with an expired token as entry-expired, released, so the room asks again', async () => {
      daily.nextJoin = { fatal: 'exp-token' };
      const a = make();
      await a.join(request());
      expect(a.connection()).toEqual({
        status: 'failed',
        reason: 'entry-expired',
        retryable: true,
      });
      expect(daily.liveCalls()).toBe(0);
      expect(daily.capturing()).toBe(false);
      await joined(a);
      expect(daily.calls.length).toBe(2);
      expect(daily.calls[0].joinOptions?.token).toBe(TOKEN);
    });

    it('maps a full room and a refused entry at join', async () => {
      const a = make();
      daily.nextJoin = { fatal: 'meeting-full' };
      await a.join(request());
      expect(a.connection()).toMatchObject({
        status: 'failed',
        reason: 'room-full',
      });
      daily.nextJoin = { fatal: 'ejected' };
      await a.join(request());
      expect(a.connection()).toMatchObject({
        status: 'failed',
        reason: 'entry-refused',
      });
      expect(daily.liveCalls()).toBe(0);
    });

    it('treats a rejected join without an error event as a network problem, and releases', async () => {
      daily.nextJoin = 'reject';
      const a = make();
      await a.join(request());
      expect(a.connection()).toEqual({ status: 'failed', reason: 'network' });
      expect(daily.liveCalls()).toBe(0);
      expect(logs()).not.toContain(TOKEN);
      expect(logs()).toContain('DailyRoomAdapter: join');
    });

    it('fails a join whose camera is blocked when the camera was asked for (the room offers audio only)', async () => {
      daily.camera = 'denied';
      const a = make();
      await a.join(request({ startCameraOn: true }));
      await flush();
      expect(a.connection()).toEqual({
        status: 'failed',
        reason: 'permission-denied-camera',
      });
      expect(daily.liveCalls()).toBe(0);
      expect(daily.capturing()).toBe(false);
      // Audio only: the camera is never asked for, so nothing fails.
      await joined(a, { startCameraOn: false });
      expect(a.cameraOn()).toBe(false);
      expect(a.micOn()).toBe(true);
    });

    it('fails on a missing camera and on a blocked or missing microphone', async () => {
      const a = make();
      daily.camera = 'missing';
      await a.join(request());
      await flush();
      expect(a.connection()).toMatchObject({ reason: 'no-camera' });
      daily.camera = 'ok';
      daily.mic = 'denied';
      await a.join(request());
      await flush();
      expect(a.connection()).toMatchObject({
        reason: 'permission-denied-microphone',
      });
      daily.mic = 'missing';
      await a.join(request());
      await flush();
      expect(a.connection()).toMatchObject({ reason: 'no-microphone' });
      // The host said "mic off": a missing microphone does not stop the join.
      await joined(a, { startMicOn: false });
    });

    it('says a camera in use in the host words', async () => {
      daily.camera = 'in-use';
      const a = make({
        messages: { deviceInUse: 'Another app uses the camera.' },
      });
      await a.join(request());
      await flush();
      expect(a.connection()).toEqual({
        status: 'failed',
        reason: 'other',
        message: 'Another app uses the camera.',
        retryable: true,
      });
    });

    it('waits for the previous call object to be destroyed before making the next (one per page)', async () => {
      let open: () => void = () => undefined;
      const first = make();
      await joined(first);
      daily.destroyGate = new Promise<void>((r) => (open = r));
      first.destroy();
      const second = make();
      const joining = second.join(request());
      await flush();
      expect(daily.created).toBe(1);
      expect(second.connection().status).toBe('joining');
      open();
      await joining;
      await flush();
      expect(daily.created).toBe(2);
      expect(second.connection().status).toBe('joined');
      expect(daily.liveCalls()).toBe(1);
    });
  });

  describe('in the call', () => {
    it('lists the people already there and those who come and go, named only by the server', async () => {
      daily.tokenUserName = 'Server name';
      daily.waiting = [
        {
          session_id: 'r1',
          user_id: `${ALIAS.replace('A', 'B')}-1`,
          user_name: 'Remote one',
        },
      ];
      const a = make();
      await joined(a);
      expect(
        a.participants().map((p) => [p.alias, p.displayName, p.isLocal]),
      ).toEqual([
        [`${ALIAS}-1`, 'Server name', true],
        [`${ALIAS.replace('A', 'B')}-1`, 'Remote one', false],
      ]);
      daily.call.addRemote({ session_id: 'r2', user_id: '', user_name: '' });
      expect(a.participants().map((p) => p.alias)).toContain('r2');
      daily.call.updateRemote('r2', { video: false, audio: false });
      expect(a.participants().find((p) => p.alias === 'r2')).toMatchObject({
        videoOn: false,
        audioOn: false,
      });
      daily.call.speak('r1');
      expect(a.participants().find((p) => p.isActiveSpeaker)?.alias).toBe(
        `${ALIAS.replace('A', 'B')}-1`,
      );
      daily.call.removeRemote('r1');
      expect(a.participants().length).toBe(2);
    });

    it('names people through the host map when given', async () => {
      daily.waiting = [
        { session_id: 'r1', user_id: `${ALIAS}-2`, user_name: '' },
      ];
      const a = make({
        participantName: (p) =>
          p.personAlias === ALIAS ? (p.isLocal ? 'Me' : 'My phone') : undefined,
      });
      await joined(a);
      expect(a.participants().map((p) => p.displayName)).toEqual([
        'Me',
        'My phone',
      ]);
    });

    it("draws your own tile's initials from your name, never from the room's word for you", async () => {
      const placeholder = () =>
        (
          container.querySelector('.sneat-daily-tile[data-local="true"]')
            ?.firstElementChild as HTMLElement
        ).textContent;
      const named = make({
        participantName: (p) => (p.isLocal ? 'Sam Hughes' : p.providerName),
      });
      await joined(named, { selfLabel: 'You' });
      expect(placeholder()).toBe('SH');
      await named.leave();
      named.destroy();
      container.replaceChildren();
      const unnamed = make({
        participantName: (p) => p.providerName || (p.isLocal ? 'You' : ''),
      });
      await joined(unnamed, { selfLabel: 'You' });
      expect(placeholder()).toBe('');
    });

    it('draws initials with the same rule as the people strip, whole characters only, and says on your caption that it is you', async () => {
      daily.waiting = [
        { session_id: 'r1', user_id: 'r1', user_name: 'Mary Ann Smith' },
        { session_id: 'r2', user_id: 'r2', user_name: '𠮷野 家' },
      ];
      const a = make({
        participantName: (p) => (p.isLocal ? '😀 Sam' : p.providerName),
      });
      await joined(a, { selfLabel: 'Вы' });
      const tiles = Array.from(
        container.querySelectorAll<HTMLElement>('.sneat-daily-tile'),
      );
      const parts = tiles.map((t) => {
        const [placeholder, , cap] = Array.from(t.children) as HTMLElement[];
        return [placeholder.textContent, cap.textContent];
      });
      expect(parts).toEqual([
        ['😀S', '😀 Sam (Вы)'],
        ['MS', 'Mary Ann Smith'],
        ['𠮷家', '𠮷野 家'],
      ]);
    });

    it('captions your own tile with the room word for you when it has no other name', async () => {
      const a = make({
        participantName: (p) => p.providerName || (p.isLocal ? 'You' : ''),
      });
      await joined(a, { selfLabel: 'Вы' });
      const mine = container.querySelector(
        '.sneat-daily-tile[data-local="true"]',
      ) as HTMLElement;
      const [placeholder, , cap] = Array.from(mine.children) as HTMLElement[];
      // A host that hard-codes the English "You" in a Russian room: no "Y".
      expect(placeholder.textContent).toBe('');
      expect(cap.textContent).toBe('Вы');
      expect(cap.hidden).toBe(false);
    });

    it('draws our own tiles: one per connection, live video (yours mirrored), remote voices, names', async () => {
      daily.waiting = [
        { session_id: 'r1', user_id: 'r1', user_name: 'Remote one' },
      ];
      const a = make();
      await joined(a);
      const root = container.firstElementChild as HTMLElement;
      expect(root.className).toBe('sneat-meeting-media-root');
      expect(root.dataset['provider']).toBe('daily');
      const tiles = Array.from(
        root.querySelectorAll<HTMLElement>('.sneat-daily-tile'),
      );
      expect(tiles.map((t) => t.dataset['local'])).toEqual(['true', 'false']);
      const [mine, theirs] = tiles;
      const myVideo = mine.querySelector('video') as HTMLVideoElement;
      expect(myVideo.muted).toBe(true);
      expect(myVideo.style.transform).toBe('scaleX(-1)');
      expect(playing(myVideo)).toBe(daily.call.local.video);
      expect(mine.querySelector('audio')).toBeNull();
      const voice = theirs.querySelector('audio') as HTMLAudioElement;
      expect(playing(voice)).toBe(
        daily.call.remotes.get('r1')?.tracks['audio'],
      );
      expect(theirs.textContent).toContain('Remote one');
      a.setCameraOn(false);
      await flush();
      expect(myVideo.hidden).toBe(true);
      expect(myVideo.srcObject).toBeNull();
    });

    it('shows a focused person large', async () => {
      daily.waiting = [{ session_id: 'r1', user_id: 'r1', user_name: 'R' }];
      const a = make();
      await joined(a);
      const root = container.firstElementChild as HTMLElement;
      a.focusParticipant('r1');
      const first = root.firstElementChild as HTMLElement;
      expect(first.dataset['alias']).toBe('r1');
      expect(first.style.gridColumn).toBe('1 / -1');
      expect(root.style.gridTemplateRows).toBe('3fr 1fr');
      a.focusParticipant(undefined);
      expect((root.firstElementChild as HTMLElement).dataset['local']).toBe(
        'true',
      );
    });

    it('mutes and stops the camera through Daily', async () => {
      const a = make();
      await joined(a);
      a.setMicOn(false);
      a.setCameraOn(false);
      expect(daily.call.local.audioOn).toBe(false);
      expect(daily.call.local.videoOn).toBe(false);
      await flush();
      expect(a.participants()[0]).toMatchObject({
        audioOn: false,
        videoOn: false,
      });
      a.setCameraOn(true);
      await flush();
      expect(a.cameraOn()).toBe(true);
    });

    it('keeps the call when the camera turned on mid-call is blocked, with the camera off', async () => {
      const a = make();
      await joined(a, { startCameraOn: false });
      daily.camera = 'denied';
      a.setCameraOn(true);
      await flush();
      expect(a.connection().status).toBe('joined');
      expect(logs()).toContain('camera-error');
    });

    it('video required: cameraSending follows the local track being playable; a camera turned on mid-call that is blocked says why (cameraProblem), cleared by the next setCameraOn(true)', async () => {
      const a = make();
      await joined(a);
      expect(a.cameraSending()).toBe(true);
      a.setCameraOn(false);
      expect(a.cameraSending()).toBe(false);
      await flush();
      expect(a.cameraSending()).toBe(false);
      daily.camera = 'denied';
      a.setCameraOn(true);
      await flush();
      expect(a.cameraProblem()).toEqual({ reason: 'permission-denied-camera' });
      expect(a.cameraSending()).toBe(false);
      daily.camera = 'ok';
      a.setCameraOn(true);
      expect(a.cameraProblem()).toBeUndefined();
      await flush();
      expect(a.cameraSending()).toBe(true);
    });

    it('video required (M2): while Daily re-acquires a camera that was blocked, a stale "blocked" snapshot neither reports a problem nor turns the camera off; only a camera-error refuses', async () => {
      daily.waiting = [{ session_id: 'r1', user_id: 'r1', user_name: 'R' }];
      const a = make();
      await joined(a);
      daily.call.loseCamera('byPermissions');
      await flush();
      expect(a.cameraOn()).toBe(false);
      expect(a.cameraProblem()).toEqual({ reason: 'permission-denied-camera' });
      // The permission came back; the press; Daily is still acquiring.
      daily.holdCameraAcquire = true;
      a.setCameraOn(true, { awaitOutcome: true });
      expect(a.cameraProblem()).toBeUndefined();
      // Others talk: every refresh reads the old snapshot (still blocked).
      daily.call.speak('r1');
      await flush();
      daily.call.speak('local');
      await flush();
      expect(a.cameraProblem()).toBeUndefined();
      expect(a.cameraOn()).toBe(true);
      expect(a.cameraSending()).toBe(false);
      // The definitive outcome: the camera is sending.
      daily.call.finishCameraAcquire();
      await flush();
      expect(a.cameraOn()).toBe(true);
      expect(a.cameraSending()).toBe(true);
      expect(a.cameraProblem()).toBeUndefined();
      // A real refusal still arrives as a camera-error.
      daily.call.loseCamera('byPermissions');
      await flush();
      daily.camera = 'denied';
      a.setCameraOn(true, { awaitOutcome: true });
      await flush();
      expect(a.cameraProblem()).toEqual({ reason: 'permission-denied-camera' });
      expect(a.cameraOn()).toBe(false);
    });

    it('video required (M2): an ordinary setCameraOn(true), without awaitOutcome, reads the snapshot as before (rooms with the option off are unchanged)', async () => {
      daily.waiting = [{ session_id: 'r1', user_id: 'r1', user_name: 'R' }];
      const a = make();
      await joined(a);
      daily.call.loseCamera('byPermissions');
      await flush();
      daily.holdCameraAcquire = true;
      a.setCameraOn(true);
      daily.call.speak('r1');
      await flush();
      expect(a.cameraOn()).toBe(false);
      expect(a.cameraProblem()).toEqual({ reason: 'permission-denied-camera' });
    });

    it('video required (M2): the wait for the camera has its own limit (cameraSettleMs): past it, the snapshot is believed again', async () => {
      daily.waiting = [{ session_id: 'r1', user_id: 'r1', user_name: 'R' }];
      const a = make({ cameraSettleMs: 40 });
      await joined(a);
      daily.call.loseCamera('byPermissions');
      await flush();
      daily.holdCameraAcquire = true;
      a.setCameraOn(true, { awaitOutcome: true });
      daily.call.speak('r1');
      await flush();
      expect(a.cameraOn()).toBe(true);
      expect(a.cameraProblem()).toBeUndefined();
      // Daily never answers: past the limit the old state stands.
      await new Promise((r) => setTimeout(r, 60));
      await flush();
      expect(a.cameraOn()).toBe(false);
      expect(a.cameraProblem()).toEqual({ reason: 'permission-denied-camera' });
    });

    it('video required: setReceiving(false) unsubscribes from every remote track (and new ones), true subscribes again', async () => {
      daily.waiting = [
        { session_id: 'r1', user_id: 'r1', user_name: 'Remote one' },
      ];
      const a = make();
      await joined(a);
      a.setReceiving(false);
      await flush();
      expect(daily.call.subscribed).toBe(false);
      expect(daily.call.autoSubscribe).toBe(false);
      a.setReceiving(true);
      await flush();
      expect(daily.call.subscribed).toBe(true);
      expect(daily.call.autoSubscribe).toBe(true);
      // Set before the call: applied when it starts.
      a.setReceiving(false);
      await a.leave();
      await joined(a);
      expect(daily.call.subscribed).toBe(false);
      expect(daily.call.autoSubscribe).toBe(false);
    });

    it('video required: setReceiving(false) plays and draws nothing of anyone else, the call connected; true brings them back; kept across calls', async () => {
      daily.waiting = [
        { session_id: 'r1', user_id: 'r1', user_name: 'Remote one' },
      ];
      const a = make();
      await joined(a);
      const theirs = () =>
        container.querySelectorAll<HTMLElement>('.sneat-daily-tile')[1];
      expect(playing(theirs().querySelector('audio'))).toBeTruthy();
      a.setReceiving(false);
      await flush();
      expect(a.connection().status).toBe('joined');
      expect(playing(theirs().querySelector('audio'))).toBeFalsy();
      expect(playing(theirs().querySelector('video'))).toBeFalsy();
      a.setReceiving(true);
      await flush();
      expect(playing(theirs().querySelector('audio'))).toBe(
        daily.call.remotes.get('r1')?.tracks['audio'],
      );
      a.setReceiving(false);
      await a.leave();
      await joined(a);
      expect(playing(theirs().querySelector('audio'))).toBeFalsy();
    });

    it("tells a displaced device apart by Daily's message, released", async () => {
      const a = make();
      await joined(a);
      daily.call.dailyError('displaced');
      await flush();
      expect(a.connection()).toEqual({ status: 'left', cause: 'displaced' });
      expect(a.participants()).toEqual([]);
      expect(daily.liveCalls()).toBe(0);
      expect(daily.capturing()).toBe(false);
    });

    it('reports every other eject (moderator, ban, room or token expiry) as ended-for-you: Daily says the same for all', async () => {
      const a = make();
      await joined(a);
      daily.call.dailyError('ejected');
      await flush();
      expect(a.connection()).toEqual({
        status: 'left',
        cause: 'ended-for-you',
      });
      expect(daily.liveCalls()).toBe(0);
      expect(daily.capturing()).toBe(false);
    });

    it('says the call ended at once, without waiting for destroy() to settle', async () => {
      const a = make();
      await joined(a);
      let destroyed: () => void = () => undefined;
      daily.destroyGate = new Promise<void>((r) => (destroyed = r));
      daily.call.dailyError('roomDeleted');
      expect(a.connection()).toEqual({ status: 'left', cause: 'ended' });
      expect(a.participants()).toEqual([]);
      destroyed();
      await flush();
      expect(daily.liveCalls()).toBe(0);
    });

    it('a second join replaces the first call: the first call object is let go first', async () => {
      const a = make();
      await joined(a);
      const first = daily.call;
      await joined(a);
      expect(first.destroyed).toBe(true);
      expect(daily.liveCalls()).toBe(1);
    });

    it('displaced while still joining (the same slot opened elsewhere won): displaced, not refused', async () => {
      const a = make();
      daily.nextJoin = { daily: 'displaced' };
      await a.join(request());
      expect(a.connection()).toEqual({ status: 'left', cause: 'displaced' });
      expect(daily.liveCalls()).toBe(0);
    });

    it('ends as ended when the server deletes the room mid-call, not as a failure', async () => {
      const a = make();
      await joined(a);
      daily.call.dailyError('roomDeleted');
      await flush();
      expect(a.connection()).toEqual({ status: 'left', cause: 'ended' });
      expect(daily.liveCalls()).toBe(0);
    });

    it('ends as ended on an exp-room in the call (never seen from real Daily; kept)', async () => {
      const a = make();
      await joined(a);
      daily.call.fatal('exp-room', 'This room is no longer available');
      await flush();
      expect(a.connection()).toEqual({ status: 'left', cause: 'ended' });
    });

    it('maps what real Daily sends at join: an expired room, a deleted room, a banned person, a full room, an expired token', async () => {
      const a = make();
      const cases: [DailyErrorName, object][] = [
        ['roomExpired', { reason: 'room-closed' }],
        ['roomDeleted', { reason: 'room-closed' }],
        ['ejected', { reason: 'entry-refused' }],
        ['full', { reason: 'room-full' }],
        ['tokenExpired', { reason: 'entry-expired', retryable: true }],
      ];
      for (const [name, failure] of cases) {
        daily.nextJoin = { daily: name };
        await a.join(request());
        expect(a.connection()).toEqual({ status: 'failed', ...failure });
        expect(daily.liveCalls()).toBe(0);
      }
      expect(daily.capturing()).toBe(false);
    });

    it('fails as entry-expired when Daily refuses a reconnect with the old token, and never retries with it', async () => {
      const a = make();
      await joined(a);
      const first = daily.call;
      first.network('signaling', 'interrupted');
      expect(a.connection().status).toBe('reconnecting');
      first.dailyError('tokenExpired');
      await flush();
      expect(a.connection()).toEqual({
        status: 'failed',
        reason: 'entry-expired',
        retryable: true,
      });
      expect(daily.calls.length).toBe(1);
      expect(daily.liveCalls()).toBe(0);
    });

    it('ends when Daily leaves the meeting on its own', async () => {
      const a = make();
      await joined(a);
      daily.call.emit('left-meeting', {});
      await flush();
      expect(a.connection()).toEqual({ status: 'left', cause: 'ended' });
      expect(daily.liveCalls()).toBe(0);
    });

    it('fails on a lost connection, as network or offline', async () => {
      const a = make();
      await joined(a);
      daily.call.dailyError('connectionLost');
      await flush();
      expect(a.connection()).toEqual({ status: 'failed', reason: 'network' });
    });

    it('shows reconnecting while any connection is interrupted, joined once all are back', async () => {
      const a = make();
      await joined(a);
      const c = daily.call;
      c.network('sfu', 'interrupted');
      c.network('signaling', 'interrupted');
      expect(a.connection().status).toBe('reconnecting');
      c.network('sfu', 'connected');
      expect(a.connection().status).toBe('reconnecting');
      c.network('signaling', 'connected');
      expect(a.connection().status).toBe('joined');
      c.addRemote({ session_id: 'p', user_id: 'p', user_name: '' });
      c.network('peer-to-peer', 'interrupted', 'p');
      expect(a.connection().status).toBe('reconnecting');
      c.removeRemote('p');
      expect(a.connection().status).toBe('joined');
    });

    describe('the roster follows Daily, not the events that reached us', () => {
      // Real device, Safari, 2026-11-13: a peer left while the lid was
      // closed and stayed in the list 11+ minutes after the reconnect.
      const three = async () => {
        daily.waiting = [
          { session_id: 'r1', user_id: 'r1', user_name: 'Maria' },
          { session_id: 'r2', user_id: 'r2', user_name: 'Daniel' },
        ];
        const a = make();
        await joined(a);
        expect(a.participants().length).toBe(3);
        return a;
      };
      const tiles = () => container.querySelectorAll('.sneat-daily-tile');

      it('rebuilds it from participants() when signalling reconnects, so a missed participant-left leaves no ghost', async () => {
        const a = await three();
        const c = daily.call;
        c.network('signaling', 'interrupted');
        c.dropRemoteSilently('r2');
        c.network('signaling', 'connected');
        expect(a.connection().status).toBe('joined');
        expect(a.participants().map((p) => p.alias)).toEqual([
          'AbCdEfGhIjKlMnOpQrStUvWxYz012345-1',
          'r1',
        ]);
        expect(tiles().length).toBe(2);
      });

      it('rebuilds it when the media connection comes back too', async () => {
        const a = await three();
        daily.call.network('sfu', 'interrupted');
        daily.call.dropRemoteSilently('r1');
        daily.call.network('sfu', 'connected');
        expect(a.participants().map((p) => p.alias)).not.toContain('r1');
        expect(tiles().length).toBe(2);
      });

      it('rebuilds it when the page is shown again and when the browser is back online', async () => {
        const a = await three();
        daily.call.dropRemoteSilently('r2');
        document.dispatchEvent(new Event('visibilitychange'));
        expect(a.participants().length).toBe(2);
        daily.call.dropRemoteSilently('r1');
        window.dispatchEvent(new Event('online'));
        expect(a.participants().length).toBe(1);
        expect(tiles().length).toBe(1);
      });

      it('checks it every 5 s while joined, redrawing only when someone came or went', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        const a = await three();
        const drawn = tiles()[1];
        vi.advanceTimersByTime(5000);
        // Nothing changed: the same tile elements, no new list.
        const list = a.participants();
        vi.advanceTimersByTime(5000);
        expect(a.participants()).toBe(list);
        expect(tiles()[1]).toBe(drawn);
        daily.call.dropRemoteSilently('r2');
        // No event at all: only the check finds it, within one period.
        expect(a.participants().length).toBe(3);
        vi.advanceTimersByTime(5000);
        expect(a.participants().length).toBe(2);
        expect(tiles().length).toBe(2);
      });

      it('stops checking when the call ends: no reads of a released call object', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        const a = await three();
        const call = daily.call;
        call.dailyError('ejected');
        await vi.advanceTimersByTimeAsync(10);
        const reads = daily.participantsReads;
        document.dispatchEvent(new Event('visibilitychange'));
        window.dispatchEvent(new Event('online'));
        await vi.advanceTimersByTimeAsync(20000);
        expect(daily.participantsReads).toBe(reads);
        expect(a.participants()).toEqual([]);
        expect(logs()).not.toContain('destroy()');
      });

      it("logs once, redacted, when Daily's own list and its server count disagree for 10 s (a ghost in Daily itself)", async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        await three();
        daily.presentOverride = 2;
        vi.advanceTimersByTime(5000);
        expect(logs()).not.toContain('roster');
        vi.advanceTimersByTime(15000);
        const roster = logged.filter((l) =>
          l.message?.includes('DailyRoomAdapter: roster'),
        );
        expect(roster.length).toBe(1);
        expect(String(roster[0].error)).toContain(
          'participants() lists 3, participantCounts().present is 2',
        );
      });
    });

    it('reports a poor connection only once it has lasted', async () => {
      const a = make({ poorConnectionAfterMs: 4000 });
      await joined(a);
      vi.useFakeTimers();
      daily.call.quality('bad');
      vi.advanceTimersByTime(3000);
      expect(a.connectionQuality()).toBeUndefined();
      daily.call.quality('good');
      vi.advanceTimersByTime(5000);
      expect(a.connectionQuality()).toBe('good');
      daily.call.quality('bad');
      daily.call.quality('bad');
      vi.advanceTimersByTime(4000);
      expect(a.connectionQuality()).toBe('poor');
      daily.call.quality('warning');
      expect(a.connectionQuality()).toBe('good');
      vi.useRealTimers();
    });

    it('shows the newest device list when an older answer comes late', async () => {
      const a = make();
      await joined(a);
      daily.enumerateDelays = [30];
      daily.call.emit('available-devices-updated', {});
      daily.deviceList = daily.deviceList.filter((d) => d.deviceId !== 'cam-2');
      daily.call.emit('available-devices-updated', {});
      await new Promise((r) => setTimeout(r, 60));
      await flush();
      expect(a.devices().cameras).toEqual([
        { id: 'cam-1', label: 'Front camera' },
      ]);
    });

    it('lists devices and switches them through Daily, the speaker on our audio too', async () => {
      daily.waiting = [{ session_id: 'r1', user_id: 'r1', user_name: 'R' }];
      const a = make();
      await joined(a);
      expect(a.devices()).toEqual({
        cameras: [
          { id: 'cam-1', label: 'Front camera' },
          { id: 'cam-2', label: 'Camera 2' },
        ],
        microphones: [{ id: 'mic-1', label: 'Built-in microphone' }],
        speakers: [{ id: 'spk-1', label: 'Speakers' }],
        selectedCameraId: 'cam-1',
        selectedMicrophoneId: 'mic-1',
        selectedSpeakerId: 'spk-1',
      });
      const sinks: string[] = [];
      const voice = container.querySelector('audio') as HTMLAudioElement & {
        setSinkId?: (id: string) => Promise<void>;
      };
      voice.setSinkId = async (id: string) => void sinks.push(id);
      const before = daily.call.local.video as FakeTrack;
      a.selectDevice('camera', 'cam-2');
      a.selectDevice('speaker', 'spk-1');
      await flush();
      expect(daily.call.selected.camera).toBe('cam-2');
      expect(before.readyState).toBe('ended');
      expect(daily.call.outputDeviceId).toBe('spk-1');
      expect(sinks).toEqual(['spk-1']);
      expect(a.devices().selectedCameraId).toBe('cam-2');
      a.selectDevice('microphone', 'gone');
      await flush();
      expect(logs()).toContain('setInputDevicesAsync');
      expect(a.connection().status).toBe('joined');
    });

    it('leaves: Daily destroyed, nothing captured, idempotent', async () => {
      const a = make();
      await joined(a);
      await a.leave();
      await a.leave();
      expect(a.connection()).toEqual({ status: 'left' });
      expect(daily.liveCalls()).toBe(0);
      expect(daily.capturing()).toBe(false);
      expect(container.children.length).toBe(0);
    });

    it('keeps a failure on screen through the leave that follows it', async () => {
      const a = make();
      await joined(a);
      daily.call.fatal('connection-error');
      await flush();
      await a.leave();
      expect(a.connection().status).toBe('failed');
    });
  });

  describe('preview', () => {
    /** daily-js still downloading: `load` settles only when told to. */
    const slowLoad = () => {
      let done: () => void = () => undefined;
      const gate = new Promise<void>((r) => (done = r));
      const a = make({
        load: async () => {
          loads++;
          await gate;
          return daily;
        },
      });
      return { a, loaded: done };
    };

    it('Check camera, then Join before daily-js has loaded: joins, one call object, the preview never in the way', async () => {
      const { a, loaded } = slowLoad();
      const ac = new AbortController();
      const preview = a.preview(container, ac.signal);
      // The room aborts the preview for the join, then joins, in one task.
      ac.abort('join');
      const join = a.join(request());
      loaded();
      await Promise.all([preview, join]);
      await flush();
      expect(a.connection().status).toBe('joined');
      expect(daily.liveCalls()).toBe(1);
      expect(daily.call.joinOptions?.token).toBe(TOKEN);
    });

    it('Check, Hide, Check before daily-js has loaded: the second preview shows, one call object', async () => {
      const { a, loaded } = slowLoad();
      const first = new AbortController();
      const one = a.preview(container, first.signal);
      first.abort();
      const second = new AbortController();
      const two = a.preview(container, second.signal);
      loaded();
      await Promise.all([one, two]);
      await flush();
      expect(container.querySelector('video')).not.toBeNull();
      expect(daily.liveCalls()).toBe(1);
      second.abort();
      await flush();
      expect(daily.liveCalls()).toBe(0);
    });

    it('starts the camera only (no microphone), resolves once the picture shows, and lets go on Hide', async () => {
      const a = make();
      const box = document.createElement('div');
      const ac = new AbortController();
      await a.preview(box, ac.signal);
      expect(daily.call.startCameraOptions).toEqual({
        startVideoOff: false,
        startAudioOff: true,
      });
      expect(daily.call.local.audio).toBeUndefined();
      const video = box.querySelector('video') as HTMLVideoElement;
      expect(playing(video)).toBe(daily.call.local.video);
      expect(a.participants()).toEqual([]);
      expect(a.connection().status).toBe('idle');
      ac.abort();
      expect(box.children.length).toBe(0);
      await flush();
      expect(daily.liveCalls()).toBe(0);
      expect(daily.capturing()).toBe(false);
    });

    it('rejects a blocked or missing camera with the reason, released', async () => {
      const a = make();
      daily.camera = 'denied';
      await expect(
        a.preview(container, new AbortController().signal),
      ).rejects.toEqual({
        reason: 'permission-denied-camera',
      });
      daily.camera = 'missing';
      await expect(
        a.preview(container, new AbortController().signal),
      ).rejects.toEqual({ reason: 'no-camera' });
      daily.camera = 'ok';
      daily.startCameraRejects = true;
      await expect(
        a.preview(container, new AbortController().signal),
      ).rejects.toEqual({
        reason: 'permission-denied-camera',
      });
      await flush();
      expect(daily.liveCalls()).toBe(0);
    });

    it('lets go when aborted while the camera is still starting (a prompt left open)', async () => {
      daily.startCameraHangs = true;
      const a = make();
      const ac = new AbortController();
      const shown = a.preview(container, ac.signal);
      await flush();
      expect(daily.liveCalls()).toBe(1);
      ac.abort('timeout');
      await shown;
      await flush();
      expect(daily.liveCalls()).toBe(0);
    });

    it('hands its call object to the join of the same task: one call object, the camera never off, the microphone turned on', async () => {
      const a = make();
      const ac = new AbortController();
      await a.preview(container, ac.signal);
      const camera = daily.call.local.video as FakeTrack;
      ac.abort('join');
      await a.join(request({ startCameraOn: true, startMicOn: true }));
      await flush();
      expect(a.connection().status).toBe('joined');
      expect(daily.created).toBe(1);
      expect(camera.readyState).toBe('live');
      expect(daily.call.joinOptions?.videoSource).toBeUndefined();
      expect(a.micOn()).toBe(true);
      expect(daily.call.local.audioOn).toBe(true);
      expect(
        (container.querySelector('video') as HTMLVideoElement).srcObject,
      ).not.toBeNull();
    });

    it('never hands over a preview whose picture has not shown yet', async () => {
      daily.startCameraHangs = true;
      const a = make();
      const ac = new AbortController();
      void a.preview(container, ac.signal);
      await flush();
      ac.abort('join');
      daily.startCameraHangs = false;
      await joined(a);
      expect(daily.created).toBe(2);
      expect(daily.liveCalls()).toBe(1);
    });

    it('a camera-off join after a preview starts a fresh call object once the preview one is gone', async () => {
      const a = make();
      const ac = new AbortController();
      await a.preview(container, ac.signal);
      ac.abort();
      await joined(a, { startCameraOn: false });
      expect(daily.created).toBe(2);
      expect(daily.calls[0].destroyed).toBe(true);
      expect(daily.call.local.video).toBeUndefined();
    });

    it('Check, Hide, Check: one call object at a time', async () => {
      const a = make();
      const first = new AbortController();
      await a.preview(container, first.signal);
      first.abort();
      const second = new AbortController();
      await a.preview(container, second.signal);
      expect(daily.liveCalls()).toBe(1);
      second.abort();
      await flush();
      expect(daily.liveCalls()).toBe(0);
    });

    it('does nothing for a signal already aborted, and refuses during a call', async () => {
      const a = make();
      const ac = new AbortController();
      ac.abort();
      await a.preview(container, ac.signal);
      expect(loads).toBe(0);
      await joined(a);
      await expect(
        a.preview(document.createElement('div'), new AbortController().signal),
      ).rejects.toEqual({ reason: 'other' });
    });

    it('lets go when destroyed with a preview showing', async () => {
      const a = make();
      await a.preview(container, new AbortController().signal);
      a.destroy();
      await flush();
      expect(daily.liveCalls()).toBe(0);
      expect(daily.capturing()).toBe(false);
    });
  });

  describe('what it never does', () => {
    it('calls no Daily method beyond media, devices and leaving (no recording, transcription, screen share, chat)', async () => {
      const a = make();
      const ac = new AbortController();
      await a.preview(container, ac.signal);
      ac.abort('join');
      await a.join(request());
      await flush();
      a.setMicOn(false);
      a.setCameraOn(false);
      a.selectDevice('camera', 'cam-2');
      a.selectDevice('microphone', 'mic-1');
      a.selectDevice('speaker', 'spk-1');
      a.focusParticipant('x');
      daily.call.quality('bad');
      daily.call.network('sfu', 'interrupted');
      daily.call.emit('nonfatal-error', {
        type: 'input-settings-error',
        errorMsg: 'x',
      });
      await a.leave();
      const used = new Set(daily.calls.flatMap((c) => [...c.accessed]));
      expect([...used].filter((m) => !DAILY_METHODS_USED.has(m))).toEqual([]);
      expect(
        [...used].some((m) =>
          /record|transcri|screen|chat|message|stream|dial/i.test(m),
        ),
      ).toBe(false);
    });

    it('never puts the token in a log, a signal or the page, whatever Daily says', async () => {
      const a = make();
      daily.nextJoin = { fatal: 'connection-error' };
      await a.join(request());
      daily.nextJoin = 'reject';
      await a.join(request());
      await joined(a);
      daily.call.emit('nonfatal-error', {
        type: 'meeting-session-data-error',
        errorMsg: `bad ${TOKEN}`,
        details: { token: TOKEN },
      });
      daily.call.cameraError(['video'], 'unknown');
      daily.call.fatal('exp-token', `expired: ${URL_OK}?t=${TOKEN}`);
      await flush();
      expect(logged.length).toBeGreaterThan(3);
      expect(logs()).not.toContain(TOKEN);
      expect(logs()).not.toContain('c2VjcmV0');
      expect(
        JSON.stringify([a.connection(), a.participants(), a.devices()]),
      ).not.toContain(TOKEN);
      expect(document.body.innerHTML).not.toContain(TOKEN);
    });

    it('keeps working when the logger throws', async () => {
      const a = make({
        logger: {
          logError: () => {
            throw new Error('logger down');
          },
        },
      });
      daily.nextJoin = 'reject';
      await a.join(request());
      expect(a.connection()).toMatchObject({ reason: 'network' });
    });

    it('logs to the console when no logger is given', async () => {
      const warn = vi
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);
      const a = new DailyRoomAdapter({ load: async () => daily });
      adapters.push(a);
      daily.nextJoin = 'reject';
      await a.join(request());
      expect(warn).toHaveBeenCalledWith(
        'DailyRoomAdapter: join',
        expect.any(Error),
      );
      expect(
        JSON.stringify(warn.mock.calls.map((c) => String(c[1]))),
      ).not.toContain(TOKEN);
      warn.mockRestore();
    });
  });
});
