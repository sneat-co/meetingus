import {
  agendaEarlyEnd as earlyEnd,
  agendaPlanUnavailableView,
  agendaTimeline as timeline,
  agendaView,
  runningAgenda as running,
} from '@sneat/extension-meetingus-ui/testing';
import {
  IMeetingAgendaVisibility,
  MeetingAgendaClient,
} from './meeting-agenda-client';
import {
  IMeetingAgendaAdjustRequest,
  IMeetingAgendaAdjustResponse,
  IMeetingAgendaReadRequest,
  IMeetingAgendaView,
  MeetingAgendaReadResponse,
} from './meeting-agenda-wire';

/** A promise the test resolves or rejects by hand. */
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface ICall<Req, Res> {
  req: Req;
  signal?: AbortSignal;
  answer: ReturnType<typeof deferred<Res>>;
}

class FakeVisibility implements IMeetingAgendaVisibility {
  isHidden = false;
  private cb?: () => void;
  unsubscribed = false;
  hidden() {
    return this.isHidden;
  }
  subscribe(cb: () => void) {
    this.cb = cb;
    return () => {
      this.unsubscribed = true;
    };
  }
  set(hidden: boolean) {
    this.isHidden = hidden;
    this.cb?.();
  }
}

describe('MeetingAgendaClient', () => {
  let reads: ICall<IMeetingAgendaReadRequest, MeetingAgendaReadResponse>[];
  let adjusts: ICall<
    IMeetingAgendaAdjustRequest,
    IMeetingAgendaAdjustResponse
  >[];
  let vis: FakeVisibility;
  let ids: number;
  let client: MeetingAgendaClient;
  const flush = () => vi.advanceTimersByTimeAsync(0);

  const make = (over: object = {}) =>
    new MeetingAgendaClient({
      read: (req, signal) => {
        const answer = deferred<MeetingAgendaReadResponse>();
        reads.push({ req, signal, answer });
        return answer.promise;
      },
      adjust: (req, signal) => {
        const answer = deferred<IMeetingAgendaAdjustResponse>();
        adjusts.push({ req, signal, answer });
        return answer.promise;
      },
      id: () => `request-id-${String(++ids).padStart(6, '0')}`,
      visibility: vis,
      random: () => 0.5,
      ...over,
    });

  const structured = (version = 1, nowSec = 100): IMeetingAgendaView =>
    agendaView(running(nowSec, { timelineVersion: version }), { skip: true });

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-12T19:01:40.000Z'));
    reads = [];
    adjusts = [];
    vis = new FakeVisibility();
    ids = 0;
    client = make();
  });
  afterEach(() => {
    client.destroy();
    vi.useRealTimers();
  });

  it('reads at once, then every 5 s while structured, sending the last etag', async () => {
    client.start();
    expect(reads.length).toBe(1);
    expect(reads[0].req).toEqual({});
    reads[0].answer.resolve(structured());
    await flush();
    expect(client.view()?.timeline.timelineVersion).toBe(1);
    expect(client.allowed().skip).toBe(true);
    await vi.advanceTimersByTimeAsync(4999);
    expect(reads.length).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(reads.length).toBe(2);
    expect(reads[1].req).toEqual({ etag: structured().etag });
  });

  it('reads slower before the start and stops once closed', async () => {
    client.start();
    reads[0].answer.resolve(
      agendaView(timeline(-300, { phase: 'not_started' })),
    );
    await flush();
    await vi.advanceTimersByTimeAsync(14999);
    expect(reads.length).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(reads.length).toBe(2);
    reads[1].answer.resolve(
      agendaView(timeline(2000, { phase: 'closed', timelineVersion: 2 })),
    );
    await flush();
    await vi.advanceTimersByTimeAsync(600000);
    expect(reads.length).toBe(2);
  });

  it('never reads more often than every 2 s', async () => {
    client = make({ intervalMs: 500 });
    client.start();
    reads[0].answer.resolve(structured());
    await flush();
    await vi.advanceTimersByTimeAsync(1999);
    expect(reads.length).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(reads.length).toBe(2);
  });

  it('keeps the view on notModified or an equal etag, and still updates the clock offset', async () => {
    client.start();
    const first = structured();
    reads[0].answer.resolve(first);
    await flush();
    await vi.advanceTimersByTimeAsync(5000);
    // Server 3 s ahead of the device at the midpoint.
    reads[1].answer.resolve({
      notModified: true,
      serverNow: new Date(Date.now() + 3000).toISOString(),
    });
    await flush();
    expect(client.view()).toBe(first);
    expect(client.offsetMs()).toBe(3000);
    await vi.advanceTimersByTimeAsync(5000);
    reads[2].answer.resolve({ ...structured(), etag: first.etag });
    await flush();
    expect(client.view()).toBe(first);
  });

  it('reads the offset from the round trip’s midpoint (minor 6)', async () => {
    client.start();
    await vi.advanceTimersByTimeAsync(4000);
    // Sent at 19:01:40, received at 19:01:44: the server's 19:01:42 is "now" at the midpoint.
    reads[0].answer.resolve(structured(1, 102));
    await flush();
    expect(client.offsetMs()).toBe(0);
  });

  it('adopts any newer etag, also with a lower timelineVersion, but never an older answer', async () => {
    client.start();
    reads[0].answer.resolve(structured(5));
    await flush();
    await vi.advanceTimersByTimeAsync(5000);
    reads[1].answer.resolve(structured(4));
    await flush();
    expect(client.timeline()?.timelineVersion).toBe(4);
    // An adjustment sent after a read answers first: the read's late answer is dropped.
    await vi.advanceTimersByTimeAsync(5000);
    expect(reads.length).toBe(3);
    const done = client.adjust({ kind: 'pause' });
    adjusts[0].answer.resolve({ outcome: 'applied', view: structured(9) });
    expect(await done).toBe('applied');
    reads[2].answer.resolve(structured(6));
    await flush();
    expect(client.timeline()?.timelineVersion).toBe(9);
  });

  it('backs off after failures and honours a 429’s Retry-After', async () => {
    client.start();
    reads[0].answer.reject({ status: 503 });
    await flush();
    expect(client.error()).toEqual({
      reason: 'service_unavailable',
      status: 503,
    });
    // No view: the idle cadence (15 s) doubled.
    await vi.advanceTimersByTimeAsync(29999);
    expect(reads.length).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(reads.length).toBe(2);
    reads[1].answer.reject({ status: 429, retryAfter: 90 });
    await flush();
    expect(client.error()?.reason).toBe('rate_limited');
    await vi.advanceTimersByTimeAsync(89999);
    expect(reads.length).toBe(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(reads.length).toBe(3);
    reads[2].answer.resolve(structured());
    await flush();
    expect(client.error()).toBeUndefined();
  });

  it('clears the view on a reason and says why', async () => {
    client.start();
    reads[0].answer.resolve(structured());
    await flush();
    await vi.advanceTimersByTimeAsync(5000);
    reads[1].answer.resolve({ reason: 'not_found', class: 'policy' });
    await flush();
    expect(client.view()).toBeUndefined();
    expect(client.error()).toEqual({ reason: 'not_found', class: 'policy' });
    expect(client.allowed().skip).toBe(false);
    expect(client.unavailable()).toBe(false);
  });

  describe('plan_unavailable (decision 16)', () => {
    it('a plan_unavailable body: no view, unavailable, until a view returns', async () => {
      client.start();
      reads[0].answer.resolve({ reason: 'plan_unavailable', class: 'service' });
      await flush();
      expect(client.view()).toBeUndefined();
      expect(client.unavailable()).toBe(true);
      expect(client.error()).toEqual({
        reason: 'plan_unavailable',
        class: 'service',
      });
      await vi.advanceTimersByTimeAsync(15000);
      reads[1].answer.resolve(structured());
      await flush();
      expect(client.unavailable()).toBe(false);
      expect(client.allowed().skip).toBe(true);
    });

    it('a planUnavailable view: kept as the view, nothing allowed, unavailable', async () => {
      client.start();
      const pinned = agendaPlanUnavailableView(running(100));
      reads[0].answer.resolve(pinned);
      await flush();
      expect(client.view()).toBe(pinned);
      expect(client.unavailable()).toBe(true);
      expect(Object.values(client.allowed()).some(Boolean)).toBe(false);
      // A transport failure later does not hide that the plan is down.
      await vi.advanceTimersByTimeAsync(5000);
      reads[1].answer.reject({ status: 503 });
      await flush();
      expect(client.unavailable()).toBe(true);
    });

    it('an adjustment refused plan_unavailable with a reason body: unavailable, not retried', async () => {
      client.start();
      reads[0].answer.resolve(structured());
      await flush();
      const out = client.adjust({ kind: 'pause' });
      adjusts[0].answer.resolve({
        outcome: 'refused',
        reason: 'plan_unavailable',
        view: { reason: 'plan_unavailable', class: 'service' },
      });
      expect(await out).toBe('refused');
      expect(client.view()).toBeUndefined();
      expect(client.unavailable()).toBe(true);
      expect(client.result()).toEqual({
        kind: 'pause',
        outcome: 'refused',
        reason: 'plan_unavailable',
      });
      await vi.advanceTimersByTimeAsync(60000);
      expect(adjusts.length).toBe(1);
    });
  });

  it('stops while hidden and reads at once on return', async () => {
    client.start();
    reads[0].answer.resolve(structured());
    await flush();
    vis.set(true);
    await vi.advanceTimersByTimeAsync(60000);
    expect(reads.length).toBe(1);
    vis.set(false);
    expect(reads.length).toBe(2);
  });

  it('does not read while started hidden', async () => {
    vis.isHidden = true;
    client.start();
    expect(reads.length).toBe(0);
    vis.set(false);
    expect(reads.length).toBe(1);
  });

  describe('adjustments', () => {
    beforeEach(async () => {
      client.start();
      reads[0].answer.resolve(structured());
      await flush();
    });

    it('sends the intent with a request id, is pending until its own answer, and adopts the view', async () => {
      const out = client.adjust({
        kind: 'skip',
        basedOnSlot: { id: 'tA', attempt: 1 },
      });
      expect(adjusts[0].req).toEqual({
        kind: 'skip',
        basedOnSlot: { id: 'tA', attempt: 1 },
        requestID: 'request-id-000001',
      });
      expect(client.pending()).toEqual({
        kind: 'skip',
        requestID: 'request-id-000001',
      });
      adjusts[0].answer.resolve({ outcome: 'applied', view: structured(2) });
      expect(await out).toBe('applied');
      expect(client.pending()).toBeUndefined();
      expect(client.timeline()?.timelineVersion).toBe(2);
      expect(client.result()).toEqual({ kind: 'skip', outcome: 'applied' });
    });

    it('serialises: a second one while one is in flight is refused as busy, and reads wait', async () => {
      const first = client.adjust({ kind: 'pause' });
      expect(await client.adjust({ kind: 'resume' })).toBe('busy');
      expect(adjusts.length).toBe(1);
      await vi.advanceTimersByTimeAsync(20000);
      expect(reads.length).toBe(1);
      adjusts[0].answer.resolve({ outcome: 'applied', view: structured(2) });
      await first;
      await vi.advanceTimersByTimeAsync(5000);
      expect(reads.length).toBe(2);
    });

    it('adopts a stale answer’s view and does not resubmit', async () => {
      const out = client.adjust({
        kind: 'early_end_vote',
        vote: 'decline',
        requestedAt: '2026-11-12T19:03:50.000Z',
      });
      expect(client.pending()?.vote).toBe('decline');
      const fresh = agendaView(
        running(240, { timelineVersion: 3, earlyEnds: [earlyEnd(230)] }),
      );
      adjusts[0].answer.resolve({
        outcome: 'stale',
        staleBecause: 'proposal_changed',
        view: fresh,
      });
      expect(await out).toBe('stale');
      await vi.advanceTimersByTimeAsync(10000);
      expect(adjusts.length).toBe(1);
      expect(client.view()).toBe(fresh);
      expect(client.result()).toEqual({
        kind: 'early_end_vote',
        vote: 'decline',
        outcome: 'stale',
        staleBecause: 'proposal_changed',
      });
    });

    it('keeps adopting stale answers, each with its own staleBecause', async () => {
      const a = client.adjust({
        kind: 'skip',
        basedOnSlot: { id: 'tA', attempt: 1 },
      });
      adjusts[0].answer.resolve({
        outcome: 'stale',
        staleBecause: 'speaker_changed',
        view: structured(2),
      });
      expect(await a).toBe('stale');
      expect(client.timeline()?.timelineVersion).toBe(2);
      const b = client.adjust({ kind: 'reorder', basedOnVersion: 1 });
      adjusts[1].answer.resolve({
        outcome: 'stale',
        staleBecause: 'timeline_changed',
        view: structured(3),
      });
      expect(await b).toBe('stale');
      expect(client.timeline()?.timelineVersion).toBe(3);
      expect(client.result()?.staleBecause).toBe('timeline_changed');
      expect(adjusts.length).toBe(2);
    });

    it('never retries adjustment_limit, and reports its retryAfter', async () => {
      const out = client.adjust({ kind: 'master_set' });
      adjusts[0].answer.resolve({
        outcome: 'refused',
        reason: 'adjustment_limit',
        retryAfter: 30,
        view: structured(2),
      });
      expect(await out).toBe('refused');
      expect(client.pending()).toBeUndefined();
      await vi.advanceTimersByTimeAsync(60000);
      expect(adjusts.length).toBe(1);
      expect(client.timeline()?.timelineVersion).toBe(2);
      expect(client.result()).toEqual({
        kind: 'master_set',
        outcome: 'refused',
        reason: 'adjustment_limit',
        retryAfter: 30,
      });
    });

    it('retries a retry refusal once after retryAfter, with the same request id', async () => {
      const out = client.adjust({ kind: 'pause' });
      adjusts[0].answer.resolve({
        outcome: 'refused',
        reason: 'retry',
        retryAfter: 2,
        view: structured(1),
      });
      await vi.advanceTimersByTimeAsync(1999);
      expect(adjusts.length).toBe(1);
      expect(client.pending()?.kind).toBe('pause');
      await vi.advanceTimersByTimeAsync(1);
      expect(adjusts.length).toBe(2);
      expect(adjusts[1].req.requestID).toBe(adjusts[0].req.requestID);
      adjusts[1].answer.resolve({
        outcome: 'refused',
        reason: 'retry',
        retryAfter: 1,
        view: structured(1),
      });
      expect(await out).toBe('refused');
      await vi.advanceTimersByTimeAsync(5000);
      expect(adjusts.length).toBe(2);
      expect(client.result()).toEqual({
        kind: 'pause',
        outcome: 'refused',
        reason: 'retry',
        retryAfter: 1,
      });
    });

    it('reports a refusal and a transport failure without retrying', async () => {
      const a = client.adjust({ kind: 'master_set' });
      adjusts[0].answer.resolve({
        outcome: 'refused',
        reason: 'master_already_set',
        view: structured(1),
      });
      expect(await a).toBe('refused');
      const b = client.adjust({ kind: 'master_set' });
      adjusts[1].answer.reject(new TypeError('offline'));
      expect(await b).toBe('failed');
      expect(client.error()).toEqual({ reason: 'network' });
      expect(client.pending()).toBeUndefined();
      expect(adjusts.length).toBe(2);
    });

    it('refuses a request id the server would reject', async () => {
      const bad = make({ id: () => 'short' });
      await expect(bad.adjust({ kind: 'pause' })).rejects.toThrow(/16,64/);
      bad.destroy();
    });
  });

  it('destroy() aborts every request and clears every timer', async () => {
    client.start();
    reads[0].answer.resolve(structured());
    await flush();
    await vi.advanceTimersByTimeAsync(5000);
    const read = reads[1];
    const out = client.adjust({ kind: 'pause' });
    client.destroy();
    expect(read.signal?.aborted).toBe(true);
    expect(adjusts[0].signal?.aborted).toBe(true);
    expect(vis.unsubscribed).toBe(true);
    adjusts[0].answer.resolve({ outcome: 'applied', view: structured(7) });
    expect(await out).toBe('aborted');
    expect(client.timeline()?.timelineVersion).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
    expect(await client.adjust({ kind: 'pause' })).toBe('aborted');
  });

  it('never touches TimerService', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    expect(
      readFileSync(join(__dirname, 'meeting-agenda-client.ts'), 'utf8'),
    ).not.toMatch(/import[^;]*\bTimerService\b|inject\(\s*TimerService/);
  });
});
