import { FakeMeetingMediaAdapter } from '@sneat/ext-meeting/testing';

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
});
