import { DailyRoomAdapter } from '@sneat/extension-meetingus-ui/daily';
import { IMeetingJoinRequest } from './meeting-media-adapter';
import { FakeDaily } from './fake-daily.test';

// The Daily adapter's side of the room's setup check: a preview asked with
// `{ microphone: true }` starts the microphone too and reports Daily's local
// audio level as `micLevel`; nothing of it outlives the preview, and a muted
// start is muted before the call ever starts.

const TOKEN =
  'eyJhbGciOiJIUzI1NiJ9.eyJleHAiOjE4MDAwMDAwMDB9.c2VjcmV0LXNpZ25hdHVyZQ';
const URL_OK =
  'https://example.daily.co/grpt-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789';

const flush = async (n = 6) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r));
};

describe('DailyRoomAdapter setup check', () => {
  let daily: FakeDaily;
  let container: HTMLElement;
  let a: DailyRoomAdapter;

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

  beforeEach(() => {
    daily = new FakeDaily();
    container = document.createElement('div');
    document.body.append(container);
    a = new DailyRoomAdapter({
      load: async () => daily,
      logger: { logError: () => undefined },
    });
  });
  afterEach(async () => {
    a.destroy();
    await flush();
    container.remove();
  });

  it('starts the microphone with the camera, reports its level, and lets both go on Hide', async () => {
    const ac = new AbortController();
    a.selectDevice('microphone', 'mic-2');
    await a.preview(container, ac.signal, { microphone: true });
    await flush();
    expect(daily.call.startCameraOptions).toEqual({
      startVideoOff: false,
      startAudioOff: false,
      audioSource: 'mic-2',
    });
    expect(daily.call.local.audio).toBeDefined();
    expect(daily.call.levelObserver).toBe(true);
    expect(a.micLevel()).toBeUndefined();
    daily.call.emitAudioLevel(0.27);
    expect(a.micLevel()).toBe(0.27);
    // Still nothing joined: a preview never enters the call.
    expect(a.connection().status).toBe('idle');
    ac.abort();
    expect(a.micLevel()).toBeUndefined();
    await flush();
    expect(daily.liveCalls()).toBe(0);
    expect(daily.capturing()).toBe(false);
  });

  it('keeps the camera-only preview without the option (no microphone, no level)', async () => {
    const ac = new AbortController();
    await a.preview(container, ac.signal);
    expect(daily.call.startCameraOptions?.startAudioOff).toBe(true);
    expect(daily.call.levelObserver).toBe(false);
    expect(a.micLevel()).toBeUndefined();
    ac.abort();
  });

  it('hands the checked devices to the call, muted first when the call starts muted', async () => {
    const ac = new AbortController();
    await a.preview(container, ac.signal, { microphone: true });
    await flush();
    daily.call.emitAudioLevel(0.4);
    ac.abort('join');
    const join = a.join(request({ startMicOn: false }));
    // Muted before the call joins: the checked microphone is never heard.
    expect(daily.call.local.audioOn).toBe(false);
    expect(daily.call.levelObserver).toBe(false);
    expect(a.micLevel()).toBeUndefined();
    await join;
    await flush();
    expect(a.connection().status).toBe('joined');
    expect(daily.created).toBe(1);
    expect(a.micOn()).toBe(false);
  });

  it('forgets the level when the preview fails or the adapter goes', async () => {
    daily.camera = 'denied';
    await expect(
      a.preview(container, new AbortController().signal, { microphone: true }),
    ).rejects.toMatchObject({ reason: 'permission-denied-camera' });
    expect(a.micLevel()).toBeUndefined();
    daily.camera = 'ok';
    await a.preview(container, new AbortController().signal, {
      microphone: true,
    });
    daily.call.emitAudioLevel(0.2);
    expect(a.micLevel()).toBe(0.2);
    a.destroy();
    expect(a.micLevel()).toBeUndefined();
  });
});
