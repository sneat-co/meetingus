import { HttpErrorResponse } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { SneatApiService } from '@sneat/api';
import { Observable, Subscriber } from 'rxjs';
import { MEETINGUS_ROOM_FRAME_FACTORY, MeetingusRoomFrame } from './room-frame';
import {
  IRoomEnterRequest,
  IRoomEnterResponse,
  IRoomEnterStatusRequest,
  IRoomEnterStatusResponse,
  MeetingusRoomRef,
  MeetingusRoomState,
} from './room-models';

const ENTER = 'meetingus/room_enter';
const ENTER_STATUS = 'meetingus/room_enter_status';

const MAX_ENTER_ATTEMPTS = 8;
const MAX_STATUS_POLLS = 30;
const POLL_INTERVAL_MS = 1000;
const DEFAULT_RETRY_AFTER_MS = 2000;

interface Session {
  subscriber: Subscriber<MeetingusRoomState>;
  cancelled: boolean;
  finished: boolean;
  frame?: MeetingusRoomFrame;
  wake?: () => void;
}

type Step = { next: 'retry' } | { next: 'stop' };

/**
 * The shared meetingus room client: asks the server to admit this person to a
 * meeting room and joins the Daily frame with the credential it returns.
 *
 * The token lives only in a local variable between room_enter and
 * frame.join(); it is never logged, emitted, or stored.
 */
@Injectable({ providedIn: 'root' })
export class MeetingusRoomClient {
  private readonly api = inject(SneatApiService);
  private readonly createFrame = inject(MEETINGUS_ROOM_FRAME_FACTORY);
  private session: Session | null = null;

  enter(
    ref: MeetingusRoomRef,
    parent: HTMLElement,
  ): Observable<MeetingusRoomState> {
    return new Observable<MeetingusRoomState>((subscriber) => {
      void this.leave(); // one room at a time
      const s: Session = { subscriber, cancelled: false, finished: false };
      this.session = s;
      void this.run(s, ref, parent);
      return () => {
        s.cancelled = true;
        s.wake?.();
        void this.destroyFrame(s);
        if (this.session === s) {
          this.session = null;
        }
      };
    });
  }

  async leave(): Promise<void> {
    const s = this.session;
    if (!s) {
      return;
    }
    this.session = null;
    s.cancelled = true;
    s.wake?.();
    const frame = s.frame;
    if (frame) {
      try {
        await frame.leave();
      } catch {
        // leaving a frame that is already gone is fine
      }
    }
    await this.destroyFrame(s);
    this.finish(s, { kind: 'left' });
  }

  private async run(
    s: Session,
    ref: MeetingusRoomRef,
    parent: HTMLElement,
  ): Promise<void> {
    for (let i = 0; i < MAX_ENTER_ATTEMPTS; i++) {
      if (s.cancelled) {
        return;
      }
      s.subscriber.next({ kind: 'entering' });
      const requestID = newRequestID();
      const step = await this.attempt(s, ref, requestID, parent);
      if (step.next === 'stop') {
        return;
      }
    }
    this.refuse(s, 'too_many_attempts', 'service');
  }

  /** One room_enter round; 'retry' means enter again with a new requestID. */
  private async attempt(
    s: Session,
    ref: MeetingusRoomRef,
    requestID: string,
    parent: HTMLElement,
  ): Promise<Step> {
    const body: IRoomEnterRequest = { ...ref, requestID, role: 'participant' };
    let res: IRoomEnterResponse;
    try {
      res = await this.post<IRoomEnterResponse>(ENTER, body);
    } catch (e) {
      return this.onHttpError(s, e);
    }
    if (s.cancelled) {
      return { next: 'stop' };
    }
    switch (res.outcome) {
      case 'admitted':
        await this.join(s, res, parent);
        return { next: 'stop' };
      case 'in_progress':
        return this.pollStatus(s, ref, requestID);
      case 'already_issued':
        // this request was admitted before; its token is not repeated
        return { next: 'retry' };
      default: // refused
        if (res.class === 'retry') {
          return this.waitThenRetry(
            s,
            (res.retryAfter ?? 0) * 1000 || DEFAULT_RETRY_AFTER_MS,
            res.reason ?? 'retry',
          );
        }
        this.refuse(s, res.reason ?? 'refused', classOf(res.class));
        return { next: 'stop' };
    }
  }

  private async pollStatus(
    s: Session,
    ref: MeetingusRoomRef,
    requestID: string,
  ): Promise<Step> {
    s.subscriber.next({
      kind: 'waiting',
      retryAfterMs: POLL_INTERVAL_MS,
      reason: 'pending',
    });
    const body: IRoomEnterStatusRequest = { ...ref, requestID };
    for (let i = 0; i < MAX_STATUS_POLLS; i++) {
      await this.sleep(s, POLL_INTERVAL_MS);
      if (s.cancelled) {
        return { next: 'stop' };
      }
      let st: IRoomEnterStatusResponse;
      try {
        st = await this.post<IRoomEnterStatusResponse>(ENTER_STATUS, body);
      } catch (e) {
        return this.onHttpError(s, e);
      }
      switch (st.attempt) {
        case 'admitted':
          // the token went to the request that was in flight; ask afresh
          return { next: 'retry' };
        case 'refused_policy':
          this.refuse(s, st.reason ?? 'refused', 'policy');
          return { next: 'stop' };
        case 'refused_service':
          this.refuse(s, st.reason ?? 'refused', 'service');
          return { next: 'stop' };
        case 'refused_retry':
          return this.waitThenRetry(
            s,
            DEFAULT_RETRY_AFTER_MS,
            st.reason ?? 'retry',
          );
      }
    }
    this.refuse(s, 'pending_timeout', 'service');
    return { next: 'stop' };
  }

  private async waitThenRetry(
    s: Session,
    ms: number,
    reason: string,
  ): Promise<Step> {
    s.subscriber.next({ kind: 'waiting', retryAfterMs: ms, reason });
    await this.sleep(s, ms);
    return s.cancelled ? { next: 'stop' } : { next: 'retry' };
  }

  private onHttpError(s: Session, e: unknown): Promise<Step> | Step {
    if (s.cancelled) {
      return { next: 'stop' };
    }
    const status = e instanceof HttpErrorResponse ? e.status : 0;
    if (status === 429) {
      const header = Number(
        (e as HttpErrorResponse).headers?.get('Retry-After'),
      );
      return this.waitThenRetry(
        s,
        header > 0 ? header * 1000 : DEFAULT_RETRY_AFTER_MS,
        'rate_limited',
      );
    }
    this.refuse(
      s,
      status === 400 ? 'invalid_request' : 'service_unavailable',
      'service',
    );
    return { next: 'stop' };
  }

  private async join(
    s: Session,
    res: IRoomEnterResponse,
    parent: HTMLElement,
  ): Promise<void> {
    if (!res.token || !res.roomURL) {
      this.refuse(s, 'no_credential', 'service');
      return;
    }
    try {
      const frame = await this.createFrame(parent);
      s.frame = frame;
      if (s.cancelled) {
        await this.destroyFrame(s);
        return;
      }
      frame.on('left-meeting', () => {
        void this.destroyFrame(s);
        if (this.session === s) {
          this.session = null;
        }
        this.finish(s, { kind: 'left' });
      });
      await frame.join({ url: res.roomURL, token: res.token });
    } catch {
      // the error is dropped on purpose: it could echo the join arguments
      await this.destroyFrame(s);
      this.refuse(s, 'join_failed', 'service');
      return;
    }
    if (!s.cancelled && !s.finished) {
      s.subscriber.next({ kind: 'joined' });
    }
  }

  private post<T>(endpoint: string, body: unknown): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.api.post<T>(endpoint, body).subscribe({
        next: resolve,
        error: reject,
      });
    });
  }

  private sleep(s: Session, ms: number): Promise<void> {
    return new Promise<void>((resolve) => {
      const t = setTimeout(done, ms);
      function done() {
        clearTimeout(t);
        s.wake = undefined;
        resolve();
      }
      s.wake = done;
    });
  }

  private refuse(s: Session, reason: string, cls: 'policy' | 'service'): void {
    this.finish(s, { kind: 'refused', reason, class: cls });
  }

  private finish(s: Session, last: MeetingusRoomState): void {
    if (s.finished) {
      return;
    }
    s.finished = true;
    s.subscriber.next(last);
    s.subscriber.complete();
  }

  private async destroyFrame(s: Session): Promise<void> {
    const frame = s.frame;
    s.frame = undefined;
    if (!frame) {
      return;
    }
    try {
      await frame.destroy();
    } catch {
      // already destroyed
    }
  }
}

function classOf(c: string | undefined): 'policy' | 'service' {
  return c === 'policy' ? 'policy' : 'service';
}

function newRequestID(): string {
  return crypto.randomUUID().replaceAll('-', '');
}
