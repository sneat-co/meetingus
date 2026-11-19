// Test helper (not a spec file): the `MeetingMediaAdapter` contract as a
// suite any adapter runs (meeting-media-adapter-contract.spec.ts runs it for
// the fake and for `DailyRoomAdapter` over a fake daily-js). Each case is a
// rule of meeting-media-adapter.ts or of the room's use of an adapter.
import {
  IMeetingJoinRequest,
  MEETING_MEDIA_ROOT_CLASS,
  MeetingMediaAdapter,
} from './meeting-media-adapter';

export interface IAdapterContractHarness<A extends MeetingMediaAdapter> {
  create(): A;
  /** A device, a call object or the network was touched since `create`. */
  touched(): boolean;
  /** A camera or microphone of this device is capturing now. */
  capturing(): boolean;
  /** Lets the provider's asynchronous work finish. */
  settle(): Promise<void>;
  /** Keeps the next `join` in `joining`; returns what lets it go on. */
  holdJoin(adapter: A): () => void;
  /** Real ids of a camera, a microphone and a speaker the adapter lists. */
  readonly deviceIds: { camera: string; microphone: string; speaker: string };
  /** Arranges the adapter to keep a preview's camera for `'join'`, if it can. */
  keepPreviewForJoin?(adapter: A): void;
  /** Extra fields a join request needs for this provider (a room URL). */
  readonly request?: Partial<IMeetingJoinRequest>;
}

const SECRET = 'eyJhbGciOiJIUzI1NiJ9.eyJleHAiOjF9.c2lnbmF0dXJl';

export function describeMeetingMediaAdapterContract<
  A extends MeetingMediaAdapter,
>(name: string, h: IAdapterContractHarness<A>): void {
  describe(`MeetingMediaAdapter contract: ${name}`, () => {
    let container: HTMLElement;
    const request = (
      over: Partial<IMeetingJoinRequest> = {},
    ): IMeetingJoinRequest => ({
      credential: SECRET,
      startCameraOn: true,
      startMicOn: true,
      container,
      ...h.request,
      ...over,
    });
    const joined = async (a: A, over: Partial<IMeetingJoinRequest> = {}) => {
      await a.join(request(over));
      await h.settle();
      expect(a.connection().status).toBe('joined');
    };

    beforeEach(() => {
      container = document.createElement('div');
      document.body.append(container);
    });
    afterEach(() => container.remove());

    it('touches no device, call object or network before join or preview', async () => {
      const a = h.create();
      expect(a.connection()).toEqual({ status: 'idle' });
      expect(a.participants()).toEqual([]);
      a.devices();
      a.cameraOn();
      a.micOn();
      a.connectionQuality?.();
      await h.settle();
      expect(h.touched()).toBe(false);
      a.destroy();
    });

    it('joins with the camera and microphone asked for, you listed once as local, in one root element', async () => {
      const a = h.create();
      await joined(a, { startCameraOn: true, startMicOn: false });
      expect(a.cameraOn()).toBe(true);
      expect(a.micOn()).toBe(false);
      const me = a.participants().filter((p) => p.isLocal);
      expect(me.length).toBe(1);
      expect(me[0]).toMatchObject({ videoOn: true, audioOn: false });
      expect(container.children.length).toBe(1);
      expect(container.firstElementChild?.classList).toContain(
        MEETING_MEDIA_ROOT_CLASS,
      );
      await a.leave();
      a.destroy();
    });

    it('joins with the camera off (audio only)', async () => {
      const a = h.create();
      await joined(a, { startCameraOn: false, startMicOn: true });
      expect(a.cameraOn()).toBe(false);
      expect(a.micOn()).toBe(true);
      expect(a.participants().find((p) => p.isLocal)?.videoOn).toBe(false);
      await a.leave();
      a.destroy();
    });

    it('turns the camera and microphone on and off, in the signals and on your own entry', async () => {
      const a = h.create();
      await joined(a, { startCameraOn: true, startMicOn: true });
      a.setMicOn(false);
      a.setCameraOn(false);
      expect(a.micOn()).toBe(false);
      expect(a.cameraOn()).toBe(false);
      await h.settle();
      expect(a.participants().find((p) => p.isLocal)).toMatchObject({
        audioOn: false,
        videoOn: false,
      });
      a.setMicOn(true);
      await h.settle();
      expect(a.micOn()).toBe(true);
      expect(a.participants().find((p) => p.isLocal)?.audioOn).toBe(true);
      await a.leave();
      a.destroy();
    });

    it('leaves: left, nobody listed, nothing capturing', async () => {
      const a = h.create();
      await joined(a);
      await a.leave();
      await h.settle();
      expect(a.connection().status).toBe('left');
      expect(a.participants()).toEqual([]);
      expect(h.capturing()).toBe(false);
      a.destroy();
    });

    it('joins again after leaving', async () => {
      const a = h.create();
      await joined(a);
      await a.leave();
      await joined(a);
      await a.leave();
      await h.settle();
      expect(h.capturing()).toBe(false);
      a.destroy();
    });

    it('refuses join after destroy, touching nothing', async () => {
      const a = h.create();
      a.destroy();
      a.destroy();
      await expect(a.join(request())).rejects.toThrow();
      await h.settle();
      expect(h.touched()).toBe(false);
      expect(h.capturing()).toBe(false);
    });

    it('destroy in the middle of a join: the join settles, nothing keeps capturing', async () => {
      const a = h.create();
      const release = h.holdJoin(a);
      const joining = a.join(request()).catch(() => undefined);
      await h.settle();
      expect(a.connection().status).toBe('joining');
      a.destroy();
      release();
      await joining;
      await h.settle();
      expect(h.capturing()).toBe(false);
    });

    it('leave in the middle of a join: the join settles, nothing keeps capturing', async () => {
      const a = h.create();
      const release = h.holdJoin(a);
      const joining = a.join(request());
      await h.settle();
      await a.leave();
      release();
      await joining;
      await h.settle();
      expect(a.connection().status).not.toBe('joined');
      expect(h.capturing()).toBe(false);
      a.destroy();
    });

    it('selects a device of every kind', async () => {
      const a = h.create();
      await joined(a);
      a.selectDevice('camera', h.deviceIds.camera);
      a.selectDevice('microphone', h.deviceIds.microphone);
      a.selectDevice('speaker', h.deviceIds.speaker);
      await h.settle();
      expect(a.devices()).toMatchObject({
        selectedCameraId: h.deviceIds.camera,
        selectedMicrophoneId: h.deviceIds.microphone,
        selectedSpeakerId: h.deviceIds.speaker,
      });
      await a.leave();
      a.destroy();
    });

    it('keeps the credential out of every signal', async () => {
      const a = h.create();
      await joined(a);
      const seen = JSON.stringify([
        a.connection(),
        a.participants(),
        a.devices(),
        a.cameraOn(),
        a.micOn(),
        a.connectionQuality?.(),
      ]);
      expect(seen).not.toContain(SECRET);
      expect(container.innerHTML).not.toContain(SECRET);
      await a.leave();
      a.destroy();
    });

    it('gives every participant a unique alias', async () => {
      const a = h.create();
      await joined(a);
      const aliases = a.participants().map((p) => p.alias);
      expect(new Set(aliases).size).toBe(aliases.length);
      await a.leave();
      a.destroy();
    });

    describe('preview', () => {
      it('draws one root and, on an abort without a reason, empties the container and lets go', async () => {
        const a = h.create();
        if (!a.preview) return;
        const ac = new AbortController();
        await a.preview(container, ac.signal);
        expect(container.children.length).toBe(1);
        expect(container.firstElementChild?.classList).toContain(
          MEETING_MEDIA_ROOT_CLASS,
        );
        ac.abort();
        expect(container.children.length).toBe(0);
        await h.settle();
        expect(h.capturing()).toBe(false);
        a.destroy();
      });

      it("hands the camera to a join called in the same task as an abort with 'join'", async () => {
        const a = h.create();
        if (!a.preview) return;
        h.keepPreviewForJoin?.(a);
        const box = document.createElement('div');
        const ac = new AbortController();
        await a.preview(box, ac.signal);
        ac.abort('join');
        const joining = a.join(request({ startCameraOn: true }));
        await joining;
        await h.settle();
        expect(a.connection().status).toBe('joined');
        expect(a.cameraOn()).toBe(true);
        await a.leave();
        await h.settle();
        expect(h.capturing()).toBe(false);
        a.destroy();
      });

      it("lets go of a camera kept for 'join' when no join follows in that task", async () => {
        const a = h.create();
        if (!a.preview) return;
        h.keepPreviewForJoin?.(a);
        const ac = new AbortController();
        await a.preview(container, ac.signal);
        ac.abort('join');
        await new Promise((r) => setTimeout(r));
        await h.settle();
        expect(h.capturing()).toBe(false);
        a.destroy();
      });

      it("lets go of a camera kept for 'join' on leave and on destroy", async () => {
        for (const end of ['leave', 'destroy'] as const) {
          const a = h.create();
          if (!a.preview) return;
          h.keepPreviewForJoin?.(a);
          const ac = new AbortController();
          await a.preview(container, ac.signal);
          ac.abort('join');
          if (end === 'leave') await a.leave();
          else a.destroy();
          await h.settle();
          expect(h.capturing()).toBe(false);
          a.destroy();
        }
      });

      it('refuses a preview after destroy', async () => {
        const a = h.create();
        if (!a.preview) return;
        a.destroy();
        await expect(
          a.preview(container, new AbortController().signal),
        ).rejects.toBeDefined();
        await h.settle();
        expect(h.touched()).toBe(false);
      });
    });
  });
}
