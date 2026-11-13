import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ErrorLogger } from '@sneat/core';
import {
  DailyRoomAdapter,
  provideDailyRoomAdapter,
} from '@sneat/ext-meeting/daily';
import { FakeDaily } from './fake-daily.test';
import { MEETING_ROOM_LABELS_EN } from './meeting-room-view';
import {
  IMeetingRoomEntry,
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
  readonly events: string[] = [];
  entries = 0;
  readonly requestEntry = async (): Promise<IMeetingRoomEntry> => {
    this.entries++;
    return { credential: TOKEN, roomUrl: ROOM };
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

  it('shows the ended notice as removed when ejected (a ban, or this device displaced)', async () => {
    await click('entry');
    daily.call.fatal('ejected');
    await settle();
    expect(state()).toBe('left');
    expect(host.events).toEqual(['entered', 'exited:removed']);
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
