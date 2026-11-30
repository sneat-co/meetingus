import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FakeMeetingMediaAdapter } from '@sneat/extension-meetingus-ui/testing';
import { MEETING_MEDIA_ADAPTER_FACTORY } from './meeting-media-adapter';
import {
  IMeetingRoomLabels,
  MEETING_ROOM_LABELS_EN,
  MEETING_ROOM_RECONNECT_LABELS_DE,
  MEETING_ROOM_RECONNECT_LABELS_RU,
} from './meeting-room-view';
import {
  IMeetingRoomEntry,
  MEETING_JOIN_SLOW_MS,
  MEETING_JOIN_TIMEOUT_MS,
  MeetingRoomComponent,
} from './meeting-room.component';

// The first join is bounded (Safari check 2026-11-14, defect 2): a media
// layer whose `join()` never settles showed "Joining…" for over 5 min with
// no hint, retry or error.

const SLOW = 'Still connecting… This is taking longer than usual.';
const TOO_LONG = 'This is taking too long.';

@Component({
  imports: [MeetingRoomComponent],
  template: `
    <sneat-meeting-room
      [requestEntry]="requestEntry"
      [labels]="labels()"
      [presentCount]="0"
      [joinTimeoutMs]="joinTimeoutMs()"
      [entryTimeoutMs]="20000"
      (entered)="events.push('entered')"
      (cancelled)="events.push('cancelled:' + $event.stage)"
      (exited)="events.push('exited:' + $event.cause)"
      (failed)="events.push('failed:' + $event.reason)"
      (back)="events.push('back')"
    />
  `,
})
class HostComponent {
  readonly labels = signal<IMeetingRoomLabels>(MEETING_ROOM_LABELS_EN);
  readonly joinTimeoutMs = signal(MEETING_JOIN_TIMEOUT_MS);
  readonly events: string[] = [];
  entryCalls = 0;
  readonly requestEntry = async (): Promise<IMeetingRoomEntry> => {
    this.entryCalls++;
    return { credential: 'SECRET', roomRef: 'room-1' };
  };
}

describe('MeetingRoomComponent: first-join time limit', () => {
  let adapters: FakeMeetingMediaAdapter[];
  let fixture: ComponentFixture<HostComponent>;
  let host: HostComponent;
  let el: HTMLElement;
  /** Every new fake's `join()` never settles while this is true. */
  let hang = true;

  const latest = () => adapters[adapters.length - 1];
  const q = (sel: string) => el.querySelector<HTMLElement>(sel);
  const tick = async (ms = 0) => {
    for (let i = 0; i < 4; i++) {
      await vi.advanceTimersByTimeAsync(i === 0 ? ms : 0);
      fixture.detectChanges();
    }
  };
  const press = async (testId: string) => {
    q(`[data-testid="${testId}"]`)?.click();
    await tick();
  };
  const state = () => q('sneat-meeting-room')?.getAttribute('data-state');
  const view = () => q('sneat-meeting-room')?.getAttribute('data-view');
  const slowOn = () =>
    q('[data-testid="joining-slow"]')?.classList.contains('on') ?? false;
  const live = () =>
    Array.from(q('[data-testid="live"]')?.children ?? [])
      .map((c) => c.textContent?.trim())
      .filter(Boolean);
  const buttons = () =>
    Array.from(el.querySelectorAll('sneat-meeting-room-actions button')).map(
      (b) => b.textContent?.trim(),
    );
  const status = () => q('.notice')?.textContent?.replace(/\s+/g, ' ').trim();

  beforeEach(() => {
    vi.useFakeTimers();
    hang = true;
    adapters = [];
    TestBed.configureTestingModule({
      providers: [
        {
          provide: MEETING_MEDIA_ADAPTER_FACTORY,
          useValue: () => {
            const a = new FakeMeetingMediaAdapter();
            if (hang) a.joinGate = new Promise<void>(() => undefined);
            adapters.push(a);
            return a;
          },
        },
      ],
    });
    fixture = TestBed.createComponent(HostComponent);
    host = fixture.componentInstance;
    el = fixture.nativeElement as HTMLElement;
    fixture.detectChanges();
  });
  afterEach(() => {
    vi.useRealTimers();
    TestBed.resetTestingModule();
  });

  const joinThatHangs = async () => {
    await tick();
    await press('entry');
    expect(state()).toBe('joining');
    expect(latest().joinRequests.length).toBe(1);
  };

  it(`says it is taking longer than usual after ${MEETING_JOIN_SLOW_MS / 1000} s, in a line that was there all along`, async () => {
    await joinThatHangs();
    const line = q('[data-testid="joining-slow"]');
    // Reserved from the first frame (no layout shift), unseen and unsaid.
    expect(line?.textContent?.trim()).toBe(SLOW);
    expect(line?.getAttribute('aria-hidden')).toBe('true');
    expect(slowOn()).toBe(false);
    expect(live()).not.toContain(SLOW);
    await tick(MEETING_JOIN_SLOW_MS - 1);
    expect(slowOn()).toBe(false);
    await tick(1);
    expect(q('[data-testid="joining-slow"]')).toBe(line);
    expect(slowOn()).toBe(true);
    expect(live()).toContain(SLOW);
    expect(state()).toBe('joining');
    expect(host.events).toEqual([]);
  });

  it(`at ${MEETING_JOIN_TIMEOUT_MS / 1000} s leaves the half-open join and shows the timeout ending with Try again and Back to session`, async () => {
    await joinThatHangs();
    await tick(MEETING_JOIN_TIMEOUT_MS - 1);
    expect(state()).toBe('joining');
    expect(latest().leaveCount).toBe(0);
    await tick(1);
    expect(latest().leaveCount).toBe(1);
    expect(latest().destroyCount).toBe(0);
    expect(view()).toBe('ended');
    expect(state()).toBe('failed');
    expect(status()).toBe(TOO_LONG);
    expect(buttons()).toEqual(['Try again', 'Back to session']);
    expect(slowOn()).toBe(false);
    // Told once as a failure; never as an exit (the person never got in).
    expect(host.events).toEqual(['failed:timeout']);
    await tick(MEETING_JOIN_TIMEOUT_MS);
    expect(host.events).toEqual(['failed:timeout']);
    expect(latest().leaveCount).toBe(1);
  });

  it('Try again enters afresh and gets in', async () => {
    await joinThatHangs();
    await tick(MEETING_JOIN_TIMEOUT_MS);
    latest().joinGate = undefined;
    await press('entry');
    expect(host.entryCalls).toBe(2);
    expect(latest().joinRequests.length).toBe(2);
    expect(state()).toBe('joined');
    expect(view()).toBe('call');
    expect(host.events).toEqual(['failed:timeout', 'entered']);
    // The new join is not cut off by the old limit.
    await tick(MEETING_JOIN_TIMEOUT_MS);
    expect(state()).toBe('joined');
    expect(latest().leaveCount).toBe(1);
  });

  it('Try again that hangs too is bounded again, with the hint again', async () => {
    await joinThatHangs();
    await tick(MEETING_JOIN_TIMEOUT_MS);
    await press('entry');
    expect(state()).toBe('joining');
    expect(slowOn()).toBe(false);
    await tick(MEETING_JOIN_SLOW_MS);
    expect(slowOn()).toBe(true);
    await tick(MEETING_JOIN_TIMEOUT_MS - MEETING_JOIN_SLOW_MS);
    expect(status()).toBe(TOO_LONG);
    expect(latest().leaveCount).toBe(2);
    expect(host.events).toEqual(['failed:timeout', 'failed:timeout']);
  });

  it('Back to session is the way out of the ending', async () => {
    await joinThatHangs();
    await tick(MEETING_JOIN_TIMEOUT_MS);
    await press('back');
    expect(host.events).toEqual(['failed:timeout', 'back']);
  });

  it('Exit while the join is slow cancels it, and no limit fires after', async () => {
    await joinThatHangs();
    await tick(MEETING_JOIN_SLOW_MS);
    expect(slowOn()).toBe(true);
    await press('exit');
    expect(host.events).toEqual(['cancelled:joining']);
    expect(view()).toBe('invite');
    expect(latest().leaveCount).toBe(1);
    await tick(MEETING_JOIN_TIMEOUT_MS);
    expect(host.events).toEqual(['cancelled:joining']);
    expect(view()).toBe('invite');
    expect(latest().leaveCount).toBe(1);
  });

  it('a room-made adapter that will not leave is destroyed and made again', async () => {
    await joinThatHangs();
    const first = latest();
    first.failNextLeave = true;
    await tick(MEETING_JOIN_TIMEOUT_MS);
    expect(first.leaveCount).toBe(1);
    expect(first.destroyCount).toBe(1);
    expect(adapters.length).toBe(2);
    expect(status()).toBe(TOO_LONG);
    hang = false;
    latest().joinGate = undefined;
    await press('entry');
    expect(latest().joinRequests.length).toBe(1);
    expect(state()).toBe('joined');
  });

  it('a join() that resolved but stays joining is bounded too', async () => {
    hang = false;
    await tick();
    latest().joinGate = undefined;
    latest().holdJoin();
    await press('entry');
    expect(state()).toBe('joining');
    await tick(MEETING_JOIN_TIMEOUT_MS);
    expect(latest().leaveCount).toBe(1);
    expect(status()).toBe(TOO_LONG);
  });

  it('a quick join shows no hint and is never cut off', async () => {
    hang = false;
    await tick();
    latest().joinGate = undefined;
    await press('entry');
    expect(state()).toBe('joined');
    await tick(MEETING_JOIN_TIMEOUT_MS * 2);
    expect(state()).toBe('joined');
    expect(slowOn()).toBe(false);
    expect(latest().leaveCount).toBe(0);
    expect(host.events).toEqual(['entered']);
  });

  it('joinTimeoutMs sets the limit; 0 means none', async () => {
    host.joinTimeoutMs.set(20000);
    await joinThatHangs();
    await tick(20000);
    expect(status()).toBe(TOO_LONG);

    host.joinTimeoutMs.set(0);
    await tick();
    await press('entry');
    expect(state()).toBe('joining');
    await tick(MEETING_JOIN_TIMEOUT_MS * 4);
    expect(state()).toBe('joining');
    // The hint still says it is slow.
    expect(slowOn()).toBe(true);
  });

  it('ships German and Russian words for the hint; a set in another language without them says nothing more', async () => {
    expect(MEETING_ROOM_RECONNECT_LABELS_DE.joiningSlow).toBe(
      'Verbindung wird noch aufgebaut… Das dauert länger als sonst.',
    );
    expect(MEETING_ROOM_RECONNECT_LABELS_RU.joiningSlow).toBe(
      'Всё ещё подключаемся… Это занимает больше времени, чем обычно.',
    );
    const de: IMeetingRoomLabels = {
      ...MEETING_ROOM_LABELS_EN,
      lang: 'de',
      joiningSlow: undefined,
    };
    host.labels.set(de);
    await joinThatHangs();
    await tick(MEETING_JOIN_SLOW_MS);
    expect(q('[data-testid="joining-slow"]')?.textContent?.trim()).toBe('');
    expect(slowOn()).toBe(false);
    host.labels.set({ ...de, ...MEETING_ROOM_RECONNECT_LABELS_DE });
    await tick();
    expect(q('[data-testid="joining-slow"]')?.textContent?.trim()).toBe(
      MEETING_ROOM_RECONNECT_LABELS_DE.joiningSlow,
    );
    expect(slowOn()).toBe(true);
  });
});
