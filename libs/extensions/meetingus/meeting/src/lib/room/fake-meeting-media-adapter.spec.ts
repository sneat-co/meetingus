import { FakeMeetingMediaAdapter } from '@sneat/extension-meetingus-ui/testing';

describe('FakeMeetingMediaAdapter', () => {
  const container = document.createElement('div');
  const request = (over = {}) => ({
    credential: 'c',
    startCameraOn: true,
    startMicOn: false,
    container,
    ...over,
  });

  it('joins, publishes you and the people already there, and leaves', async () => {
    const a = new FakeMeetingMediaAdapter();
    a.remoteParticipants = [
      {
        alias: 'r',
        displayName: 'R',
        isLocal: false,
        audioOn: true,
        videoOn: true,
        isActiveSpeaker: false,
      },
    ];
    await a.join(request());
    expect(a.connection()).toEqual({ status: 'joined' });
    expect(a.participants().map((p) => p.alias)).toEqual(['local', 'r']);
    expect(a.cameraOn()).toBe(true);
    expect(a.micOn()).toBe(false);
    a.setMicOn(true);
    a.setCameraOn(false);
    expect(a.participants()[0]).toMatchObject({
      audioOn: true,
      videoOn: false,
    });
    a.speak('r');
    expect(a.participants()[1].isActiveSpeaker).toBe(true);
    await a.leave();
    expect(a.connection()).toEqual({ status: 'left' });
    expect(a.participants()).toEqual([]);
  });

  it('does not duplicate you when the list already has you', async () => {
    const a = new FakeMeetingMediaAdapter();
    a.setParticipants([
      {
        alias: 'me',
        displayName: 'Me',
        isLocal: true,
        audioOn: true,
        videoOn: true,
        isActiveSpeaker: false,
      },
    ]);
    await a.join(request());
    expect(a.participants().length).toBe(1);
  });

  it('fails once when told to, and is destroyed once', async () => {
    const a = new FakeMeetingMediaAdapter();
    a.failNextJoinWith('room-full');
    await a.join(request());
    expect(a.connection()).toEqual({ status: 'failed', reason: 'room-full' });
    await a.join(request());
    expect(a.connection().status).toBe('joined');
    a.destroy();
    a.destroy();
    expect(a.destroyCount).toBe(1);
  });

  it('selects devices of every kind', () => {
    const a = new FakeMeetingMediaAdapter();
    a.selectDevice('camera', 'c2');
    a.selectDevice('microphone', 'm2');
    a.selectDevice('speaker', 's2');
    expect(a.devices()).toMatchObject({
      selectedCameraId: 'c2',
      selectedMicrophoneId: 'm2',
      selectedSpeakerId: 's2',
    });
  });

  it('keeps no credential and refuses join after destroy', async () => {
    const a = new FakeMeetingMediaAdapter();
    let seen = '';
    a.onJoin = (r) => (seen = r.credential);
    await a.join(request({ credential: 'SECRET' }));
    expect(seen).toBe('SECRET');
    expect(JSON.stringify(a.joinRequests[0].credential)).toBe('"[redacted]"');
    expect(a.lastContainer?.className).toBe('sneat-meeting-media-root');
    a.destroy();
    await expect(a.join(request())).rejects.toThrow('destroyed');
    expect(a.joinRequests.length).toBe(1);
  });

  it('can hold a join at a gate, fail a leave once and carry failure details', async () => {
    const a = new FakeMeetingMediaAdapter();
    let open: () => void = () => undefined;
    a.joinGate = new Promise<void>((r) => (open = r));
    const joining = a.join(request());
    expect(a.connection().status).toBe('joining');
    open();
    await joining;
    expect(a.connection().status).toBe('joined');
    a.failNextLeave = true;
    await expect(a.leave()).rejects.toThrow('leave failed');
    await a.leave();
    expect(a.leaveCount).toBe(2);
    a.failConnection('other', { message: 'M', retryable: false });
    expect(a.connection()).toEqual({
      status: 'failed',
      reason: 'other',
      message: 'M',
      retryable: false,
    });
    a.setDevices({ cameras: [], microphones: [], speakers: [] });
    expect(a.devices().cameras).toEqual([]);
    a.addRemote({
      alias: 'x',
      displayName: 'X',
      isLocal: false,
      audioOn: true,
      videoOn: true,
      isActiveSpeaker: false,
    });
    a.focusParticipant('x');
    expect(a.focusedAlias).toBe('x');
    a.kick();
    expect(a.connection().status).toBe('left');
    a.dropConnection();
    a.restoreConnection();
    a.holdJoin();
  });

  it('draws a placeholder preview, touching no camera, and clears it on abort', async () => {
    const a = new FakeMeetingMediaAdapter();
    const box = document.createElement('div');
    const ac = new AbortController();
    await a.preview(box, ac.signal);
    expect(a.previewActive).toBe(true);
    expect(box.children.length).toBe(1);
    expect(box.firstElementChild?.className).toBe('sneat-meeting-media-root');
    ac.abort();
    expect(a.previewActive).toBe(false);
    expect(box.children.length).toBe(0);
    a.failNextPreviewWith('permission-denied-camera');
    await expect(a.preview(box, new AbortController().signal)).rejects.toEqual({
      reason: 'permission-denied-camera',
    });
    a.destroy();
    await expect(
      a.preview(box, new AbortController().signal),
    ).rejects.toThrow();
    expect(a.previewCount).toBe(2);
  });

  it('holds a preview until released or aborted, and can keep its camera for the join', async () => {
    const a = new FakeMeetingMediaAdapter();
    const box = document.createElement('div');
    const release = a.holdNextPreview();
    const first = new AbortController();
    const shown = a.preview(box, first.signal);
    await Promise.resolve();
    expect(box.children.length).toBe(0);
    release();
    await shown;
    expect(a.previewActive).toBe(true);
    first.abort('join');
    expect(a.previewAbortReasons).toEqual(['join']);
    expect(a.previewActive).toBe(false);

    a.keepPreviewForJoin = true;
    const second = new AbortController();
    await a.preview(box, second.signal);
    second.abort('join');
    expect(a.previewHeldForJoin).toBe(true);
    expect(a.previewActive).toBe(true);
    await a.join(request());
    expect(a.joinReusedPreview).toBe(true);
    expect(a.previewActive).toBe(false);

    a.holdNextPreview();
    const third = new AbortController();
    const waiting = a.preview(box, third.signal);
    third.abort();
    await waiting;
    expect(box.children.length).toBe(0);
  });

  it('lets go of a camera kept for join when no join follows in that task', async () => {
    const a = new FakeMeetingMediaAdapter();
    a.keepPreviewForJoin = true;
    const box = document.createElement('div');
    const ac = new AbortController();
    await a.preview(box, ac.signal);
    ac.abort('join');
    expect(a.previewHeldForJoin).toBe(true);
    await new Promise((r) => setTimeout(r));
    expect(a.previewHeldForJoin).toBe(false);
    expect(a.previewActive).toBe(false);
    expect(a.previewKeptWithoutJoin).toBe(1);
  });

  it('reports the connection quality it is told', () => {
    const a = new FakeMeetingMediaAdapter();
    expect(a.connectionQuality()).toBeUndefined();
    a.setConnectionQuality('poor');
    expect(a.connectionQuality()).toBe('poor');
  });
});
