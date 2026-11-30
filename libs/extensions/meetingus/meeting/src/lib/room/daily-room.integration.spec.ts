import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ErrorLogger } from '@sneat/core';
import {
  DailyRoomAdapter,
  provideDailyRoomAdapter,
} from '@sneat/extension-meetingus-ui/daily';
import { FakeDaily } from './fake-daily.test';
import { MeetingEndingExplanation } from './meeting-media-adapter';
import { MEETING_ROOM_LABELS_EN } from './meeting-room-view';
import {
  IMeetingRoomEntry,
  MEETING_EXPLAIN_ENDING_TIMEOUT_MS,
  MeetingRoomComponent,
} from './meeting-room.component';

const TOKEN = 'eyJhbGciOiJIUzI1NiJ9.eyJleHAiOjE4MDAwMDAwMDB9.aW50ZWdyYXRpb24';
const ROOM =
  'https://example.daily.co/grpt-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789';

@Component({
  imports: [MeetingRoomComponent],
  template: `
    <sneat-meeting-room
      [requestEntry]="requestEntry"
      [presentCount]="1"
      [labels]="labels"
      [startCameraOn]="startCameraOn()"
      [explainEnding]="explainEnding()"
      (entered)="events.push('entered')"
      (exited)="events.push('exited:' + $event.cause)"
      (failed)="events.push('failed:' + $event.reason)"
      (cancelled)="events.push('cancelled:' + $event.stage)"
    />
  `,
})
class HostComponent {
  readonly labels = MEETING_ROOM_LABELS_EN;
  readonly startCameraOn = signal(true);
  readonly explainEnding = signal<
    ((signal: AbortSignal) => Promise<MeetingEndingExplanation>) | undefined
  >(undefined);
  readonly events: string[] = [];
  entries = 0;
  /** When the server minted the entry, when the host knows it. */
  issuedAt: number | undefined;
  /** A fresh credential per entry, as the server mints them. */
  readonly requestEntry = async (): Promise<IMeetingRoomEntry> => {
    this.entries++;
    return {
      credential: this.entries === 1 ? TOKEN : `${TOKEN}${this.entries}`,
      roomUrl: ROOM,
      ...(this.issuedAt ? { issuedAt: this.issuedAt } : {}),
    };
  };
}

describe('MeetingRoomComponent with DailyRoomAdapter', () => {
  let daily: FakeDaily;
  let fixture: ComponentFixture<HostComponent>;
  let host: HostComponent;
  let el: HTMLElement;
  let logged: string[];

  const settle = async () => {
    for (let i = 0; i < 8; i++) {
      await new Promise((r) => setTimeout(r));
      fixture.detectChanges();
    }
    await fixture.whenStable();
    fixture.detectChanges();
  };
  const q = (testId: string) =>
    el.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
  const click = async (testId: string) => {
    q(testId)?.click();
    await settle();
  };
  const state = () =>
    el.querySelector('sneat-meeting-room')?.getAttribute('data-state');
  const notice = () =>
    q('status')?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
  const buttons = () =>
    [...el.querySelectorAll('sneat-meeting-room-actions button')].map(
      (b) => `${b.getAttribute('data-kind')}:${b.textContent?.trim()}`,
    );

  beforeEach(async () => {
    daily = new FakeDaily();
    logged = [];
    TestBed.configureTestingModule({
      providers: [
        provideDailyRoomAdapter({ load: async () => daily }),
        {
          provide: ErrorLogger,
          useValue: {
            logError: (e: unknown, m?: string) =>
              logged.push(`${m} ${String(e)}`),
            logErrorHandler: () => () => undefined,
          },
        },
      ],
    });
    fixture = TestBed.createComponent(HostComponent);
    host = fixture.componentInstance;
    el = fixture.nativeElement as HTMLElement;
    fixture.detectChanges();
    await settle();
  });
  afterEach(async () => {
    fixture.destroy();
    await new Promise((r) => setTimeout(r, 10));
    TestBed.resetTestingModule();
  });

  it('creates no call object until Join, then joins, draws our tiles in the stage and leaves on Exit', async () => {
    expect(daily.created).toBe(0);
    daily.waiting = [
      { session_id: 'r1', user_id: 'r1', user_name: 'Remote one' },
    ];
    await click('entry');
    expect(state()).toBe('joined');
    expect(host.events).toEqual(['entered']);
    expect(daily.call.joinOptions).toMatchObject({
      url: ROOM,
      token: TOKEN,
      startVideoOff: false,
    });
    const media = q('room-media');
    expect(media?.firstElementChild?.className).toBe(
      'sneat-meeting-media-root',
    );
    expect(media?.querySelectorAll('.sneat-daily-tile').length).toBe(2);
    expect(el.querySelectorAll('sneat-meeting-room-people li').length).toBe(2);
    expect(el.textContent).toContain('Remote one');
    await click('mic-toggle');
    expect(daily.call.local.audioOn).toBe(false);
    await click('camera-toggle');
    expect(daily.call.local.videoOn).toBe(false);
    await click('exit');
    expect(state()).toBe('left');
    expect(host.events).toEqual(['entered', 'exited:user']);
    expect(daily.liveCalls()).toBe(0);
    expect(daily.capturing()).toBe(false);
    expect(el.innerHTML).not.toContain(TOKEN);
    expect(logged.join('\n')).not.toContain(TOKEN);
  });

  it('asks the entry again, silently, when Daily refuses an expired token, never rejoining with it', async () => {
    daily.nextJoin = { fatal: 'exp-token' };
    await click('entry');
    expect(host.entries).toBe(2);
    expect(state()).toBe('joined');
    expect(daily.calls.length).toBe(2);
    expect(host.events).toEqual(['entered']);
  });

  it('enters with the microphone and the camera on by default', async () => {
    await click('entry');
    expect(state()).toBe('joined');
    expect(daily.call.joinOptions).toMatchObject({
      startVideoOff: false,
      startAudioOff: false,
    });
    expect(daily.call.local.videoOn).toBe(true);
    expect(daily.call.local.audioOn).toBe(true);
  });

  it('displaced (the same entry opened in another window or device): says so, and "Rejoin here" enters again with a fresh entry', async () => {
    await click('entry');
    daily.call.dailyError('displaced');
    await settle();
    expect(state()).toBe('left');
    expect(notice()).toBe('This call was opened in another window or device.');
    expect(buttons()).toEqual([
      'rejoin-here:Rejoin here',
      'back:Back to session',
    ]);
    // What the button does is said under it, and is its description.
    const note = q('button-note');
    expect(note?.textContent?.trim()).toBe(
      'Your other connection stays connected.',
    );
    expect(
      el
        .querySelector('[data-kind="rejoin-here"]')
        ?.getAttribute('aria-describedby'),
    ).toBe(note?.id);
    expect(host.events).toEqual(['entered', 'exited:displaced']);
    expect(daily.liveCalls()).toBe(0);
    await click('entry');
    expect(state()).toBe('joined');
    expect(host.entries).toBe(2);
    expect(daily.call.joinOptions?.token).toBe(`${TOKEN}2`);
  });

  it('ejected with no host answer (moderator, ban, room or token expiry look the same): "You\'re no longer in the call.", Back first, Try again through the entry', async () => {
    await click('entry');
    daily.call.dailyError('ejected');
    await settle();
    expect(state()).toBe('left');
    expect(notice()).toBe("You're no longer in the call.");
    expect(buttons()).toEqual(['back:Back to session', 'retry:Try again']);
    expect(host.events).toEqual(['entered', 'exited:ended-for-you']);
    await click('entry');
    expect(host.entries).toBe(2);
    expect(daily.calls.at(-1)?.joinOptions?.token).toBe(`${TOKEN}2`);
  });

  it('ejected, the host confirms a removal: "You were removed from this call." with no Rejoin, exited once as removed', async () => {
    let asked = 0;
    host.explainEnding.set(async () => {
      asked++;
      return 'removed';
    });
    fixture.detectChanges();
    await click('entry');
    daily.call.dailyError('ejected');
    await settle();
    expect(asked).toBe(1);
    expect(notice()).toBe('You were removed from this call.');
    expect(buttons()).toEqual(['back:Back to session']);
    expect(host.events).toEqual(['entered', 'exited:removed']);
  });

  it('ejected, the host says the room ended (its time ran out): "The call has ended." with no Rejoin', async () => {
    host.explainEnding.set(async () => 'ended');
    fixture.detectChanges();
    await click('entry');
    daily.call.dailyError('ejected');
    await settle();
    expect(notice()).toBe('The call has ended.');
    expect(buttons()).toEqual(['back:Back to session']);
    expect(host.events).toEqual(['entered', 'exited:ended']);
  });

  it('shows a spinner and only Back while the host is asked, and keeps "You\'re no longer in the call." when it cannot say in time', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      host.explainEnding.set(() => new Promise<never>(() => undefined));
      fixture.detectChanges();
      await click('entry');
      daily.call.dailyError('ejected');
      await settle();
      expect(notice()).toBe("You're no longer in the call.");
      expect(
        q('status')?.querySelector('sneat-meeting-spinner'),
      ).not.toBeNull();
      expect(buttons()).toEqual(['back:Back to session']);
      expect(host.events).toEqual(['entered']);
      vi.advanceTimersByTime(MEETING_EXPLAIN_ENDING_TIMEOUT_MS);
      await settle();
      expect(q('status')?.querySelector('sneat-meeting-spinner')).toBeNull();
      expect(buttons()).toEqual(['back:Back to session', 'retry:Try again']);
      expect(host.events).toEqual(['entered', 'exited:ended-for-you']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('never asks the host about a displaced device or a deleted room', async () => {
    let asked = 0;
    host.explainEnding.set(async () => {
      asked++;
      return 'removed';
    });
    fixture.detectChanges();
    await click('entry');
    daily.call.dailyError('displaced');
    await settle();
    await click('entry');
    daily.call.dailyError('roomDeleted');
    await settle();
    expect(asked).toBe(0);
  });

  it('the room deleted mid-call (how the server ends it) is the normal end: "The call has ended.", no Rejoin, not a failure', async () => {
    await click('entry');
    daily.call.dailyError('roomDeleted');
    await settle();
    expect(state()).toBe('left');
    expect(notice()).toBe('The call has ended.');
    expect(buttons()).toEqual(['back:Back to session']);
    expect(host.events).toEqual(['entered', 'exited:ended']);
  });

  describe('the network goes away mid-call (real device, Wi-Fi off 20 s)', () => {
    let online = true;
    beforeEach(() => {
      online = true;
      vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => online);
    });
    afterEach(() => vi.restoreAllMocks());

    it('Daily gives up ("signaling connection failed", on reconnect): not an ending; offline, it waits, then re-enters with a fresh entry by itself', async () => {
      await click('entry');
      const first = daily.call;
      online = false;
      window.dispatchEvent(new Event('offline'));
      first.network('signaling', 'interrupted');
      await settle();
      expect(state()).toBe('reconnecting');
      first.dailyError('connectionLost');
      await settle();
      expect(state()).toBe('reconnecting');
      expect(q('rejoining')?.textContent?.trim()).toBe(
        "You're offline. Reconnecting…",
      );
      expect(daily.liveCalls()).toBe(0);
      expect(daily.capturing()).toBe(false);
      expect(host.entries).toBe(1);
      expect(host.events).toEqual(['entered']);
      online = true;
      window.dispatchEvent(new Event('online'));
      await settle();
      expect(state()).toBe('joined');
      expect(host.entries).toBe(2);
      expect(daily.calls.length).toBe(2);
      // Never the old credential.
      expect(daily.call.joinOptions?.token).toBe(`${TOKEN}2`);
      expect(host.events).toEqual(['entered']);
      expect(logged.join('\n')).not.toContain(TOKEN);
    });

    it('Daily refuses its own reconnect with the expired token: a fresh entry, by itself', async () => {
      await click('entry');
      daily.call.network('signaling', 'interrupted');
      daily.call.dailyError('tokenExpired');
      await settle();
      expect(state()).toBe('joined');
      expect(host.entries).toBe(2);
      expect(daily.call.joinOptions?.token).toBe(`${TOKEN}2`);
      expect(host.events).toEqual(['entered']);
    });

    it('a removal while away is still a removal: no rejoin', async () => {
      await click('entry');
      daily.call.network('signaling', 'interrupted');
      daily.call.dailyError('ejected');
      await settle();
      expect(state()).toBe('left');
      expect(host.entries).toBe(1);
    });
  });

  it('a ghost left while the page slept goes from the people strip once signalling reconnects', async () => {
    daily.waiting = [
      { session_id: 'r1', user_id: 'r1', user_name: 'Maria' },
      { session_id: 'r2', user_id: 'r2', user_name: 'Daniel' },
    ];
    await click('entry');
    expect(el.querySelectorAll('sneat-meeting-room-people li').length).toBe(3);
    daily.call.network('signaling', 'interrupted');
    daily.call.dropRemoteSilently('r2');
    daily.call.network('signaling', 'connected');
    await settle();
    expect(el.querySelectorAll('sneat-meeting-room-people li').length).toBe(2);
    expect(el.textContent).not.toContain('Daniel');
  });

  it("logs a refused join with the entry's age and Daily's type, never the token", async () => {
    const now = Date.now();
    host.issuedAt = now - 30000;
    daily.nextJoin = { fatal: 'not-allowed', msg: 'not allowed' };
    await click('entry');
    const refused = logged.filter((l) => l.includes('join refused'));
    expect(refused.length).toBe(1);
    expect(refused[0]).toMatch(/\[not-allowed\] entry age 3\d\.\d s/);
    expect(logged.join('\n')).not.toContain(TOKEN);
  });

  it('a full room at join: "This call is full." with Try again', async () => {
    daily.nextJoin = { daily: 'full' };
    await click('entry');
    expect(state()).toBe('failed');
    expect(notice()).toBe('This call is full.');
    expect(buttons()).toEqual(['retry:Try again', 'back:Back to session']);
    expect(host.events).toEqual(['failed:room-full']);
  });

  it('an expired entry twice: one silent fresh entry, then "Your entry has expired." with Try again', async () => {
    const make = daily.createCallObject.bind(daily);
    daily.createCallObject = (o) => {
      daily.nextJoin = { daily: 'tokenExpired' };
      return make(o);
    };
    await click('entry');
    expect(host.entries).toBe(2);
    expect(daily.calls.length).toBe(2);
    expect(state()).toBe('failed');
    expect(notice()).toBe('Your entry has expired.');
    expect(buttons()).toEqual(['retry:Try again', 'back:Back to session']);
    // Never the same credential twice.
    expect(daily.calls.map((c) => c.joinOptions?.token)).toEqual([
      TOKEN,
      `${TOKEN}2`,
    ]);
    expect(daily.liveCalls()).toBe(0);
  });

  it('offers the audio-only path when the camera is blocked at join, and it works', async () => {
    daily.camera = 'denied';
    await click('entry');
    expect(state()).toBe('failed');
    expect(host.events).toEqual(['failed:permission-denied-camera']);
    expect(daily.capturing()).toBe(false);
    await click('audio-only');
    expect(state()).toBe('joined');
    expect(daily.call.joinOptions?.startVideoOff).toBe(true);
  });

  it('shows the unsupported browser as the provider being unavailable, without a call object', async () => {
    daily.supported = false;
    await click('entry');
    expect(state()).toBe('failed');
    expect(host.events).toEqual(['failed:provider-unavailable']);
    expect(daily.created).toBe(0);
  });

  it('hands the preview camera to the call (one call object) and lets it go when the room goes', async () => {
    await click('preview-toggle');
    expect(q('preview')?.querySelector('video')).not.toBeNull();
    expect(daily.created).toBe(1);
    await click('entry');
    expect(state()).toBe('joined');
    expect(daily.created).toBe(1);
    fixture.destroy();
    await new Promise((r) => setTimeout(r, 10));
    expect(daily.liveCalls()).toBe(0);
    expect(daily.capturing()).toBe(false);
  });

  it('lets the preview camera go on Hide', async () => {
    await click('preview-toggle');
    expect(daily.liveCalls()).toBe(1);
    await click('preview-toggle');
    expect(daily.liveCalls()).toBe(0);
    expect(daily.capturing()).toBe(false);
  });

  it('gives each mounted room its own adapter', () => {
    const factory = TestBed.inject(
      // The provider's token: a factory of adapters.
      (provideDailyRoomAdapter() as { provide: never }).provide,
    ) as unknown as () => DailyRoomAdapter;
    const a = factory();
    const b = factory();
    expect(a).toBeInstanceOf(DailyRoomAdapter);
    expect(a).not.toBe(b);
    a.destroy();
    b.destroy();
  });
});
