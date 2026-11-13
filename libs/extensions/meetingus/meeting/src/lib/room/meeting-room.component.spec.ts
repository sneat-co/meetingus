import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FakeMeetingMediaAdapter } from '@sneat/ext-meeting/testing';
import {
  IMeetingFailure,
  IMeetingMediaParticipant,
  MEETING_MEDIA_ADAPTER,
  MEETING_MEDIA_ADAPTER_FACTORY,
  MeetingEntryError,
  MeetingMediaFailureReason,
} from './meeting-media-adapter';
import {
  IMeetingRecording,
  IMeetingRoomLabels,
  MEETING_ROOM_LABELS_EN,
  withMeetingLabels,
} from './meeting-room-view';
import { IMeetingRoomEntry } from './meeting-room.component';
import { MeetingRoomComponent } from './meeting-room.component';

const SECRET = 'SECRET-ENTRY-TOKEN-123';

@Component({
  imports: [MeetingRoomComponent],
  template: `
    <sneat-meeting-room
      [requestEntry]="requestEntry"
      [presentCount]="presentCount()"
      [presentNames]="presentNames()"
      [opensAt]="opensAt()"
      [now]="now()"
      timeZone="UTC"
      [hourCycle]="hourCycle()"
      [refusal]="refusal()"
      [statusNote]="statusNote()"
      [testLabel]="testLabel()"
      [recording]="recording()"
      [startCameraOn]="startCameraOn()"
      [allowAudioOnly]="allowAudioOnly()"
      [roster]="roster()"
      [showBack]="showBack()"
      [entryTimeoutMs]="timeoutMs()"
      [labels]="labels()"
      (entered)="events.push('entered')"
      (exited)="events.push('exited:' + $event.cause)"
      (failed)="events.push('failed:' + $event.reason)"
      (back)="events.push('back')"
    >
      <p class="agenda">{{ agenda() }}</p>
      <p roomPrejoin class="prejoin">Consent</p>
    </sneat-meeting-room>
  `,
})
class HostComponent {
  readonly presentCount = signal<number | undefined>(0);
  readonly presentNames = signal<string[] | undefined>(undefined);
  readonly opensAt = signal<string | Date | undefined>(undefined);
  readonly now = signal<Date | undefined>(new Date('2027-03-24T18:40:00Z'));
  readonly hourCycle = signal<'h12' | 'h23' | undefined>('h23');
  readonly refusal = signal<string | undefined>(undefined);
  readonly statusNote = signal<string | undefined>(undefined);
  readonly testLabel = signal<string | undefined>(undefined);
  readonly recording = signal<IMeetingRecording | undefined>(undefined);
  readonly startCameraOn = signal(true);
  readonly allowAudioOnly = signal(true);
  readonly showBack = signal(true);
  readonly roster = signal<'auto' | 'always' | 'never'>('auto');
  readonly timeoutMs = signal(20000);
  readonly labels = signal<IMeetingRoomLabels>(MEETING_ROOM_LABELS_EN);
  readonly agenda = signal('Opening');
  readonly events: string[] = [];
  entryCalls = 0;
  lastSignal: AbortSignal | undefined;
  entryResult: () => Promise<IMeetingRoomEntry> = async () => ({
    credential: SECRET,
    roomRef: 'room-1',
  });
  readonly requestEntry = (signal: AbortSignal) => {
    this.entryCalls++;
    this.lastSignal = signal;
    return this.entryResult();
  };
}

const remote = (
  alias: string,
  patch: Partial<IMeetingMediaParticipant> = {},
): IMeetingMediaParticipant => ({
  alias,
  displayName: alias.toUpperCase(),
  isLocal: false,
  audioOn: true,
  videoOn: true,
  isActiveSpeaker: false,
  ...patch,
});

describe('MeetingRoomComponent', () => {
  let adapter: FakeMeetingMediaAdapter;
  let fixture: ComponentFixture<HostComponent>;
  let host: HostComponent;
  let el: HTMLElement;

  const setup = (providers: object[]) => {
    TestBed.configureTestingModule({ providers });
    fixture = TestBed.createComponent(HostComponent);
    host = fixture.componentInstance;
    el = fixture.nativeElement as HTMLElement;
    fixture.detectChanges();
  };

  beforeEach(() => {
    adapter = new FakeMeetingMediaAdapter();
    setup([
      { provide: MEETING_MEDIA_ADAPTER_FACTORY, useValue: () => adapter },
    ]);
  });
  afterEach(() => {
    vi.useRealTimers();
    TestBed.resetTestingModule();
  });

  const q = <T extends HTMLElement = HTMLElement>(sel: string) =>
    el.querySelector(sel) as T | null;
  const all = (sel: string) => Array.from(el.querySelectorAll(sel));
  const settle = async () => {
    await fixture.whenStable();
    fixture.detectChanges();
  };
  const click = async (testId: string) => {
    q(`[data-testid="${testId}"]`)?.click();
    await settle();
  };
  const live = () => q('[data-testid="live"]')?.children[0].textContent?.trim();
  const enter = async () => {
    await click('entry');
    await settle();
  };
  const view = () =>
    el.querySelector('sneat-meeting-room')?.getAttribute('data-view');

  describe('entry', () => {
    it('says Start only when nobody is known to be here, Join otherwise', () => {
      expect(q('[data-testid="entry"]')?.textContent?.trim()).toBe('Start');
      host.presentCount.set(3);
      fixture.detectChanges();
      expect(q('[data-testid="entry"]')?.textContent?.trim()).toBe('Join');
      expect(live()).toBe('3 people are here');
      host.presentCount.set(undefined);
      fixture.detectChanges();
      expect(q('[data-testid="entry"]')?.textContent?.trim()).toBe('Join');
      expect(live()).toBe('');
      expect(q('.line')).toBeNull();
    });

    it('puts the status and the button inside the stage, with the pre-join slot', () => {
      host.presentCount.set(2);
      fixture.detectChanges();
      const invite = q('[data-testid="invite"]');
      expect(invite?.closest('.stage')).not.toBeNull();
      expect(invite?.querySelector('[data-testid="entry"]')).not.toBeNull();
      expect(invite?.querySelector('.prejoin')?.textContent).toBe('Consent');
      expect(view()).toBe('invite');
    });

    it('names who is here only from names the host gave', () => {
      host.presentCount.set(3);
      expect(q('.names')).toBeNull();
      host.presentNames.set(['Maria', 'Daniel']);
      fixture.detectChanges();
      expect(q('.names')?.textContent).toBe(
        'Maria, Daniel and 1 more are here',
      );
      host.presentCount.set(2);
      fixture.detectChanges();
      expect(q('.names')?.textContent).toBe('Maria and Daniel are here');
    });

    it('hands the credential to the adapter and nowhere else', async () => {
      let seen: string | undefined;
      adapter.onJoin = (r) => (seen = r.credential);
      await enter();
      expect(seen).toBe(SECRET);
      expect(adapter.joinRequests[0]).toMatchObject({
        roomRef: 'room-1',
        startCameraOn: true,
        credential: '[redacted]',
      });
      expect(el.innerHTML).not.toContain(SECRET);
      expect(JSON.stringify(adapter.joinRequests)).not.toContain(SECRET);
      expect(host.events).toEqual(['entered']);
    });

    it('passes camera off for audio only, and the host start settings', async () => {
      adapter.failNextJoinWith('no-camera');
      await enter();
      expect(q('[data-testid="audio-only"]')).not.toBeNull();
      await click('audio-only');
      expect(adapter.joinRequests[1].startCameraOn).toBe(false);
    });

    it('shows a busy button and Cancel while the entry is requested, and ignores a second press', async () => {
      let resolve: (e: IMeetingRoomEntry) => void = () => undefined;
      host.entryResult = () => new Promise((r) => (resolve = r));
      const button = q<HTMLButtonElement>('[data-testid="entry"]');
      button?.click();
      button?.click();
      fixture.detectChanges();
      expect(host.entryCalls).toBe(1);
      const busy = q<HTMLButtonElement>('[data-testid="entry"]');
      expect(busy?.disabled).toBe(true);
      expect(busy?.getAttribute('aria-busy')).toBe('true');
      expect(busy?.querySelector('.spinner')).not.toBeNull();
      expect(live()).toBe('Connecting…');
      expect(q('[data-testid="cancel"]')).not.toBeNull();
      resolve({ credential: SECRET });
      await settle();
      expect(adapter.connection().status).toBe('joined');
    });

    it('cancels the wait: aborts, shows no failure, joins nothing', async () => {
      host.entryResult = () => new Promise(() => undefined);
      await click('entry');
      await click('cancel');
      expect(host.lastSignal?.aborted).toBe(true);
      expect(q<HTMLButtonElement>('[data-testid="entry"]')?.disabled).toBe(
        false,
      );
      expect(adapter.joinRequests.length).toBe(0);
      expect(host.events).toEqual([]);
    });

    it('times out a request that never settles and offers Try again', async () => {
      vi.useFakeTimers();
      host.timeoutMs.set(5000);
      fixture.detectChanges();
      host.entryResult = () => new Promise(() => undefined);
      q('[data-testid="entry"]')?.click();
      await vi.advanceTimersByTimeAsync(5000);
      fixture.detectChanges();
      expect(host.lastSignal?.aborted).toBe(true);
      expect(live()).toBe('This is taking too long.');
      expect(q('[data-testid="entry"]')?.textContent?.trim()).toBe('Try again');
      expect(q<HTMLButtonElement>('[data-testid="entry"]')?.disabled).toBe(
        false,
      );
      expect(host.events).toEqual(['failed:timeout']);
    });
  });

  describe('failures', () => {
    const cases: [MeetingMediaFailureReason, string][] = [
      [
        'permission-denied-camera',
        'Camera blocked. Allow it in your browser settings.',
      ],
      [
        'permission-denied-microphone',
        'Microphone blocked. Allow it in your browser settings.',
      ],
      ['no-camera', 'No camera found. You can join with audio only.'],
      ['no-microphone', 'No microphone found. Connect one to join.'],
      ['room-full', 'This room is full.'],
      ['room-closed', 'This room is closed.'],
      ['entry-expired', 'Your entry has expired.'],
      ['network', 'Connection problem. Check your network.'],
      ['offline', 'You are offline. Reconnect to the internet.'],
      ['timeout', 'This is taking too long.'],
      ['provider-unavailable', 'The video service is not available right now.'],
      ['authority-unavailable', 'We could not check your entry right now.'],
      ['entry-refused', "You can't enter right now."],
      ['other', 'Something went wrong.'],
    ];
    it.each(cases)('says what happened for %s, once', async (reason, text) => {
      adapter.failNextJoinWith(reason, reason === 'entry-expired' ? 2 : 1);
      await enter();
      expect(live()).toBe(text);
      expect(q('[data-testid="status"]')?.textContent?.trim()).toBe(text);
      expect(view()).toBe('ended');
      expect(host.events).toEqual([`failed:${reason}`]);
    });

    it('retries an expired entry once, silently, and then joins', async () => {
      adapter.failNextJoinWith('entry-expired', 1);
      await enter();
      expect(host.entryCalls).toBe(2);
      expect(view()).toBe('call');
      expect(host.events).toEqual(['entered']);
    });

    it('retries an expired entry rejected by the host, only once per press', async () => {
      host.entryResult = async () => {
        throw { reason: 'entry-expired' };
      };
      await enter();
      expect(host.entryCalls).toBe(2);
      expect(q('[data-testid="status"]')?.textContent?.trim()).toBe(
        'Your entry has expired.',
      );
      expect(host.events).toEqual(['failed:entry-expired']);
    });

    it('reads a reason it does not know as other, keeping the host message', async () => {
      host.entryResult = async () => {
        throw { reason: 'quota-exceeded', message: 'Too many rooms' };
      };
      await enter();
      expect(host.events).toEqual(['failed:other']);
      expect(q('[data-testid="status"]')?.textContent?.trim()).toBe(
        'Too many rooms',
      );
    });

    it('never says "Try again" inside a message that sits above a Try again button', () => {
      for (const [, text] of cases) expect(text).not.toMatch(/try again/i);
    });

    it('makes audio only primary for no camera, secondary when the camera is blocked, and honours allowAudioOnly', async () => {
      adapter.failNextJoinWith('no-camera');
      await enter();
      expect(
        all('.actions button[data-kind]').map((b) =>
          b.getAttribute('data-kind'),
        ),
      ).toEqual(['audio-only', 'retry']);
      expect(q('.actions .primary')?.getAttribute('data-kind')).toBe(
        'audio-only',
      );
      adapter.failNextJoinWith('permission-denied-camera');
      await click('entry');
      expect(
        all('.actions button[data-kind]').map((b) =>
          b.getAttribute('data-kind'),
        ),
      ).toEqual(['retry', 'audio-only']);
      host.allowAudioOnly.set(false);
      fixture.detectChanges();
      expect(q('[data-testid="audio-only"]')).toBeNull();
    });

    it('shows a typed refusal from the host as given, without Try again when not retryable', async () => {
      host.entryResult = () =>
        Promise.reject(
          new MeetingEntryError('other', 'Ask Daniel to add you.', false),
        );
      await enter();
      expect(live()).toBe('Ask Daniel to add you.');
      expect(q('[data-testid="entry"]')).toBeNull();
      expect(host.events).toEqual(['failed:other']);
      host.events.length = 0;
      await click('back');
      expect(host.events).toEqual(['back']);
    });

    it('reads an untyped rejection as a network problem, not a refusal', async () => {
      host.entryResult = () => Promise.reject(new Error('500'));
      await enter();
      expect(live()).toBe('Connection problem. Check your network.');
      expect(q('[data-testid="entry"]')?.textContent?.trim()).toBe('Try again');
      host.entryResult = () =>
        Promise.reject({
          reason: 'authority-unavailable',
          retryable: true,
        } as IMeetingFailure);
      await click('entry');
      expect(live()).toBe('We could not check your entry right now.');
    });

    it('hides entry and shows the host refusal text once, with a way back', () => {
      host.refusal.set("This session isn't available to you");
      fixture.detectChanges();
      expect(q('[data-testid="entry"]')).toBeNull();
      expect(live()).toBe("This session isn't available to you");
      expect(all('.notice').length).toBe(1);
      expect(q('[data-testid="back"]')).not.toBeNull();
      expect(q('.stage')?.querySelector('.overlay')).toBeNull();
      expect(view()).toBe('ended');
    });

    it('offers no back button when the host does not want one', () => {
      host.refusal.set('No');
      host.showBack.set(false);
      fixture.detectChanges();
      expect(q('[data-testid="back"]')).toBeNull();
    });

    it('reports a second failure with a different reason', async () => {
      adapter.failNextJoinWith('network');
      await enter();
      adapter.failNextJoinWith('room-full');
      await click('entry');
      expect(host.events).toEqual(['failed:network', 'failed:room-full']);
    });

    it('lets the adapter fail by itself mid-call: failed and exited both reported', async () => {
      await enter();
      adapter.failConnection('provider-unavailable');
      await settle();
      expect(host.events).toEqual([
        'entered',
        'failed:provider-unavailable',
        'exited:failed',
      ]);
      expect(view()).toBe('ended');
    });

    it('leaves a half-started call when join throws after progress, and shows a retry', async () => {
      adapter.join = async () => {
        adapter.completeJoin();
        throw new Error('late');
      };
      await enter();
      expect(adapter.leaveCount).toBe(1);
      expect(live()).toBe('Connection problem. Check your network.');
      expect(q('[data-testid="exit"]')).toBeNull();
    });
  });

  describe('leaving the page mid-entry', () => {
    it('never calls join after destroy', async () => {
      let resolve: (e: IMeetingRoomEntry) => void = () => undefined;
      host.entryResult = () => new Promise((r) => (resolve = r));
      await click('entry');
      fixture.destroy();
      resolve({ credential: SECRET });
      await new Promise((r) => setTimeout(r));
      expect(adapter.joinRequests.length).toBe(0);
      expect(host.lastSignal?.aborted).toBe(true);
      expect(adapter.destroyCount).toBe(1);
    });

    it('awaits leave and destroy when join was already started', async () => {
      let open: () => void = () => undefined;
      adapter.joinGate = new Promise<void>((r) => (open = r));
      await click('entry');
      expect(adapter.connection().status).toBe('joining');
      fixture.destroy();
      expect(adapter.destroyCount).toBe(0);
      open();
      await vi.waitFor(() => expect(adapter.destroyCount).toBe(1));
      expect(adapter.leaveCount).toBe(1);
    });

    it('leaves a live call and destroys its own adapter when destroyed in the room', async () => {
      await enter();
      fixture.destroy();
      await vi.waitFor(() => expect(adapter.destroyCount).toBe(1));
      expect(adapter.leaveCount).toBe(1);
    });
  });

  describe('adapter ownership', () => {
    it('does not destroy an adapter the host provided, but leaves the call', async () => {
      TestBed.resetTestingModule();
      const external = new FakeMeetingMediaAdapter();
      await setup([{ provide: MEETING_MEDIA_ADAPTER, useValue: external }]);
      await enter();
      fixture.destroy();
      await vi.waitFor(() => expect(external.leaveCount).toBe(1));
      expect(external.destroyCount).toBe(0);
    });

    it('does not claim "You left" when a host adapter would not leave', async () => {
      TestBed.resetTestingModule();
      const external = new FakeMeetingMediaAdapter();
      await setup([{ provide: MEETING_MEDIA_ADAPTER, useValue: external }]);
      await enter();
      external.failNextLeave = true;
      await click('exit');
      expect(q('[data-testid="status"]')?.textContent?.trim()).toBe(
        'We could not confirm you left. Close this tab to be sure.',
      );
      expect(external.destroyCount).toBe(0);
    });

    it('offers Back to session first and Rejoin second after Exit', async () => {
      await enter();
      await click('exit');
      const buttons = all('.actions button');
      expect(buttons.map((b) => b.textContent?.trim())).toEqual([
        'Back to session',
        'Rejoin',
      ]);
      expect(buttons[0].className).toContain('primary');
      expect(host.events).toEqual(['entered', 'exited:user']);
    });

    it('creates the adapter from the factory only after the first render', async () => {
      TestBed.resetTestingModule();
      let made = 0;
      TestBed.configureTestingModule({
        providers: [
          {
            provide: MEETING_MEDIA_ADAPTER_FACTORY,
            useValue: () => {
              made++;
              return new FakeMeetingMediaAdapter();
            },
          },
        ],
      });
      const f = TestBed.createComponent(HostComponent);
      expect(made).toBe(0);
      f.detectChanges();
      await f.whenStable();
      expect(made).toBe(1);
    });

    it('says who is here once: names, not names plus a count', () => {
      host.presentCount.set(2);
      host.presentNames.set(['Ann', 'Bob']);
      fixture.detectChanges();
      expect(q('[data-testid="names"]')).not.toBeNull();
      expect(q('.overlay .line')).toBeNull();
    });

    it('fails clearly when no adapter is provided', () => {
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({});
      expect(() => TestBed.createComponent(HostComponent)).toThrow(
        /MEETING_MEDIA_ADAPTER/,
      );
    });
  });

  describe('in the room', () => {
    it('shows Mute and Stop video as pressed toggles, and Exit', async () => {
      await enter();
      const mic = q('[data-testid="mic-toggle"]');
      const cam = q('[data-testid="camera-toggle"]');
      expect(mic?.textContent?.trim()).toBe('Mute');
      expect(mic?.hasAttribute('aria-pressed')).toBe(false);
      expect(cam?.textContent?.trim()).toBe('Stop video');
      expect(q('[data-testid="exit"]')?.textContent?.trim()).toBe('Exit');
      expect(all('sneat-meeting-room-controls button').length).toBe(3);
      await click('mic-toggle');
      expect(adapter.micOn()).toBe(false);
      expect(q('[data-testid="mic-toggle"]')?.textContent?.trim()).toBe(
        'Unmute',
      );
      expect(
        q('[data-testid="mic-toggle"]')?.hasAttribute('aria-pressed'),
      ).toBe(false);
      await click('camera-toggle');
      expect(q('[data-testid="camera-toggle"]')?.textContent?.trim()).toBe(
        'Start video',
      );
      await click('camera-toggle');
      await click('mic-toggle');
      expect(adapter.micOn()).toBe(true);
      expect(adapter.cameraOn()).toBe(true);
    });

    it('shows Joining… inside the stage and Exit already, from the adapter state', async () => {
      adapter.holdJoin();
      await enter();
      expect(adapter.connection().status).toBe('joining');
      expect(q('.stage [data-testid="joining"]')?.textContent).toContain(
        'Joining…',
      );
      expect(q('[data-testid="exit"]')).not.toBeNull();
      await click('exit');
      expect(adapter.connection().status).toBe('left');
    });

    it('hides the toggles for a provider that draws its own controls, not Exit', async () => {
      adapter.drawsOwnControls = true;
      await enter();
      expect(q('[data-testid="mic-toggle"]')).toBeNull();
      expect(q('[data-testid="exit"]')).not.toBeNull();
    });

    it('shows Reconnecting… without losing Exit', async () => {
      await enter();
      adapter.dropConnection();
      fixture.detectChanges();
      expect(live()).toBe('Connection lost. Reconnecting…');
      expect(q('[data-testid="exit"]')).not.toBeNull();
      adapter.restoreConnection();
      fixture.detectChanges();
      expect(host.events).toEqual(['entered']);
    });

    it('exits once however often Exit is pressed, and ends in the left state', async () => {
      await enter();
      const exit = q<HTMLButtonElement>('[data-testid="exit"]');
      exit?.click();
      exit?.click();
      await settle();
      expect(adapter.leaveCount).toBe(1);
      expect(live()).toBe('You left the room');
      expect(host.events).toEqual(['entered', 'exited:user']);
      expect(q('[data-testid="back"]')).not.toBeNull();
    });

    it('tears down locally when leave rejects, and still reports exited', async () => {
      await enter();
      adapter.failNextLeave = true;
      await click('exit');
      expect(live()).toBe('You left the room');
      expect(adapter.destroyCount).toBe(1);
      expect(host.events).toEqual(['entered', 'exited:user']);
    });

    it('lets the room end the session: exited without pressing Exit', async () => {
      await enter();
      adapter.kick();
      await settle();
      expect(host.events).toEqual(['entered', 'exited:removed']);
      adapter.kick('ended');
    });

    it('says the room ended when the provider closes it', async () => {
      await enter();
      adapter.kick('ended');
      await settle();
      expect(host.events).toEqual(['entered', 'exited:ended']);
    });

    it('keeps the media container mounted through every state', async () => {
      const container = q('[data-testid="room-media"]');
      const frame = document.createElement('div');
      container?.appendChild(frame);
      await enter();
      adapter.dropConnection();
      fixture.detectChanges();
      adapter.failConnection('network');
      fixture.detectChanges();
      host.presentCount.set(5);
      host.refusal.set('No');
      fixture.detectChanges();
      expect(q('[data-testid="room-media"]')).toBe(container);
      expect(container?.closest('.stage')).not.toBeNull();
      expect(container?.children.length).toBeGreaterThan(0);
    });

    it('moves focus to the next step when the pressed button is replaced', async () => {
      document.body.appendChild(el);
      q('[data-testid="entry"]')?.focus();
      await enter();
      expect(document.activeElement).toBe(q('[data-testid="mic-toggle"]'));
      q('[data-testid="exit"]')?.focus();
      await click('exit');
      await settle();
      expect(document.activeElement).toBe(q('.notice'));
      el.remove();
    });
  });

  describe('opening time', () => {
    it('keeps the live text to the time and the countdown outside it', () => {
      host.opensAt.set('2027-03-24T18:55:00Z');
      fixture.detectChanges();
      const button = q<HTMLButtonElement>('[data-testid="entry"]');
      expect(button?.textContent?.trim()).toBe('Opens at 18:55');
      expect(button?.disabled).toBe(true);
      expect(q('[data-testid="hint"]')?.textContent).toBe('in 15 min');
      expect(live()).toBe('Opens at 18:55');
      expect(q('[data-testid="live"]')?.textContent).not.toContain('min');
      host.now.set(new Date('2027-03-24T18:55:00Z'));
      fixture.detectChanges();
      expect(q<HTMLButtonElement>('[data-testid="entry"]')?.disabled).toBe(
        false,
      );
      expect(q('[data-testid="hint"]')).toBeNull();
    });

    it('formats the time in the host hour cycle', () => {
      host.hourCycle.set('h12');
      host.opensAt.set('2027-03-24T18:55:00Z');
      fixture.detectChanges();
      expect(
        q('[data-testid="entry"]')?.textContent?.replace(/\s/g, ' ').trim(),
      ).toMatch(/^Opens at 6:55 pm$/i);
    });

    it('enables the button at the opening instant without waiting for a tick', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2027-03-24T18:40:00Z'));
      host.now.set(undefined);
      host.opensAt.set(new Date('2027-03-24T18:40:07Z'));
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
      expect(q<HTMLButtonElement>('[data-testid="entry"]')?.disabled).toBe(
        true,
      );
      await vi.advanceTimersByTimeAsync(7100);
      fixture.detectChanges();
      expect(q<HTMLButtonElement>('[data-testid="entry"]')?.disabled).toBe(
        false,
      );
    });
  });

  describe('badges, notes and slots', () => {
    it('shows TEST on the stage', () => {
      expect(q('[data-testid="test-label"]')).toBeNull();
      host.testLabel.set('TEST — no real money');
      fixture.detectChanges();
      expect(q('.stage [data-testid="test-label"]')?.textContent?.trim()).toBe(
        'TEST — no real money',
      );
    });

    it('shows each recording state on the stage and announces it once per change', () => {
      const states: [IMeetingRecording, string][] = [
        [{ state: 'asking' }, 'Asking to record'],
        [{ state: 'waiting', waitingCount: 2 }, 'Waiting for 2 to answer'],
        [{ state: 'starting' }, 'Recording is starting…'],
        [{ state: 'recording' }, 'Recording'],
        [{ state: 'stopping' }, 'Recording is stopping…'],
        [{ state: 'unknown' }, 'Recording status unknown'],
      ];
      expect(q('[data-testid="recording"]')).toBeNull();
      for (const [rec, text] of states) {
        host.recording.set(rec);
        fixture.detectChanges();
        expect(q('.stage [data-testid="recording"]')?.textContent?.trim()).toBe(
          text,
        );
        expect(q('[data-testid="live"]')?.children[1].textContent).toBe(text);
        expect(all('[aria-live]').length).toBe(1);
      }
      host.recording.set({ state: 'off' });
      fixture.detectChanges();
      expect(q('[data-testid="recording"]')).toBeNull();
    });

    it('shows the recording pill during a call and keeps it while reconnecting', async () => {
      host.recording.set({ state: 'recording' });
      await enter();
      adapter.dropConnection();
      fixture.detectChanges();
      expect(q('[data-testid="recording"]')).not.toBeNull();
    });

    it('shows a host status note in the invitation, the call and the live region', async () => {
      host.statusNote.set('Waiting for Daniel…');
      fixture.detectChanges();
      expect(q('.overlay .note')?.textContent).toBe('Waiting for Daniel…');
      expect(q('[data-testid="live"]')?.children[2].textContent).toBe(
        'Waiting for Daniel…',
      );
      await enter();
      expect(q('.note')?.textContent).toBe('Waiting for Daniel…');
    });

    it('projects side content without remounting media', async () => {
      const agenda = q('.agenda');
      expect(q('.aside')?.contains(agenda)).toBe(true);
      await enter();
      host.agenda.set('Turn 2');
      fixture.detectChanges();
      expect(q('.agenda')).toBe(agenda);
      expect(agenda?.textContent).toBe('Turn 2');
    });

    it('keeps one polite live region with no clock in it', () => {
      const regions = all('[aria-live]');
      expect(regions.length).toBe(1);
      expect(regions[0].getAttribute('aria-live')).toBe('polite');
      expect(regions[0].textContent).not.toMatch(/\d:\d\d:\d\d/);
    });
  });

  describe('people', () => {
    it('shows everyone in one strip with the speaker and pin marked', async () => {
      adapter.remoteParticipants = [
        remote('ann', { audioOn: false }),
        remote('bob', { videoOn: false }),
      ];
      await enter();
      adapter.speak('bob');
      fixture.detectChanges();
      const labels = all('sneat-meeting-room-people button').map((b) =>
        b.getAttribute('aria-label'),
      );
      expect(labels).toEqual([
        'You',
        'ANN, microphone off',
        'BOB, speaking, camera off',
      ]);
      expect(all('sneat-meeting-room-people .speaking').length).toBe(1);
      (all('sneat-meeting-room-people button')[1] as HTMLElement).click();
      fixture.detectChanges();
      expect(adapter.focusedAlias).toBe('ann');
      expect(
        all('sneat-meeting-room-people button')[1].getAttribute('aria-label'),
      ).toBe('ANN, microphone off, pinned');
      expect(
        all('sneat-meeting-room-people button')[1].getAttribute('aria-pressed'),
      ).toBe('true');
      (all('sneat-meeting-room-people button')[1] as HTMLElement).click();
      fixture.detectChanges();
      expect(adapter.focusedAlias).toBeUndefined();
    });

    it('drops the pin when that person leaves', async () => {
      adapter.remoteParticipants = [remote('ann')];
      await enter();
      (all('sneat-meeting-room-people button')[1] as HTMLElement).click();
      fixture.detectChanges();
      adapter.setParticipants([adapter.participants()[0]]);
      fixture.detectChanges();
      expect(adapter.focusedAlias).toBeUndefined();
    });

    it('hides the strip when the provider writes names, unless asked to always show it', async () => {
      adapter.drawsParticipantNames = true;
      await enter();
      expect(q('sneat-meeting-room-people')).toBeNull();
      host.roster.set('always');
      fixture.detectChanges();
      expect(q('sneat-meeting-room-people')).not.toBeNull();
      host.roster.set('never');
      fixture.detectChanges();
      expect(q('sneat-meeting-room-people')).toBeNull();
    });

    it('speaks every string in the label set it was given, and sets lang', async () => {
      host.labels.set(
        withMeetingLabels(MEETING_ROOM_LABELS_EN, {
          lang: 'de',
          you: 'Du',
          exit: 'Verlassen',
          tileDescription: (d) =>
            `${d.name}${d.speaking ? ', spricht' : ''}${d.micOff ? ', Mikrofon aus' : ''}`,
        }),
      );
      adapter.remoteParticipants = [remote('ann', { audioOn: false })];
      await enter();
      const labels = all('sneat-meeting-room-people button').map((b) =>
        b.getAttribute('aria-label'),
      );
      expect(labels).toEqual(['Du', 'ANN, Mikrofon aus']);
      expect(q('[data-testid="exit"]')?.textContent?.trim()).toBe('Verlassen');
      expect(el.querySelector('sneat-meeting-room')?.getAttribute('lang')).toBe(
        'de',
      );
    });
  });

  describe('settings', () => {
    it('keeps the device pickers behind one Settings button', async () => {
      await enter();
      expect(q('[data-testid="settings"]')).toBeNull();
      adapter.setDevices({
        cameras: [
          { id: 'c1', label: 'One' },
          { id: 'c2', label: 'Two' },
        ],
        microphones: [{ id: 'm1', label: 'M' }],
        speakers: [],
        selectedCameraId: 'c1',
      });
      fixture.detectChanges();
      const gear = q('[data-testid="settings"]') as HTMLButtonElement;
      expect(gear.getAttribute('aria-expanded')).toBe('false');
      expect(gear.textContent?.trim()).toBe('Settings');
      expect(q('select')).toBeNull();
      gear.click();
      fixture.detectChanges();
      expect(gear.getAttribute('aria-expanded')).toBe('true');
      expect(all('select').length).toBe(1);
      const select = q<HTMLSelectElement>(
        '[data-testid="camera-select"]',
      ) as HTMLSelectElement;
      expect(select).not.toBeNull();
      select.value = 'c2';
      select.dispatchEvent(new Event('change'));
      expect(adapter.devices().selectedCameraId).toBe('c2');
      gear.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
      fixture.detectChanges();
      expect(q('select')).toBeNull();
    });

    it('closes on a tap outside, and names its panel uniquely', async () => {
      await enter();
      adapter.setDevices({
        cameras: [
          { id: 'c1', label: 'One' },
          { id: 'c2', label: 'Two' },
        ],
        microphones: [],
        speakers: [],
      });
      fixture.detectChanges();
      const gear = q<HTMLButtonElement>('[data-testid="settings"]');
      gear?.click();
      fixture.detectChanges();
      const id = gear?.getAttribute('aria-controls');
      expect(id).toMatch(/^smr-settings-\d+$/);
      expect(q(`#${id}`)).not.toBeNull();
      q('sneat-meeting-room-settings select')?.dispatchEvent(
        new Event('pointerdown', { bubbles: true }),
      );
      fixture.detectChanges();
      expect(q('select')).not.toBeNull();
      document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      fixture.detectChanges();
      expect(q('select')).toBeNull();
    });
  });
});
