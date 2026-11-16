import { TestBed } from '@angular/core/testing';
import { HttpErrorResponse, HttpHeaders } from '@angular/common/http';
import { Observable, map, of, throwError, timer } from 'rxjs';
import { SneatApiService } from '@sneat/api';
import { MeetingusRoomClient } from './room-client';
import { MEETINGUS_ROOM_FRAME_FACTORY, MeetingusRoomFrame } from './room-frame';
import {
  IRoomEnterResponse,
  MeetingusRoomRef,
  MeetingusRoomState,
} from './room-models';

const ref: MeetingusRoomRef = {
  product: 'committedme',
  spaceID: 's1',
  meetingID: 'm1',
};
const SECRET = 'tok-SECRET-abc123';

type Reply = IRoomEnterResponse | Record<string, unknown> | HttpErrorResponse;

class FakeFrame implements MeetingusRoomFrame {
  joined: { url: string; token: string }[] = [];
  left = 0;
  destroyed = 0;
  joinError: unknown;
  private cb?: () => void;
  join = vi.fn(async (o: { url: string; token: string }) => {
    if (this.joinError) throw this.joinError;
    this.joined.push(o);
  });
  leave = vi.fn(async () => {
    this.left++;
  });
  destroy = vi.fn(async () => {
    this.destroyed++;
  });
  on = vi.fn((_e: 'left-meeting', cb: () => void) => {
    this.cb = cb;
  });
  fireLeft() {
    this.cb?.();
  }
}

describe('MeetingusRoomClient', () => {
  let enterReplies: Reply[];
  let statusReplies: Reply[];
  let calls: { endpoint: string; body: Record<string, unknown> }[];
  let frame: FakeFrame;
  let client: MeetingusRoomClient;
  let parent: HTMLElement;
  let consoleSpies: ReturnType<typeof vi.spyOn>[];

  const reply = (r: Reply): Observable<unknown> =>
    r instanceof Error || r instanceof HttpErrorResponse
      ? throwError(() => r)
      : of(r);

  beforeEach(() => {
    vi.useFakeTimers();
    enterReplies = [];
    statusReplies = [];
    calls = [];
    frame = new FakeFrame();
    parent = document.createElement('div');
    consoleSpies = (['log', 'info', 'warn', 'error', 'debug'] as const).map(
      (m) => vi.spyOn(console, m).mockImplementation(() => undefined),
    );
    const api = {
      post: vi.fn((endpoint: string, body: Record<string, unknown>) => {
        calls.push({ endpoint, body });
        const q =
          endpoint === 'meetingus/room_enter' ? enterReplies : statusReplies;
        return reply(q.shift() as Reply);
      }),
    };
    TestBed.configureTestingModule({
      providers: [
        { provide: SneatApiService, useValue: api },
        {
          provide: MEETINGUS_ROOM_FRAME_FACTORY,
          useValue: vi.fn(async () => frame),
        },
      ],
    });
    client = TestBed.inject(MeetingusRoomClient);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const run = async (): Promise<MeetingusRoomState[]> => {
    const states: MeetingusRoomState[] = [];
    let done = false;
    client.enter(ref, parent).subscribe({
      next: (s) => states.push(s),
      complete: () => (done = true),
    });
    await vi.advanceTimersByTimeAsync(60_000);
    void done;
    return states;
  };

  const admitted = (): IRoomEnterResponse => ({
    outcome: 'admitted',
    attempt: 'admitted',
    token: SECRET,
    roomURL: 'https://x.daily.co/grouptest-1',
  });

  it('joins the frame with roomURL and token when admitted', async () => {
    enterReplies = [admitted()];
    const states = await run();
    expect(states).toEqual([{ kind: 'entering' }, { kind: 'joined' }]);
    expect(frame.joined).toEqual([
      { url: 'https://x.daily.co/grouptest-1', token: SECRET },
    ]);
    expect(calls[0].endpoint).toBe('meetingus/room_enter');
    expect(calls[0].body).toMatchObject({ ...ref, role: 'participant' });
    expect(String(calls[0].body['requestID'])).toMatch(
      /^[A-Za-z0-9_-]{16,64}$/,
    );
  });

  it('polls room_enter_status while pending, then re-enters with a new requestID', async () => {
    enterReplies = [
      { outcome: 'in_progress', attempt: 'received' },
      admitted(),
    ];
    statusReplies = [
      { attempt: 'received' },
      { attempt: 'admitted', admission: 'minted' },
    ];
    const states = await run();
    expect(states[0]).toEqual({ kind: 'entering' });
    expect(states.some((s) => s.kind === 'waiting')).toBe(true);
    expect(states[states.length - 1]).toEqual({ kind: 'joined' });
    const statusCalls = calls.filter(
      (c) => c.endpoint === 'meetingus/room_enter_status',
    );
    expect(statusCalls).toHaveLength(2);
    expect(statusCalls[0].body).toMatchObject({
      ...ref,
      requestID: calls[0].body['requestID'],
    });
    const enters = calls.filter((c) => c.endpoint === 'meetingus/room_enter');
    expect(enters[1].body['requestID']).not.toBe(enters[0].body['requestID']);
  });

  it('refuses when a pending attempt turns out refused', async () => {
    enterReplies = [{ outcome: 'in_progress' }];
    statusReplies = [
      { attempt: 'refused_policy', reason: 'ended', class: 'policy' },
    ];
    const states = await run();
    expect(states[states.length - 1]).toEqual({
      kind: 'refused',
      reason: 'ended',
      class: 'policy',
    });
  });

  it('waits retryAfter and re-enters with a NEW requestID on a retry-class refusal', async () => {
    enterReplies = [
      {
        outcome: 'refused',
        reason: 'checking_devices',
        class: 'retry',
        retryAfter: 3,
      },
      admitted(),
    ];
    const states = await run();
    expect(states).toContainEqual({
      kind: 'waiting',
      retryAfterMs: 3000,
      reason: 'checking_devices',
    });
    expect(states[states.length - 1]).toEqual({ kind: 'joined' });
    const enters = calls.filter((c) => c.endpoint === 'meetingus/room_enter');
    expect(enters).toHaveLength(2);
    expect(enters[1].body['requestID']).not.toBe(enters[0].body['requestID']);
  });

  it('treats HTTP 429 as a retry using the Retry-After header', async () => {
    enterReplies = [
      new HttpErrorResponse({
        status: 429,
        headers: new HttpHeaders({ 'Retry-After': '2' }),
        error: { error: 'rate_limited' },
      }),
      admitted(),
    ];
    const states = await run();
    expect(states).toContainEqual({
      kind: 'waiting',
      retryAfterMs: 2000,
      reason: 'rate_limited',
    });
    expect(states[states.length - 1]).toEqual({ kind: 'joined' });
  });

  it('refuses with class policy and does not create a frame', async () => {
    enterReplies = [
      { outcome: 'refused', reason: 'not_booked', class: 'policy' },
    ];
    const states = await run();
    expect(states).toEqual([
      { kind: 'entering' },
      { kind: 'refused', reason: 'not_booked', class: 'policy' },
    ]);
    expect(frame.join).not.toHaveBeenCalled();
  });

  it('refuses with class service on a service refusal, an HTTP failure or a bad admit', async () => {
    enterReplies = [
      { outcome: 'refused', reason: 'authority_unavailable', class: 'service' },
    ];
    expect((await run()).pop()).toEqual({
      kind: 'refused',
      reason: 'authority_unavailable',
      class: 'service',
    });

    enterReplies = [new HttpErrorResponse({ status: 503 })];
    expect((await run()).pop()).toEqual({
      kind: 'refused',
      reason: 'service_unavailable',
      class: 'service',
    });

    enterReplies = [new HttpErrorResponse({ status: 400 })];
    expect((await run()).pop()).toEqual({
      kind: 'refused',
      reason: 'invalid_request',
      class: 'service',
    });

    enterReplies = [{ outcome: 'admitted' }];
    expect((await run()).pop()).toEqual({
      kind: 'refused',
      reason: 'no_credential',
      class: 'service',
    });
  });

  it('refuses with service when the frame cannot join, and destroys it', async () => {
    enterReplies = [admitted()];
    frame.joinError = new Error('boom');
    const states = await run();
    expect(states.pop()).toEqual({
      kind: 'refused',
      reason: 'join_failed',
      class: 'service',
    });
    expect(frame.destroyed).toBe(1);
  });

  it('re-enters with a new requestID after already_issued, and gives up after too many tries', async () => {
    enterReplies = [{ outcome: 'already_issued' }, admitted()];
    expect((await run()).pop()).toEqual({ kind: 'joined' });

    calls = [];
    enterReplies = Array.from({ length: 20 }, () => ({
      outcome: 'already_issued',
    }));
    expect((await run()).pop()).toEqual({
      kind: 'refused',
      reason: 'too_many_attempts',
      class: 'service',
    });
  });

  it('gives up polling a pending attempt that never settles', async () => {
    enterReplies = Array.from({ length: 20 }, () => ({
      outcome: 'in_progress',
    }));
    statusReplies = Array.from({ length: 200 }, () => ({
      attempt: 'received',
    }));
    expect((await run()).pop()).toEqual({
      kind: 'refused',
      reason: 'pending_timeout',
      class: 'service',
    });
  });

  it('re-enters when a pending attempt ends as retry-class refused', async () => {
    enterReplies = [{ outcome: 'in_progress' }, admitted()];
    statusReplies = [
      { attempt: 'refused_retry', reason: 'rate_limited', class: 'retry' },
    ];
    const states = await run();
    expect(states.pop()).toEqual({ kind: 'joined' });
  });

  it('refuses service when a pending attempt ends refused_service, and on status HTTP errors', async () => {
    enterReplies = [{ outcome: 'in_progress' }];
    statusReplies = [
      {
        attempt: 'refused_service',
        reason: 'provider_error',
        class: 'service',
      },
    ];
    expect((await run()).pop()).toEqual({
      kind: 'refused',
      reason: 'provider_error',
      class: 'service',
    });

    enterReplies = [{ outcome: 'in_progress' }];
    statusReplies = [new HttpErrorResponse({ status: 500 })];
    expect((await run()).pop()).toEqual({
      kind: 'refused',
      reason: 'service_unavailable',
      class: 'service',
    });
  });

  it('emits left and completes when the frame reports left-meeting', async () => {
    enterReplies = [admitted()];
    const states: MeetingusRoomState[] = [];
    let done = false;
    client.enter(ref, parent).subscribe({
      next: (s) => states.push(s),
      complete: () => (done = true),
    });
    await vi.advanceTimersByTimeAsync(10);
    frame.fireLeft();
    await vi.advanceTimersByTimeAsync(10);
    expect(states.pop()).toEqual({ kind: 'left' });
    expect(done).toBe(true);
    expect(frame.destroyed).toBe(1);
  });

  it('leave() leaves, destroys the frame and ends the stream with left', async () => {
    enterReplies = [admitted()];
    const states: MeetingusRoomState[] = [];
    client.enter(ref, parent).subscribe((s) => states.push(s));
    await vi.advanceTimersByTimeAsync(10);
    await client.leave();
    await vi.advanceTimersByTimeAsync(10);
    expect(frame.left).toBe(1);
    expect(frame.destroyed).toBe(1);
    expect(states.pop()).toEqual({ kind: 'left' });
    await client.leave(); // idempotent
    expect(frame.destroyed).toBe(1);
  });

  it('leave() swallows frame errors', async () => {
    enterReplies = [admitted()];
    client.enter(ref, parent).subscribe();
    await vi.advanceTimersByTimeAsync(10);
    frame.leave.mockRejectedValueOnce(new Error('x'));
    await expect(client.leave()).resolves.toBeUndefined();
  });

  it('leave() while waiting cancels the retry', async () => {
    enterReplies = [
      {
        outcome: 'refused',
        reason: 'rate_limited',
        class: 'retry',
        retryAfter: 30,
      },
      admitted(),
    ];
    const states: MeetingusRoomState[] = [];
    client.enter(ref, parent).subscribe((s) => states.push(s));
    await vi.advanceTimersByTimeAsync(10);
    await client.leave();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(
      calls.filter((c) => c.endpoint === 'meetingus/room_enter'),
    ).toHaveLength(1);
    expect(frame.join).not.toHaveBeenCalled();
    expect(states.pop()).toEqual({ kind: 'left' });
  });

  it('unsubscribing destroys the frame', async () => {
    enterReplies = [admitted()];
    const sub = client.enter(ref, parent).subscribe();
    await vi.advanceTimersByTimeAsync(10);
    sub.unsubscribe();
    await vi.advanceTimersByTimeAsync(10);
    expect(frame.destroyed).toBe(1);
  });

  it('starting a new enter leaves the previous one', async () => {
    enterReplies = [admitted(), admitted()];
    client.enter(ref, parent).subscribe();
    await vi.advanceTimersByTimeAsync(10);
    client.enter(ref, parent).subscribe();
    await vi.advanceTimersByTimeAsync(10);
    expect(frame.destroyed).toBeGreaterThanOrEqual(1);
  });

  it('stops quietly when leave() lands while room_enter is in flight', async () => {
    const api = TestBed.inject(SneatApiService) as unknown as {
      post: ReturnType<typeof vi.fn>;
    };
    api.post.mockImplementationOnce(() =>
      timer(100).pipe(map(() => admitted())),
    );
    const states: MeetingusRoomState[] = [];
    client.enter(ref, parent).subscribe((s) => states.push(s));
    await vi.advanceTimersByTimeAsync(10);
    await client.leave();
    await vi.advanceTimersByTimeAsync(500);
    expect(frame.join).not.toHaveBeenCalled();
    expect(states.pop()).toEqual({ kind: 'left' });
  });

  it('stops quietly when room_enter fails after leave()', async () => {
    const api = TestBed.inject(SneatApiService) as unknown as {
      post: ReturnType<typeof vi.fn>;
    };
    api.post.mockImplementationOnce(() =>
      timer(100).pipe(
        map(() => {
          throw new HttpErrorResponse({ status: 503 });
        }),
      ),
    );
    const states: MeetingusRoomState[] = [];
    client.enter(ref, parent).subscribe((s) => states.push(s));
    await vi.advanceTimersByTimeAsync(10);
    await client.leave();
    await vi.advanceTimersByTimeAsync(500);
    expect(states.pop()).toEqual({ kind: 'left' });
  });

  it('destroys a frame that finishes loading after leave()', async () => {
    const factory = TestBed.inject(
      MEETINGUS_ROOM_FRAME_FACTORY,
    ) as unknown as ReturnType<typeof vi.fn>;
    factory.mockImplementationOnce(
      () => new Promise((r) => setTimeout(() => r(frame), 100)),
    );
    enterReplies = [admitted()];
    client.enter(ref, parent).subscribe();
    await vi.advanceTimersByTimeAsync(10);
    await client.leave();
    await vi.advanceTimersByTimeAsync(500);
    expect(frame.join).not.toHaveBeenCalled();
    expect(frame.destroyed).toBe(1);
  });

  it('swallows a frame that fails to destroy', async () => {
    enterReplies = [admitted()];
    client.enter(ref, parent).subscribe();
    await vi.advanceTimersByTimeAsync(10);
    frame.destroy.mockRejectedValueOnce(new Error('x'));
    await expect(client.leave()).resolves.toBeUndefined();
  });

  it('refuses service when the frame factory fails', async () => {
    const factory = TestBed.inject(
      MEETINGUS_ROOM_FRAME_FACTORY,
    ) as unknown as ReturnType<typeof vi.fn>;
    factory.mockRejectedValueOnce(new Error('no daily'));
    enterReplies = [admitted()];
    expect((await run()).pop()).toEqual({
      kind: 'refused',
      reason: 'join_failed',
      class: 'service',
    });
  });

  it('defaults retry waits and reasons when the server omits them', async () => {
    enterReplies = [
      { outcome: 'refused', class: 'retry' },
      { outcome: 'refused' },
    ];
    const states = await run();
    expect(states).toContainEqual({
      kind: 'waiting',
      retryAfterMs: 2000,
      reason: 'retry',
    });
    expect(states.pop()).toEqual({
      kind: 'refused',
      reason: 'refused',
      class: 'service',
    });
    enterReplies = [new HttpErrorResponse({ status: 429 }), admitted()];
    expect(await run()).toContainEqual({
      kind: 'waiting',
      retryAfterMs: 2000,
      reason: 'rate_limited',
    });
  });

  it('refuses a plain non-HTTP error as service_unavailable', async () => {
    enterReplies = [new Error('network') as unknown as HttpErrorResponse];
    expect((await run()).pop()).toEqual({
      kind: 'refused',
      reason: 'service_unavailable',
      class: 'service',
    });
  });

  it('never logs, emits or stores the token', async () => {
    enterReplies = [admitted()];
    const states = await run();
    for (const spy of consoleSpies) {
      expect(JSON.stringify(spy.mock.calls)).not.toContain(SECRET);
    }
    expect(JSON.stringify(states)).not.toContain(SECRET);
    // the fake frame (a stand-in for Daily) legitimately received it; the client must not hold it
    expect(
      JSON.stringify(Object.entries(client), (k, v) =>
        k === 'frame' ? undefined : v,
      ),
    ).not.toContain(SECRET);
    expect(JSON.stringify(Object.entries(localStorage))).not.toContain(SECRET);
    expect(JSON.stringify(Object.entries(sessionStorage))).not.toContain(
      SECRET,
    );
  });
});
