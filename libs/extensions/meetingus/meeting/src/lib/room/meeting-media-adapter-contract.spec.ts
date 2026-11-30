import { DailyRoomAdapter } from '@sneat/extension-meetingus-ui/daily';
import { FakeMeetingMediaAdapter } from '@sneat/extension-meetingus-ui/testing';
import { FakeDaily } from './fake-daily.test';
import { describeMeetingMediaAdapterContract } from './meeting-media-adapter-contract.test';

const flush = async () => {
  for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r));
};

// The fake adapter: the reference every room spec runs against.
let fakes: FakeMeetingMediaAdapter[] = [];
describeMeetingMediaAdapterContract('FakeMeetingMediaAdapter', {
  create: () => {
    const a = new FakeMeetingMediaAdapter();
    fakes = [a];
    return a;
  },
  touched: () =>
    fakes.some((a) => a.previewCount > 0 || a.joinRequests.length > 0),
  capturing: () => fakes.some((a) => a.previewActive || a.previewHeldForJoin),
  settle: flush,
  holdJoin: (a) => {
    let open: () => void = () => undefined;
    a.joinGate = new Promise<void>((r) => (open = r));
    return () => open();
  },
  deviceIds: { camera: 'cam-1', microphone: 'mic-1', speaker: 'spk-1' },
  keepPreviewForJoin: (a) => (a.keepPreviewForJoin = true),
});

// The Daily adapter over an in-memory daily-js.
let daily = new FakeDaily();
let loads = 0;
describeMeetingMediaAdapterContract('DailyRoomAdapter', {
  create: () => {
    daily = new FakeDaily();
    loads = 0;
    return new DailyRoomAdapter({
      load: async () => {
        loads++;
        return daily;
      },
      logger: { logError: () => undefined },
    });
  },
  touched: () => loads > 0 || daily.created > 0,
  capturing: () => daily.capturing(),
  settle: flush,
  holdJoin: () => {
    let open: () => void = () => undefined;
    daily.joinGate = new Promise<void>((r) => (open = r));
    return () => open();
  },
  deviceIds: { camera: 'cam-2', microphone: 'mic-1', speaker: 'spk-1' },
  request: { roomUrl: 'https://example.daily.co/grpt-room' },
});
