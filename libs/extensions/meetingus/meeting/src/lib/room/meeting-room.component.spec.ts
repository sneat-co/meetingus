import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FakeMeetingMediaAdapter } from '@sneat/extension-meetingus-ui/testing';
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
  IMeetingRoomDelight,
  IMeetingRoomLabels,
  MEETING_ROOM_LABELS_EN,
  MEETING_ROOM_SHORT_LABELS_DE,
  MEETING_ROOM_SHORT_LABELS_RU,
  withMeetingLabels,
} from './meeting-room-view';
import {
  IMeetingRoomEntry,
  MEETING_REJOIN_WITHIN_MS,
  MeetingRoomComponent,
} from './meeting-room.component';
import {
  IMeetingRoomEnterResponse,
  MEETING_ENTRY_LABELS_EN,
  MeetingEntryFlow,
} from './meeting-entry-flow';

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
      [recordingAction]="recordingAction()"
      (recordingPressed)="events.push('recording-pressed')"
      [startCameraOn]="startCameraOn()"
      [viewOnly]="viewOnly()"
      [allowAudioOnly]="allowAudioOnly()"
      [roster]="roster()"
      [fillScreen]="fill()"
      [showBack]="showBack()"
      [entryTimeoutMs]="timeoutMs()"
      [labels]="labels()"
      [delight]="delight()"
      [previewTimeoutMs]="previewTimeoutMs()"
      [setupCheck]="setupCheck()"
      [rejoinWithinMs]="rejoinWithinMs()"
      (entered)="events.push('entered')"
      (cancelled)="events.push('cancelled:' + $event.stage)"
      (exited)="events.push('exited:' + $event.cause)"
      (failed)="events.push('failed:' + $event.reason)"
      (back)="events.push('back')"
    >
      <p class="agenda">{{ agenda() }}</p>
      <button type="button" class="elsewhere">Notes</button>
      <p roomPrejoin class="prejoin">Consent</p>
      <div roomConsent class="consent-prompt" [hidden]="!consentShown()">
        Record this call?
      </div>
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
  readonly viewOnly = signal(false);
  readonly allowAudioOnly = signal(true);
  readonly showBack = signal(true);
  readonly roster = signal<'auto' | 'always' | 'never'>('auto');
  readonly fill = signal(false);
  readonly timeoutMs = signal(20000);
  readonly labels = signal<IMeetingRoomLabels>(MEETING_ROOM_LABELS_EN);
  readonly agenda = signal('Opening');
  readonly consentShown = signal(false);
  readonly recordingAction = signal('');
  readonly delight = signal<IMeetingRoomDelight>({});
  readonly previewTimeoutMs = signal(20000);
  readonly setupCheck = signal(true);
  readonly rejoinWithinMs = signal(MEETING_REJOIN_WITHIN_MS);
  readonly events: string[] = [];
  entryCalls = 0;
  lastSignal: AbortSignal | undefined;
  entryResult: (signal: AbortSignal) => Promise<IMeetingRoomEntry> =
    async () => ({
      credential: SECRET,
      roomRef: 'room-1',
    });
  readonly requestEntry = (signal: AbortSignal) => {
    this.entryCalls++;
    this.lastSignal = signal;
    return this.entryResult(signal);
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
  /** A control's words as seen: without the unseen words of its other state. */
  const words = (testId: string) => {
    const b = q(`[data-testid="${testId}"]`)?.cloneNode(true) as
      HTMLElement | undefined;
    b?.querySelectorAll('.alt').forEach((n) => n.remove());
    return b?.textContent?.trim();
  };
  /** What a screen reader is given: the focused notice, else the live region. */
  const spoken = () => {
    const notice = q('.notice');
    return notice && document.activeElement === notice
      ? notice.textContent?.trim()
      : live();
  };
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
      // The last two words never part: no orphan word on a second line.
      expect(q('.names')?.textContent).toBe(
        'Maria, Daniel and 1\u00a0more are\u00a0here',
      );
      host.presentCount.set(2);
      fixture.detectChanges();
      expect(q('.names')?.textContent).toBe('Maria and Daniel are\u00a0here');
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
        // The room's word for your own tile: an adapter that draws names
        // never makes initials of it.
        selfLabel: 'You',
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
      expect(busy?.querySelector('sneat-meeting-spinner')).not.toBeNull();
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
      // Cancel is a cancel: the same output as Exit while joining.
      expect(host.events).toEqual(['cancelled:entry']);
    });

    it('gives the keyboard back to the entry button after Cancel', async () => {
      document.body.appendChild(el);
      host.entryResult = () => new Promise(() => undefined);
      await click('entry');
      q('[data-testid="cancel"]')?.focus();
      await click('cancel');
      await settle();
      expect(document.activeElement).toBe(q('[data-testid="entry"]'));
      el.remove();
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
      expect(spoken()).toBe('This is taking too long.');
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
      ['room-full', 'This call is full.'],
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
      expect(spoken()).toBe(text);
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
        all('sneat-meeting-room-actions button[data-kind]').map((b) =>
          b.getAttribute('data-kind'),
        ),
      ).toEqual(['audio-only', 'retry', 'back']);
      expect(
        q('sneat-meeting-room-actions .primary')?.getAttribute('data-kind'),
      ).toBe('audio-only');
      adapter.failNextJoinWith('permission-denied-camera');
      await click('entry');
      expect(
        all('sneat-meeting-room-actions button[data-kind]').map((b) =>
          b.getAttribute('data-kind'),
        ),
      ).toEqual(['retry', 'audio-only', 'back']);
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
      expect(spoken()).toBe('Ask Daniel to add you.');
      expect(q('[data-testid="entry"]')).toBeNull();
      expect(host.events).toEqual(['failed:other']);
      host.events.length = 0;
      await click('back');
      expect(host.events).toEqual(['back']);
    });

    it('reads an untyped rejection as a network problem, not a refusal', async () => {
      host.entryResult = () => Promise.reject(new Error('500'));
      await enter();
      expect(spoken()).toBe('Connection problem. Check your network.');
      expect(q('[data-testid="entry"]')?.textContent?.trim()).toBe('Try again');
      host.entryResult = () =>
        Promise.reject({
          reason: 'authority-unavailable',
          retryable: true,
        } as IMeetingFailure);
      await click('entry');
      expect(spoken()).toBe('We could not check your entry right now.');
    });

    it('hides entry and shows the host refusal text once, with a way back', () => {
      host.refusal.set("This session isn't available to you");
      fixture.detectChanges();
      expect(q('[data-testid="entry"]')).toBeNull();
      expect(spoken()).toBe("This session isn't available to you");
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
      expect(spoken()).toBe('Connection problem. Check your network.');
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
      const buttons = all('sneat-meeting-room-actions button');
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
      expect(q('[data-testid="count"]')).toBeNull();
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
      expect(words('mic-toggle')).toBe('Mute');
      expect(mic?.hasAttribute('aria-pressed')).toBe(false);
      expect(cam).not.toBeNull();
      expect(words('camera-toggle')).toBe('Stop video');
      expect(words('exit')).toBe('Exit');
      expect(all('sneat-meeting-room-controls button').length).toBe(3);
      await click('mic-toggle');
      expect(adapter.micOn()).toBe(false);
      expect(words('mic-toggle')).toBe('Unmute');
      expect(
        q('[data-testid="mic-toggle"]')?.hasAttribute('aria-pressed'),
      ).toBe(false);
      await click('camera-toggle');
      expect(words('camera-toggle')).toBe('Start video');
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
      expect(spoken()).toBe('You left the room');
      expect(host.events).toEqual(['entered', 'exited:user']);
      expect(q('[data-testid="back"]')).not.toBeNull();
    });

    it('tears down locally when leave rejects, and still reports exited', async () => {
      await enter();
      adapter.failNextLeave = true;
      await click('exit');
      expect(spoken()).toBe('You left the room');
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

    it('shows the countdown, not a failure, when an early try learns the opening time', async () => {
      host.entryResult = async () => {
        host.opensAt.set('2027-03-24T18:55:00Z');
        throw new MeetingEntryError(
          'other',
          'This session opens at 18:55.',
          true,
        );
      };
      await enter();
      await settle();
      expect(q('[data-testid="entry"]')?.textContent?.trim()).toBe(
        'Opens at 18:55',
      );
      expect(q('[data-testid="hint"]')?.textContent).toBe('in 15 min');
      expect(q('.notice')).toBeNull();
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
        [{ state: 'unknown' }, 'Recording may be on'],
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
      // The consent set's own pill word, with its sentence said aloud.
      host.recording.set({
        state: 'unknown',
        label: 'Aufnahme läuft möglicherweise',
        spoken:
          'Wir können nicht bestätigen, ob dieses Treffen aufgenommen wird.',
      });
      fixture.detectChanges();
      expect(q('.stage [data-testid="recording"]')?.textContent?.trim()).toBe(
        'Aufnahme läuft möglicherweise',
      );
      expect(
        q('.stage [data-testid="recording"]')?.getAttribute('data-state'),
      ).toBe('unknown');
      expect(q('[data-testid="live"]')?.children[1].textContent).toBe(
        'Wir können nicht bestätigen, ob dieses Treffen aufgenommen wird.',
      );
      host.recording.set({ state: 'off' });
      fixture.detectChanges();
      expect(q('[data-testid="recording"]')).toBeNull();
    });

    it('says the host’s recording sentence instead of the pill’s word', () => {
      host.recording.set({
        state: 'recording',
        spoken: 'This call is being recorded. Everyone here agreed.',
      });
      fixture.detectChanges();
      expect(q('[data-testid="recording"]')?.textContent?.trim()).toBe(
        'Recording',
      );
      expect(q('[data-testid="live"]')?.children[1].textContent).toBe(
        'This call is being recorded. Everyone here agreed.',
      );
      host.recording.set({ state: 'off', spoken: '' });
      fixture.detectChanges();
      expect(q('[data-testid="recording"]')).toBeNull();
      expect(q('[data-testid="live"]')?.children[1].textContent).toBe('');
    });

    it('keeps the consent prompt the same element before and in the call, never inside the stage or over the controls', async () => {
      host.consentShown.set(true);
      fixture.detectChanges();
      const prompt = q('.consent-prompt');
      const slot = q('[data-testid="room-consent"]');
      expect(prompt?.parentElement).toBe(slot);
      expect(prompt?.closest('.stage')).toBeNull();
      await enter();
      expect(view()).toBe('call');
      expect(q('.consent-prompt')).toBe(prompt);
      // In the call it follows the controls (phones: a section under them).
      const controls = q('sneat-meeting-room-controls') as HTMLElement;
      expect(
        controls.compareDocumentPosition(slot as HTMLElement) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    });

    it('the recording pill opens "Change my answer" when the host gives it that action', async () => {
      host.recording.set({ state: 'recording' });
      await enter();
      expect(q('[data-testid="recording"]')?.tagName).toBe('P');
      host.recordingAction.set('Change my answer');
      fixture.detectChanges();
      const pill = q('[data-testid="recording"]') as HTMLElement;
      expect(pill.tagName).toBe('BUTTON');
      expect(pill.getAttribute('aria-label')).toBe(
        'Recording, Change my answer',
      );
      pill.click();
      expect(host.events).toContain('recording-pressed');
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

  describe('fill the screen', () => {
    it('is off unless the host asks: a room in a sidebar or a modal keeps its container height', () => {
      const room = q('sneat-meeting-room') as HTMLElement;
      expect(room.hasAttribute('data-fill')).toBe(false);
      host.fill.set(true);
      fixture.detectChanges();
      expect(room.getAttribute('data-fill')).toBe('');
      host.fill.set(false);
      fixture.detectChanges();
      expect(room.hasAttribute('data-fill')).toBe(false);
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

    it('shows your initials from your name, and no badge when the host\'s only name for you is "You"', async () => {
      adapter.localDisplayName = 'Sam Hughes';
      await enter();
      const mine = () =>
        q('sneat-meeting-room-people li:first-child button') as HTMLElement;
      expect(mine().querySelector('.initials')?.textContent).toBe('SH');
      expect(mine().querySelector('.name')?.textContent).toBe('You');
      adapter.setParticipants([
        { ...adapter.participants()[0], displayName: 'You' },
      ]);
      fixture.detectChanges();
      expect(mine().querySelector('.initials')).toBeNull();
      expect(mine().querySelector('.name')?.textContent).toBe('You');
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
      expect(words('exit')).toBe('Verlassen');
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

  describe('controls row', () => {
    const twoCameras = () =>
      adapter.setDevices({
        cameras: [
          { id: 'c1', label: 'One' },
          { id: 'c2', label: 'Two' },
        ],
        microphones: [],
        speakers: [],
        selectedCameraId: 'c1',
      });

    it('puts Settings in the row, before Exit and before the people', async () => {
      adapter.remoteParticipants = [remote('ann')];
      await enter();
      twoCameras();
      fixture.detectChanges();
      expect(
        all('sneat-meeting-room-controls > button').map((b) =>
          b.getAttribute('data-testid'),
        ),
      ).toEqual(['mic-toggle', 'camera-toggle', 'settings', 'exit']);
      const order = all('button');
      const settings = order.indexOf(q('[data-testid="settings"]') as Element);
      const firstPerson = order.indexOf(
        q('sneat-meeting-room-people button') as Element,
      );
      expect(settings).toBeGreaterThan(-1);
      expect(settings).toBeLessThan(firstPerson);
    });

    it('opens Settings next to the row, closes on Escape and gives focus back', async () => {
      await enter();
      twoCameras();
      fixture.detectChanges();
      const gear = q<HTMLButtonElement>('[data-testid="settings"]');
      gear?.click();
      fixture.detectChanges();
      const panel = q('sneat-meeting-room-settings');
      expect(panel?.closest('sneat-meeting-room-controls')).not.toBeNull();
      expect(panel?.getAttribute('role')).toBe('group');
      expect(panel?.getAttribute('aria-label')).toBe('Settings');
      expect(panel?.id).toBe(gear?.getAttribute('aria-controls'));
      // Mute and Exit stay where they are, and stay usable.
      expect(q('[data-testid="mic-toggle"]')).not.toBeNull();
      q<HTMLSelectElement>('[data-testid="camera-select"]')?.focus();
      q('[data-testid="camera-select"]')?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
      fixture.detectChanges();
      expect(q('sneat-meeting-room-settings')).toBeNull();
      expect(document.activeElement).toBe(gear);
      expect(gear?.getAttribute('aria-expanded')).toBe('false');
    });

    it('opens Settings over the stage with focus on its first picker, never scrolling the page', async () => {
      const scrolled: Element[] = [];
      const proto = HTMLElement.prototype as unknown as {
        scrollIntoView?: (o?: unknown) => void;
      };
      const before = proto.scrollIntoView;
      proto.scrollIntoView = function (this: Element) {
        scrolled.push(this);
      };
      try {
        await enter();
        twoCameras();
        fixture.detectChanges();
        q<HTMLButtonElement>('[data-testid="settings"]')?.click();
        fixture.detectChanges();
        await fixture.whenStable();
        expect(scrolled).toEqual([]);
        expect(document.activeElement).toBe(q('[data-testid="camera-select"]'));
        // Bounded to the room above the row: it scrolls, never leaves the screen.
        expect(
          q('sneat-meeting-room-settings')?.style.getPropertyValue(
            '--smr-settings-max',
          ),
        ).toMatch(/^\d+px$/);
      } finally {
        proto.scrollIntoView = before;
      }
    });

    it('shows off as a strong state with the action to take, never disabled', async () => {
      await enter();
      await click('mic-toggle');
      await click('camera-toggle');
      const mic = q<HTMLButtonElement>('[data-testid="mic-toggle"]');
      const cam = q<HTMLButtonElement>('[data-testid="camera-toggle"]');
      expect(mic?.classList.contains('off')).toBe(true);
      expect(mic?.disabled).toBe(false);
      expect(words('mic-toggle')).toBe('Unmute');
      expect(mic?.querySelector('use')?.getAttribute('href')).toBe(
        '#smr-mic-off',
      );
      expect(words('camera-toggle')).toBe('Start video');
      expect(cam?.querySelector('use')?.getAttribute('href')).toBe(
        '#smr-cam-off',
      );
    });

    it('keeps a long label whole in the name, on one line under the icon', async () => {
      host.labels.set(
        withMeetingLabels(MEETING_ROOM_LABELS_EN, {
          lang: 'de',
          unmute: 'Stummschaltung aufheben',
          stopVideo: 'Video beenden',
        }),
      );
      await enter();
      await click('mic-toggle');
      const mic = q('[data-testid="mic-toggle"]');
      expect(mic?.querySelectorAll('.label:not(.alt)').length).toBe(1);
      expect(words('mic-toggle')).toBe('Stummschaltung aufheben');
      expect(words('camera-toggle')).toBe('Video beenden');
    });

    it('keeps the status slot while joining, empty, so the row never moves', async () => {
      adapter.holdJoin();
      await enter();
      expect(view()).toBe('call');
      const slot = q('[data-testid="status"]');
      expect(slot?.classList.contains('line')).toBe(true);
      expect(slot?.textContent?.trim()).toBe('');
      // Directly above the controls, as it will be once connected.
      expect(slot?.nextElementSibling?.tagName).toBe(
        'SNEAT-MEETING-ROOM-CONTROLS',
      );
      adapter.completeJoin();
      await settle();
      expect(q('[data-testid="status"]')?.textContent?.trim()).toBe(
        'Connected · you are the only one here',
      );
    });
  });

  describe('focus and announcements', () => {
    it('after a refusal that follows a press, focuses the notice and offers Back to session as primary', async () => {
      document.body.appendChild(el);
      host.entryResult = async () => {
        throw new MeetingEntryError('entry-refused', 'Ask Daniel to add you.');
      };
      q('[data-testid="entry"]')?.focus();
      await enter();
      await settle();
      const notice = q('.notice');
      expect(document.activeElement).toBe(notice);
      const buttons = all('sneat-meeting-room-actions button');
      expect(buttons.map((b) => b.getAttribute('data-testid'))).toEqual([
        'back',
      ]);
      expect(buttons[0].classList.contains('primary')).toBe(true);
      el.remove();
    });

    it('focuses the notice for a host refusal set while the entry was asked for', async () => {
      document.body.appendChild(el);
      host.entryResult = async () => {
        host.refusal.set('Members only.');
        throw { reason: 'entry-refused', message: 'Members only.' };
      };
      q('[data-testid="entry"]')?.focus();
      await enter();
      await settle();
      expect(document.activeElement).toBe(q('.notice'));
      expect(
        q('sneat-meeting-room-actions .primary')?.textContent?.trim(),
      ).toBe('Back to session');
      el.remove();
    });

    it('says a failure once: by the focused notice, not also the live region', async () => {
      document.body.appendChild(el);
      adapter.failNextJoinWith('room-full');
      q('[data-testid="entry"]')?.focus();
      await enter();
      await settle();
      expect(document.activeElement).toBe(q('.notice'));
      expect(q('.notice')?.textContent?.trim()).toBe('This call is full.');
      expect(live()).toBe('');
      el.remove();
    });

    it('announces through the live region when focus is elsewhere, and leaves it there', async () => {
      document.body.appendChild(el);
      await enter();
      // The plain ending (no reconnecting by itself), so it is announced.
      host.rejoinWithinMs.set(0);
      fixture.detectChanges();
      const elsewhere = q<HTMLButtonElement>('.elsewhere');
      elsewhere?.focus();
      adapter.failConnection('network');
      await settle();
      expect(document.activeElement).toBe(elsewhere);
      expect(live()).toBe('Connection problem. Check your network.');
      el.remove();
    });
  });

  describe('the network goes away mid-call', () => {
    // Real device, 2026-11-13: Wi-Fi off 20 s → "reconnecting", then Daily
    // gave up (`connection-error` "signaling connection failed (on
    // reconnect)") and the room ended as failed. Now it comes back by itself.
    let online = true;
    const goOffline = () => {
      online = false;
      window.dispatchEvent(new Event('offline'));
    };
    const goOnline = () => {
      online = true;
      window.dispatchEvent(new Event('online'));
    };
    const tick = async (ms = 0) => {
      for (let i = 0; i < 4; i++) {
        await vi.advanceTimersByTimeAsync(i === 0 ? ms : 0);
        fixture.detectChanges();
      }
    };
    const shown = () =>
      q('[data-testid="rejoining"]')?.textContent?.replace(/\s+/g, ' ').trim();
    const buttons = () =>
      all('sneat-meeting-room-actions button').map(
        (b) => `${b.getAttribute('data-kind')}:${b.textContent?.trim()}`,
      );
    const state = () =>
      el.querySelector('sneat-meeting-room')?.getAttribute('data-state');
    const press = async (testId: string) => {
      q(`[data-testid="${testId}"]`)?.click();
      await tick();
    };
    const inCall = async () => {
      await press('entry');
      expect(state()).toBe('joined');
      expect(host.events).toEqual(['entered']);
    };

    beforeEach(() => {
      online = true;
      vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => online);
      vi.useFakeTimers();
    });
    afterEach(() => vi.restoreAllMocks());

    it('offline: says "You\'re offline. Reconnecting…", asks nothing while offline, then re-enters through requestEntry by itself, with no ending told', async () => {
      await inCall();
      goOffline();
      adapter.dropConnection();
      await tick();
      // Daily's own reconnecting, in the offline words.
      expect(live()).toBe("You're offline. Reconnecting…");
      adapter.failConnection('offline');
      await tick();
      expect(state()).toBe('reconnecting');
      expect(shown()).toBe("You're offline. Reconnecting…");
      expect(live()).toBe("You're offline. Reconnecting…");
      // Exit stays; no ending, no Try again.
      expect(q('[data-testid="exit"]')).not.toBeNull();
      expect(buttons()).toEqual([]);
      await tick(60000);
      expect(host.entryCalls).toBe(1);
      expect(host.events).toEqual(['entered']);
      goOnline();
      await tick();
      expect(host.entryCalls).toBe(2);
      expect(adapter.joinRequests.length).toBe(2);
      expect(state()).toBe('joined');
      expect(shown()).toBeUndefined();
      // The same call, told once: no failed, no exited, no second entered.
      expect(host.events).toEqual(['entered']);
    });

    it('a viewer comes back as a viewer: the automatic rejoin sends viewOnly with camera and mic off', async () => {
      host.viewOnly.set(true);
      await inCall();
      goOffline();
      adapter.dropConnection();
      adapter.failConnection('offline');
      await tick();
      goOnline();
      await tick();
      expect(adapter.joinRequests.length).toBe(2);
      expect(adapter.joinRequests[1]).toMatchObject({
        viewOnly: true,
        startCameraOn: false,
        startMicOn: false,
      });
      expect(state()).toBe('joined');
    });

    it('online (Daily gave up, the network is back): tries at once, backs off after a failed try, and gets in', async () => {
      await inCall();
      let n = 0;
      host.entryResult = async () => {
        if (++n === 1) throw new Error('fetch failed');
        return { credential: SECRET, roomRef: 'room-1' };
      };
      adapter.failConnection('network');
      await tick();
      expect(host.entryCalls).toBe(2);
      expect(state()).toBe('reconnecting');
      expect(shown()).toBe('Connection lost. Reconnecting…');
      await tick(1500);
      expect(host.entryCalls).toBe(2);
      await tick(1500);
      expect(host.entryCalls).toBe(3);
      expect(state()).toBe('joined');
      expect(host.events).toEqual(['entered']);
    });

    it('the browser coming back online cuts a back-off short', async () => {
      await inCall();
      host.entryResult = async () => {
        throw new Error('fetch failed');
      };
      adapter.failConnection('network');
      await tick();
      await tick(3000);
      await tick(5000);
      const asked = host.entryCalls;
      host.entryResult = async () => ({ credential: SECRET, roomRef: 'r' });
      goOffline();
      goOnline();
      await tick();
      expect(host.entryCalls).toBe(asked + 1);
      expect(state()).toBe('joined');
    });

    it('gives up after rejoinWithinMs (3 min): the offline ending with Rejoin and Back, told once as failed; Rejoin works', async () => {
      await inCall();
      goOffline();
      adapter.failConnection('offline');
      await tick(MEETING_REJOIN_WITHIN_MS - 1000);
      expect(state()).toBe('reconnecting');
      await tick(1000);
      expect(state()).toBe('failed');
      expect(spoken()).toBe('You are offline. Reconnect to the internet.');
      expect(buttons()).toEqual(['retry:Rejoin', 'back:Back to session']);
      expect(host.events).toEqual([
        'entered',
        'failed:offline',
        'exited:failed',
      ]);
      expect(host.entryCalls).toBe(1);
      goOnline();
      await tick(60000);
      expect(host.entryCalls).toBe(1);
      await press('entry');
      await tick();
      expect(host.entryCalls).toBe(2);
      expect(state()).toBe('joined');
    });

    it("rejoinWithinMs is the host's: 0 keeps the plain ending", async () => {
      host.rejoinWithinMs.set(0);
      fixture.detectChanges();
      await inCall();
      adapter.failConnection('network');
      await tick(10000);
      expect(state()).toBe('failed');
      expect(spoken()).toBe('Connection problem. Check your network.');
      expect(buttons()).toEqual(['retry:Try again', 'back:Back to session']);
      expect(host.entryCalls).toBe(1);
      expect(host.events).toEqual([
        'entered',
        'failed:network',
        'exited:failed',
      ]);
    });

    it('an expired credential on the reconnect comes back with a fresh entry too', async () => {
      await inCall();
      adapter.failConnection('entry-expired', { retryable: true });
      await tick();
      expect(host.entryCalls).toBe(2);
      expect(state()).toBe('joined');
      expect(host.events).toEqual(['entered']);
    });

    for (const cause of ['removed', 'ended', 'displaced'] as const) {
      it(`never turns a deliberate ending (${cause}) into a rejoin`, async () => {
        await inCall();
        adapter.kick(cause);
        await tick(10000);
        expect(host.entryCalls).toBe(1);
        expect(host.events).toEqual(['entered', `exited:${cause}`]);
      });
    }

    it('never turns a failure that is not the network into a rejoin', async () => {
      await inCall();
      adapter.failConnection('provider-unavailable');
      await tick(10000);
      expect(host.entryCalls).toBe(1);
      expect(state()).toBe('failed');
    });

    it('Exit while it reconnects stops it: left, exited as user, nothing asked afterwards', async () => {
      await inCall();
      goOffline();
      adapter.failConnection('offline');
      await tick();
      await press('exit');
      await tick();
      expect(state()).toBe('left');
      expect(spoken()).toBe('You left the room');
      expect(host.events).toEqual(['entered', 'exited:user']);
      goOnline();
      await tick(60000);
      expect(host.entryCalls).toBe(1);
    });

    it('Exit while it reconnects tears the adapter down when leaving fails (review r1 m9)', async () => {
      await inCall();
      adapter.holdJoin();
      adapter.failConnection('network');
      await tick();
      expect(adapter.connection().status).toBe('joining');
      adapter.failNextLeave = true;
      await press('exit');
      await tick();
      expect(adapter.destroyCount).toBe(1);
      expect(host.events).toEqual(['entered', 'exited:user']);
    });

    it('Exit while the rejoin is being asked for stops it too: the entry is aborted and never joined', async () => {
      await inCall();
      let release!: (e: IMeetingRoomEntry) => void;
      host.entryResult = () => new Promise((r) => (release = r));
      adapter.failConnection('network');
      await tick();
      expect(host.entryCalls).toBe(2);
      const asked = host.lastSignal;
      await press('exit');
      await tick();
      expect(asked?.aborted).toBe(true);
      release({ credential: SECRET, roomRef: 'r' });
      await tick(60000);
      expect(adapter.joinRequests.length).toBe(1);
      expect(state()).toBe('left');
      expect(host.events).toEqual(['entered', 'exited:user']);
    });

    it('leaving the page stops it', async () => {
      await inCall();
      goOffline();
      adapter.failConnection('offline');
      await tick();
      fixture.destroy();
      goOnline();
      await vi.advanceTimersByTimeAsync(60000);
      expect(host.entryCalls).toBe(1);
    });

    it('runs one entry at a time: online events while one is in flight start no second', async () => {
      await inCall();
      host.entryResult = () => new Promise(() => undefined);
      adapter.failConnection('network');
      await tick();
      for (let i = 0; i < 3; i++) {
        goOffline();
        goOnline();
        await tick(1000);
      }
      expect(host.entryCalls).toBe(2);
    });

    it('waits for a join that is slow to connect before deciding, and lets one that never connects go at the limit', async () => {
      await inCall();
      adapter.holdJoin();
      adapter.failConnection('network');
      await tick();
      expect(adapter.joinRequests.length).toBe(2);
      expect(state()).toBe('reconnecting');
      await tick(30000);
      // No second try while one is connecting.
      expect(host.entryCalls).toBe(2);
      adapter.completeJoin();
      await tick();
      expect(state()).toBe('joined');
      expect(host.events).toEqual(['entered']);
      const leaves = adapter.leaveCount;
      adapter.failConnection('network');
      await tick(MEETING_REJOIN_WITHIN_MS);
      expect(adapter.leaveCount).toBe(leaves + 1);
      expect(state()).toBe('failed');
      expect(buttons()).toEqual(['retry:Rejoin', 'back:Back to session']);
      expect(host.events).toEqual([
        'entered',
        'failed:network',
        'exited:failed',
      ]);
    });

    it('keeps mute and camera as they were, and lets them change while offline', async () => {
      await inCall();
      await press('mic-toggle');
      expect(adapter.micOn()).toBe(false);
      goOffline();
      adapter.failConnection('offline');
      await tick();
      // Shown as chosen, not as the released media.
      expect(q('[data-testid="mic-toggle"]')?.classList).toContain('off');
      expect(q('[data-testid="camera-toggle"]')?.classList).not.toContain(
        'off',
      );
      await press('camera-toggle');
      expect(q('[data-testid="camera-toggle"]')?.classList).toContain('off');
      goOnline();
      await tick();
      expect(adapter.joinRequests[1]).toMatchObject({
        startMicOn: false,
        startCameraOn: false,
      });
    });

    it('applies a mute pressed while a try waits for its entry (review r1 B1)', async () => {
      await inCall();
      let release: (e: IMeetingRoomEntry) => void = () => undefined;
      host.entryResult = () => new Promise((r) => (release = r));
      adapter.failConnection('network');
      await tick();
      expect(host.entryCalls).toBe(2);
      // The try is asking (as during a `checking_devices` wait).
      await press('mic-toggle');
      await press('camera-toggle');
      expect(q('[data-testid="mic-toggle"]')?.classList).toContain('off');
      release({ credential: `${SECRET}2`, roomRef: 'room-1' });
      await tick();
      expect(adapter.joinRequests[1]).toMatchObject({
        startMicOn: false,
        startCameraOn: false,
      });
      expect(state()).toBe('joined');
      expect(adapter.micOn()).toBe(false);
    });

    it('applies a mute pressed while the adapter is joining, once it has joined', async () => {
      await inCall();
      // The adapter's join is still running when the person mutes.
      let release: () => void = () => undefined;
      adapter.joinGate = new Promise<void>((r) => (release = r));
      adapter.failConnection('network');
      await tick();
      expect(adapter.joinRequests[1]).toMatchObject({ startMicOn: true });
      await press('mic-toggle');
      adapter.joinGate = undefined;
      release();
      await tick();
      expect(state()).toBe('joined');
      expect(adapter.micOn()).toBe(false);
      expect(q('[data-testid="mic-toggle"]')?.classList).toContain('off');
    });

    it('ends as the host’s refusal when the host refuses entry meanwhile, asking nothing more (review r1 M2)', async () => {
      await inCall();
      host.entryResult = () => Promise.reject({ reason: 'network' });
      adapter.failConnection('network');
      await tick();
      const asked = host.entryCalls;
      host.refusal.set('This session has closed');
      await tick(60000);
      expect(host.entryCalls).toBe(asked);
      expect(state()).not.toBe('reconnecting');
      expect(spoken()).toBe('This session has closed');
      expect(q('[data-testid="rejoining"]')).toBeNull();
    });

    it('holds the limit hard: a join that never settles is left at the limit, and Rejoin waits for that leave (review r1 M3)', async () => {
      await inCall();
      // A join that does not return (a real adapter's join can hang).
      let release: () => void = () => undefined;
      adapter.joinGate = new Promise<void>((r) => (release = r));
      adapter.failConnection('network');
      await tick();
      expect(host.entryCalls).toBe(2);
      const leaves = adapter.leaveCount;
      await tick(MEETING_REJOIN_WITHIN_MS);
      expect(adapter.leaveCount).toBe(leaves + 1);
      expect(state()).toBe('failed');
      expect(buttons()).toEqual(['retry:Rejoin', 'back:Back to session']);
      expect(host.events).toEqual([
        'entered',
        'failed:network',
        'exited:failed',
      ]);
      // The hung join comes back late: it is dropped, not shown as joined.
      adapter.joinGate = undefined;
      release();
      await tick();
      expect(state()).not.toBe('joined');
      expect(buttons()).toEqual(['retry:Rejoin', 'back:Back to session']);
      expect(host.events).toEqual([
        'entered',
        'failed:network',
        'exited:failed',
      ]);
      await press('entry');
      expect(state()).toBe('joined');
    });

    it('a host refusal while the adapter is joining leaves that join and shows the refusal (review r2 M1)', async () => {
      await inCall();
      let release: () => void = () => undefined;
      adapter.joinGate = new Promise<void>((r) => (release = r));
      adapter.failConnection('network');
      await tick();
      expect(adapter.connection().status).toBe('joining');
      const leaves = adapter.leaveCount;
      host.refusal.set('This session has closed');
      await tick();
      expect(adapter.leaveCount).toBe(leaves + 1);
      expect(spoken()).toBe('This session has closed');
      expect(q('[data-testid="rejoining"]')).toBeNull();
      adapter.joinGate = undefined;
      release();
      await tick();
      expect(state()).not.toBe('joined');
      expect(host.events).toEqual(['entered', 'exited:ended']);
    });

    it('a try cut off at the limit never touches the next entry: Cancel still cancels, and its late join leaves nothing (review r2 M2)', async () => {
      await inCall();
      let release: () => void = () => undefined;
      adapter.joinGate = new Promise<void>((r) => (release = r));
      adapter.failConnection('network');
      await tick();
      await tick(MEETING_REJOIN_WITHIN_MS);
      expect(buttons()).toEqual(['retry:Rejoin', 'back:Back to session']);
      // Rejoin asks for an entry; Cancel cancels it (not an Exit of a call).
      host.entryResult = () => new Promise(() => undefined);
      await press('entry');
      expect(host.entryCalls).toBe(3);
      await press('cancel');
      expect(host.lastSignal?.aborted).toBe(true);
      expect(state()).not.toBe('joined');
      // The old join returns late: nothing joins, nothing is left twice.
      adapter.joinGate = undefined;
      release();
      await tick();
      expect(state()).not.toBe('joined');
    });

    it('a Rejoin press after the room gave up comes back muted when the person muted (review r2 m7)', async () => {
      await inCall();
      goOffline();
      adapter.failConnection('offline');
      await tick();
      await press('mic-toggle');
      await tick(MEETING_REJOIN_WITHIN_MS);
      expect(buttons()).toEqual(['retry:Rejoin', 'back:Back to session']);
      goOnline();
      await press('entry');
      expect(state()).toBe('joined');
      expect(adapter.joinRequests.at(-1)).toMatchObject({ startMicOn: false });
    });

    it('counts a frozen tab against the limit: a call lost while the lid was closed for 10 min is not re-entered (coordinator m3)', async () => {
      await inCall();
      await tick(6000);
      // The lid closes: no timer runs, the wall clock moves on.
      vi.setSystemTime(Date.now() + 10 * 60000);
      adapter.failConnection('network');
      await tick();
      expect(host.entryCalls).toBe(1);
      expect(state()).toBe('failed');
      expect(buttons()).toEqual(['retry:Rejoin', 'back:Back to session']);
    });

    it('a hidden tab whose timers run once a minute keeps the whole 3 min (coordinator re-review m2)', async () => {
      await inCall();
      await tick(6000);
      // Chrome's intensive throttling: the heartbeat is a minute old.
      vi.setSystemTime(Date.now() + 60000);
      goOffline();
      adapter.failConnection('offline');
      await tick(MEETING_REJOIN_WITHIN_MS - 10000);
      expect(state()).toBe('reconnecting');
      await tick(11000);
      expect(state()).toBe('failed');
    });

    it('at the limit shows the offline ending at once, even while the cut-off join is still leaving (coordinator m4)', async () => {
      await inCall();
      adapter.joinGate = new Promise<void>(() => undefined);
      adapter.failConnection('network');
      await tick();
      expect(adapter.connection().status).toBe('joining');
      // A leave that takes its time (Daily allows up to 5 s).
      vi.spyOn(adapter, 'leave').mockImplementation(
        () => new Promise<void>(() => undefined),
      );
      await tick(MEETING_REJOIN_WITHIN_MS);
      expect(adapter.connection().status).toBe('joining');
      expect(state()).toBe('failed');
      expect(buttons()).toEqual(['retry:Rejoin', 'back:Back to session']);
    });

    describe('with the entry flow (room_enter)', () => {
      let sends: string[];
      let inFlight: number;
      let most: number;
      const flowWith = (answers: IMeetingRoomEnterResponse[]) => {
        sends = [];
        inFlight = 0;
        most = 0;
        const flow = new MeetingEntryFlow({
          labels: MEETING_ENTRY_LABELS_EN,
          random: () => 0.5,
          maxDevices: 2,
          send: async (body) => {
            sends.push(body.requestID);
            inFlight++;
            most = Math.max(most, inFlight);
            await Promise.resolve();
            inFlight--;
            return (
              answers.shift() ?? {
                outcome: 'admitted',
                token: `T${sends.length}`,
                roomURL: 'https://example.daily.co/r',
              }
            );
          },
        });
        host.timeoutMs.set(flow.entryTimeoutMs);
        host.entryResult = (signal) => flow.request(signal);
        fixture.detectChanges();
        return flow;
      };
      const admitted: IMeetingRoomEnterResponse = {
        outcome: 'admitted',
        token: 'T',
        roomURL: 'https://example.daily.co/r',
      };

      it("composes: an immediate rejoin gets checking_devices (the departed slot not yet freed), the flow's own wait retries, one entry at a time, and it gets in", async () => {
        flowWith([
          admitted,
          {
            outcome: 'refused',
            reason: 'checking_devices',
            class: 'retry',
            retryAfter: 20,
          },
          {
            outcome: 'refused',
            reason: 'checking_devices',
            class: 'retry',
            retryAfter: 20,
          },
        ]);
        await inCall();
        adapter.failConnection('network');
        await tick();
        expect(sends.length).toBe(2);
        await tick(22000);
        expect(sends.length).toBe(3);
        expect(state()).toBe('reconnecting');
        await tick(22000);
        expect(sends.length).toBe(4);
        expect(state()).toBe('joined');
        // The room started one entry; the flow asked again inside it.
        expect(host.entryCalls).toBe(2);
        expect(most).toBe(1);
        expect(new Set(sends).size).toBe(4);
        expect(host.events).toEqual(['entered']);
      });

      it('too many devices on the way back: the normal ending (Back first, Try again), no more tries', async () => {
        flowWith([
          admitted,
          { outcome: 'refused', reason: 'too_many_devices', class: 'policy' },
        ]);
        await inCall();
        adapter.failConnection('network');
        await tick();
        expect(state()).toBe('failed');
        expect(spoken()).toBe(
          "You're already in this call on 2 devices. Leave the call on one of them to join here.",
        );
        expect(buttons()).toEqual(['back:Back to session', 'retry:Try again']);
        await tick(MEETING_REJOIN_WITHIN_MS);
        expect(sends.length).toBe(2);
        expect(host.events).toEqual([
          'entered',
          'failed:entry-refused',
          'exited:failed',
        ]);
      });

      it('the session closed meanwhile: its own ending, only Back, no more tries', async () => {
        flowWith([
          admitted,
          { outcome: 'refused', reason: 'ended', class: 'policy' },
        ]);
        await inCall();
        goOffline();
        adapter.failConnection('offline');
        await tick(30000);
        expect(sends.length).toBe(1);
        goOnline();
        await tick();
        expect(spoken()).toBe('This session has ended.');
        expect(buttons()).toEqual(['back:Back to session']);
        await tick(MEETING_REJOIN_WITHIN_MS);
        expect(sends.length).toBe(2);
      });

      it("the flow's own limit ends it as the flow's service refusal, not another loop", async () => {
        const waits: IMeetingRoomEnterResponse[] = Array.from(
          { length: 60 },
          () => ({
            outcome: 'refused',
            reason: 'checking_devices',
            class: 'retry',
            retryAfter: 5,
          }),
        );
        flowWith([admitted, ...waits]);
        await inCall();
        adapter.failConnection('network');
        for (let i = 0; i < 30; i++) await tick(6000);
        expect(state()).toBe('failed');
        expect(spoken()).toBe("We couldn't check your entry.");
        const asked = sends.length;
        await tick(MEETING_REJOIN_WITHIN_MS);
        expect(sends.length).toBe(asked);
        expect(host.entryCalls).toBe(2);
      });

      describe('every control that sets the microphone or camera is recorded as the person’s choice (coordinator M1b, privacy)', () => {
        const lastJoin = () => adapter.joinRequests.at(-1);
        const joinWithoutCamera = async (
          why: 'permission-denied-camera' | 'no-camera' | 'timeout',
        ) => {
          adapter.failNextPreviewWith(why);
          await press('preview-toggle');
          await tick();
          await press('audio-only');
          expect(state()).toBe('joined');
          expect(lastJoin()).toMatchObject({ startCameraOn: false });
        };
        const tooManyDevices = () =>
          flowWith([
            admitted,
            { outcome: 'refused', reason: 'too_many_devices', class: 'policy' },
          ]);

        it('Join without camera, then Try again after too_many_devices: the camera stays off', async () => {
          tooManyDevices();
          await joinWithoutCamera('permission-denied-camera');
          adapter.failConnection('network');
          await tick();
          expect(buttons()).toEqual([
            'back:Back to session',
            'retry:Try again',
          ]);
          await press('entry');
          expect(state()).toBe('joined');
          expect(lastJoin()).toMatchObject({ startCameraOn: false });
        });

        it('Join without camera, then Rejoin after the limit: the camera stays off', async () => {
          await joinWithoutCamera('permission-denied-camera');
          goOffline();
          adapter.failConnection('offline');
          await tick(MEETING_REJOIN_WITHIN_MS);
          expect(buttons()).toEqual(['retry:Rejoin', 'back:Back to session']);
          goOnline();
          await press('entry');
          expect(state()).toBe('joined');
          expect(lastJoin()).toMatchObject({ startCameraOn: false });
        });

        // The room's controls that decide the microphone or camera (README,
        // "Microphone and camera"): each one goes through the one recorder.
        const CONTROLS: readonly {
          readonly name: string;
          readonly enter: () => Promise<void>;
          readonly act: () => Promise<void> | void;
          readonly expected: { startMicOn?: false; startCameraOn?: false };
        }[] = [
          {
            name: 'in-call Mute',
            enter: () => press('entry'),
            act: () => press('mic-toggle'),
            expected: { startMicOn: false },
          },
          {
            name: 'in-call Stop video',
            enter: () => press('entry'),
            act: () => press('camera-toggle'),
            expected: { startCameraOn: false },
          },
          {
            name: 'Join without camera, after the camera was denied',
            enter: () => joinWithoutCamera('permission-denied-camera'),
            act: () => undefined,
            expected: { startCameraOn: false },
          },
          {
            name: 'Join without camera, no camera found',
            enter: () => joinWithoutCamera('no-camera'),
            act: () => undefined,
            expected: { startCameraOn: false },
          },
          {
            name: 'Join without camera, the camera did not start in time',
            enter: () => joinWithoutCamera('timeout'),
            act: () => undefined,
            expected: { startCameraOn: false },
          },
          {
            name: 'the provider’s own Mute (drawsOwnControls)',
            enter: async () => {
              adapter.drawsOwnControls = true;
              await press('entry');
            },
            act: async () => {
              adapter.setMicOn(false);
              await tick();
            },
            expected: { startMicOn: false },
          },
          {
            name: 'the provider’s own Stop video (drawsOwnControls)',
            enter: async () => {
              adapter.drawsOwnControls = true;
              await press('entry');
            },
            act: async () => {
              adapter.setCameraOn(false);
              await tick();
            },
            expected: { startCameraOn: false },
          },
        ];
        const ENDINGS: readonly {
          readonly name: string;
          readonly end: () => Promise<void>;
        }[] = [
          {
            name: 'Try again after too_many_devices',
            end: async () => {
              adapter.failConnection('network');
              await tick();
              expect(buttons()).toContain('retry:Try again');
              await press('entry');
            },
          },
          {
            name: 'Try again after a second expired entry',
            end: async () => {
              host.entryResult = () =>
                Promise.reject({ reason: 'entry-expired' });
              adapter.failConnection('network');
              await tick();
              expect(state()).toBe('failed');
              host.entryResult = async () => ({
                credential: `${SECRET}3`,
                roomRef: 'room-1',
              });
              await press('entry');
            },
          },
          {
            name: 'Rejoin after the limit',
            end: async () => {
              goOffline();
              adapter.failConnection('offline');
              await tick(MEETING_REJOIN_WITHIN_MS);
              goOnline();
              await press('entry');
            },
          },
          {
            name: 'the automatic rejoin',
            end: async () => {
              adapter.failConnection('network');
              await tick();
            },
          },
        ];
        for (const control of CONTROLS) {
          for (const ending of ENDINGS) {
            it(`${control.name}, then ${ending.name}`, async () => {
              if (ending.name.includes('too_many_devices')) tooManyDevices();
              await control.enter();
              await control.act();
              await ending.end();
              expect(state()).toBe('joined');
              expect(adapter.joinRequests.length).toBeGreaterThan(1);
              expect(lastJoin()).toMatchObject(control.expected);
            });
          }
        }

        it('while a pressed Try again joins, the buttons show what the entry starts with, not the ended call (coordinator m1)', async () => {
          tooManyDevices();
          await press('entry');
          adapter.failConnection('network');
          // Daily's afterCall() leaves its tracks off once the call is gone.
          adapter.setMicOn(false);
          adapter.setCameraOn(false);
          await tick();
          expect(buttons()).toContain('retry:Try again');
          adapter.joinGate = new Promise<void>(() => undefined);
          await press('entry');
          expect(adapter.connection().status).toBe('joining');
          expect(lastJoin()).toMatchObject({
            startMicOn: true,
            startCameraOn: true,
          });
          expect(words('mic-toggle')).toBe('Mute');
          expect(words('camera-toggle')).toBe('Stop video');
        });
      });

      describe('the person’s mute and video-off are kept for every later entry (coordinator M1, privacy)', () => {
        const muteBoth = async () => {
          await press('mic-toggle');
          await press('camera-toggle');
          expect(adapter.micOn()).toBe(false);
          expect(adapter.cameraOn()).toBe(false);
        };
        const lastJoin = () => adapter.joinRequests.at(-1);

        it('Try again after too_many_devices on the way back', async () => {
          flowWith([
            admitted,
            { outcome: 'refused', reason: 'too_many_devices', class: 'policy' },
          ]);
          await inCall();
          await muteBoth();
          adapter.failConnection('network');
          await tick();
          expect(buttons()).toEqual([
            'back:Back to session',
            'retry:Try again',
          ]);
          await press('entry');
          expect(state()).toBe('joined');
          expect(lastJoin()).toMatchObject({
            startMicOn: false,
            startCameraOn: false,
          });
        });

        it('Try again after the entry flow gave up', async () => {
          const waits: IMeetingRoomEnterResponse[] = Array.from(
            { length: 60 },
            () => ({
              outcome: 'refused',
              reason: 'checking_devices',
              class: 'retry',
              retryAfter: 5,
            }),
          );
          flowWith([admitted, ...waits]);
          await inCall();
          await muteBoth();
          adapter.failConnection('network');
          for (let i = 0; i < 30; i++) await tick(6000);
          expect(spoken()).toBe("We couldn't check your entry.");
          // The server admits again.
          host.entryResult = async () => ({
            credential: `${SECRET}3`,
            roomRef: 'room-1',
          });
          await press('entry');
          expect(state()).toBe('joined');
          expect(lastJoin()).toMatchObject({
            startMicOn: false,
            startCameraOn: false,
          });
        });

        it('Try again after a second expired entry', async () => {
          await inCall();
          await muteBoth();
          host.entryResult = () => Promise.reject({ reason: 'entry-expired' });
          adapter.failConnection('network');
          await tick();
          expect(state()).toBe('failed');
          host.entryResult = async () => ({
            credential: `${SECRET}3`,
            roomRef: 'room-1',
          });
          await press('entry');
          expect(state()).toBe('joined');
          expect(lastJoin()).toMatchObject({
            startMicOn: false,
            startCameraOn: false,
          });
        });

        it('Rejoin after the room gave up at the limit', async () => {
          await inCall();
          await muteBoth();
          goOffline();
          adapter.failConnection('offline');
          await tick(MEETING_REJOIN_WITHIN_MS);
          expect(buttons()).toEqual(['retry:Rejoin', 'back:Back to session']);
          goOnline();
          await press('entry');
          expect(state()).toBe('joined');
          expect(lastJoin()).toMatchObject({
            startMicOn: false,
            startCameraOn: false,
          });
        });

        it('but a change the person made back is theirs: unmuted again, it starts unmuted', async () => {
          flowWith([
            admitted,
            { outcome: 'refused', reason: 'too_many_devices', class: 'policy' },
          ]);
          await inCall();
          await press('mic-toggle');
          await press('mic-toggle');
          expect(adapter.micOn()).toBe(true);
          adapter.failConnection('network');
          await tick();
          await press('entry');
          expect(lastJoin()).toMatchObject({ startMicOn: true });
        });
      });
    });
  });

  describe('Exit while joining', () => {
    it('emits cancelled, not exited, and shows the invitation again', async () => {
      adapter.holdJoin();
      await enter();
      expect(adapter.connection().status).toBe('joining');
      await click('exit');
      await settle();
      expect(host.events).toEqual(['cancelled:joining']);
      expect(view()).toBe('invite');
      expect(q('[data-testid="entry"]')?.textContent?.trim()).toBe('Start');
      expect(adapter.leaveCount).toBe(1);
    });

    it('still emits exited for a call that was joined', async () => {
      await enter();
      await click('exit');
      expect(host.events).toEqual(['entered', 'exited:user']);
    });
  });

  describe('stage height', () => {
    it('measures its own top offset on resize when the host sets none', async () => {
      vi.useFakeTimers();
      const room = el.querySelector('sneat-meeting-room') as HTMLElement;
      room.getBoundingClientRect = () => ({ top: 72 }) as DOMRect;
      window.dispatchEvent(new Event('resize'));
      await vi.advanceTimersByTimeAsync(20);
      fixture.detectChanges();
      expect(room.style.getPropertyValue('--smr-auto-offset')).toBe('72px');
    });

    it('uses the offset the host sets instead of measuring', async () => {
      vi.useFakeTimers();
      const room = el.querySelector('sneat-meeting-room') as HTMLElement;
      room.style.setProperty('--smr-viewport-offset', '56px');
      room.getBoundingClientRect = () => ({ top: 300 }) as DOMRect;
      window.dispatchEvent(new Event('resize'));
      await vi.advanceTimersByTimeAsync(20);
      fixture.detectChanges();
      expect(room.style.getPropertyValue('--smr-auto-offset')).not.toBe(
        '300px',
      );
    });
  });

  describe('people strip overflow', () => {
    /**
     * Lay every strip out as a 400 px row of 140 px chips, 150 px apart, by
     * layout position (what a running slide's transform does not change).
     */
    const proto = HTMLElement.prototype;
    const props = ['offsetLeft', 'offsetWidth', 'clientWidth'] as const;
    let saved: (PropertyDescriptor | undefined)[] = [];
    const layOut = () => {
      saved = props.map((p) => Object.getOwnPropertyDescriptor(proto, p));
      const index = (e: HTMLElement) =>
        Array.from(e.parentElement?.children ?? []).indexOf(e);
      Object.defineProperty(proto, 'offsetLeft', {
        configurable: true,
        get(this: HTMLElement) {
          return this.tagName === 'LI' ? index(this) * 150 : 0;
        },
      });
      Object.defineProperty(proto, 'offsetWidth', {
        configurable: true,
        get(this: HTMLElement) {
          return this.tagName === 'LI' ? 140 : 0;
        },
      });
      Object.defineProperty(proto, 'clientWidth', {
        configurable: true,
        get(this: HTMLElement) {
          return this.tagName === 'UL' ? 400 : 0;
        },
      });
    };
    afterEach(() => {
      props.forEach((p, i) => {
        const d = saved[i];
        if (d) Object.defineProperty(proto, p, d);
        else delete (proto as unknown as Record<string, unknown>)[p];
      });
      saved = [];
    });
    const fiveInRoom = async () => {
      adapter.remoteParticipants = ['ann', 'bob', 'cy', 'dee'].map((a) =>
        remote(a),
      );
      await enter();
      layOut();
      // A new speaker re-renders the strip, which measures itself again.
      adapter.speak('bob');
      fixture.detectChanges();
      await settle();
    };

    it('shows +N for the people out of view, named for the whole list', async () => {
      await fiveInRoom();
      const more = q('[data-testid="people-more"]');
      // Chips at 0, 150, 300, 450 and 600 px, 140 px wide, in a 400 px
      // strip: the third is shown (its middle is in view), two are not.
      expect(more?.textContent?.trim()).toBe('+2');
      expect(more?.getAttribute('aria-label')).toBe('Show all 5 people');
      expect(more?.getAttribute('aria-expanded')).toBe('false');
    });

    it('fades only the edge there is more to scroll to', async () => {
      await fiveInRoom();
      const ul = q('sneat-meeting-room-people ul') as HTMLElement;
      const size = { scrollWidth: 750, clientWidth: 400, scrollLeft: 0 };
      for (const [k, v] of Object.entries(size)) {
        Object.defineProperty(ul, k, {
          configurable: true,
          writable: true,
          value: v,
        });
      }
      ul.dispatchEvent(new Event('scroll'));
      fixture.detectChanges();
      expect([...ul.classList]).toEqual(['fade-end']);
      ul.scrollLeft = 350;
      ul.dispatchEvent(new Event('scroll'));
      fixture.detectChanges();
      expect([...ul.classList]).toEqual(['fade-start']);
      ul.scrollLeft = 120;
      ul.dispatchEvent(new Event('scroll'));
      fixture.detectChanges();
      expect([...ul.classList].sort()).toEqual(['fade-end', 'fade-start']);
    });

    it('opens everyone as a list over the stage, focused, and closes it with Escape', async () => {
      document.body.appendChild(el);
      await fiveInRoom();
      const more = q<HTMLButtonElement>('[data-testid="people-more"]');
      more?.click();
      await settle();
      const roster = q('.stage [data-testid="roster"]');
      expect(roster?.getAttribute('role')).toBe('group');
      expect(roster?.id).toBe(more?.getAttribute('aria-controls'));
      expect(more?.getAttribute('aria-expanded')).toBe('true');
      const names = Array.from(roster?.querySelectorAll('li button') ?? []).map(
        (b) => b.getAttribute('aria-label'),
      );
      expect(names).toEqual(['You', 'ANN', 'BOB, speaking', 'CY', 'DEE']);
      expect(document.activeElement).toBe(roster?.querySelector('li button'));
      (roster?.querySelectorAll('li button')[3] as HTMLElement).click();
      fixture.detectChanges();
      expect(adapter.focusedAlias).toBe('cy');
      roster?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
      await settle();
      expect(q('[data-testid="roster"]')).toBeNull();
      expect(document.activeElement).toBe(q('[data-testid="people-more"]'));
      el.remove();
    });

    it('closes the list on a tap outside it', async () => {
      await fiveInRoom();
      await click('people-more');
      expect(q('[data-testid="roster"]')).not.toBeNull();
      q('[data-testid="roster"] li button')?.dispatchEvent(
        new Event('pointerdown', { bubbles: true }),
      );
      fixture.detectChanges();
      expect(q('[data-testid="roster"]')).not.toBeNull();
      document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      fixture.detectChanges();
      expect(q('[data-testid="roster"]')).toBeNull();
    });

    it('shows no chip when everyone fits', async () => {
      adapter.remoteParticipants = [remote('ann')];
      await enter();
      layOut();
      adapter.speak('ann');
      await settle();
      expect(q('[data-testid="people-more"]')).toBeNull();
    });

    it('counts again when someone joins, even though the strip keeps its size', async () => {
      adapter.remoteParticipants = [remote('ann'), remote('bob')];
      layOut();
      await enter();
      await settle();
      // Middles at 70, 220 and 370 px: all in view.
      expect(q('[data-testid="people-more"]')).toBeNull();
      adapter.addRemote(remote('cy'));
      await settle();
      expect(q('[data-testid="people-more"]')?.textContent?.trim()).toBe('+1');
      adapter.addRemote(remote('dee'));
      await settle();
      expect(q('[data-testid="people-more"]')?.textContent?.trim()).toBe('+2');
    });

    it('gives focus to the first person when the chip is gone on Escape', async () => {
      document.body.appendChild(el);
      await fiveInRoom();
      await click('people-more');
      // Three leave: everyone fits, the chip goes.
      adapter.setParticipants(
        adapter
          .participants()
          .filter((p) => ['local', 'ann'].includes(p.alias)),
      );
      await settle();
      expect(q('[data-testid="people-more"]')).toBeNull();
      q('[data-testid="roster"]')?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
      await settle();
      expect(document.activeElement).toBe(
        q('sneat-meeting-room-people li button'),
      );
      el.remove();
    });

    it('fades the foot of the full list while there is more below', async () => {
      await fiveInRoom();
      await click('people-more');
      const roster = q('[data-testid="roster"]') as HTMLElement;
      const list = roster.querySelector(
        'sneat-meeting-room-people',
      ) as HTMLElement;
      const size = { scrollHeight: 400, clientHeight: 200, scrollTop: 0 };
      for (const [k, v] of Object.entries(size)) {
        Object.defineProperty(list, k, {
          configurable: true,
          writable: true,
          value: v,
        });
      }
      list.dispatchEvent(new Event('scroll'));
      fixture.detectChanges();
      expect(roster.classList.contains('more-below')).toBe(true);
      list.scrollTop = 200;
      list.dispatchEvent(new Event('scroll'));
      fixture.detectChanges();
      expect(roster.classList.contains('more-below')).toBe(false);
    });
  });

  describe('view only', () => {
    it('shows no camera check, joins with both off and says so', async () => {
      host.viewOnly.set(true);
      await settle();
      expect(q('[data-testid="preview-toggle"]')).toBeNull();
      await enter();
      expect(adapter.previewCount).toBe(0);
      expect(adapter.joinRequests[0]).toMatchObject({
        startCameraOn: false,
        startMicOn: false,
        viewOnly: true,
      });
    });

    it('keeps only Exit in the call, however the host defaults are set', async () => {
      adapter.setDevices({
        cameras: [
          { id: 'c1', label: 'One' },
          { id: 'c2', label: 'Two' },
        ],
        microphones: [],
        speakers: [],
        selectedCameraId: 'c1',
      });
      host.viewOnly.set(true);
      host.startCameraOn.set(true);
      await enter();
      adapter.setParticipants([remote('a')]);
      await settle();
      expect(view()).toBe('call');
      expect(q('[data-testid="mic-toggle"]')).toBeNull();
      expect(q('[data-testid="camera-toggle"]')).toBeNull();
      expect(q('[data-testid="settings"]')).toBeNull();
      expect(q('[data-testid="exit"]')).not.toBeNull();
      // The same devices, not a viewer: Settings is there.
      host.viewOnly.set(false);
      await settle();
      expect(q('[data-testid="settings"]')).not.toBeNull();
    });

    it('stops a camera check opened before the role was known', async () => {
      await click('preview-toggle');
      await settle();
      expect(adapter.previewActive).toBe(true);
      host.viewOnly.set(true);
      await settle();
      expect(adapter.previewActive).toBe(false);
      expect(q('[data-testid="preview"]')).toBeNull();
      expect(q('[data-testid="preview-toggle"]')).toBeNull();
    });

    it('stays a viewer when the flag flips while the join is in flight', async () => {
      host.viewOnly.set(true);
      await settle();
      adapter.holdJoin();
      await click('entry');
      host.viewOnly.set(false);
      adapter.completeJoin();
      await settle();
      expect(adapter.micOn()).toBe(false);
      expect(adapter.cameraOn()).toBe(false);
    });

    it('keeps controls hidden and presses unrecorded when the flag flips off mid-call', async () => {
      adapter.setDevices({
        cameras: [
          { id: 'c1', label: 'One' },
          { id: 'c2', label: 'Two' },
        ],
        microphones: [],
        speakers: [],
      });
      host.viewOnly.set(true);
      await settle();
      await enter();
      host.viewOnly.set(false);
      await settle();
      expect(q('[data-testid="mic-toggle"]')).toBeNull();
      expect(q('[data-testid="camera-toggle"]')).toBeNull();
      expect(q('[data-testid="settings"]')).toBeNull();
    });

    it('is the usual room when off: camera check, controls, no viewOnly flag', async () => {
      await settle();
      expect(q('[data-testid="preview-toggle"]')).not.toBeNull();
      await enter();
      expect(q('[data-testid="mic-toggle"]')).not.toBeNull();
      expect(q('[data-testid="camera-toggle"]')).not.toBeNull();
      expect('viewOnly' in adapter.joinRequests[0]).toBe(false);
    });
  });

  describe('camera check before joining', () => {
    it('never asks for the camera until Check camera is pressed', async () => {
      // The plain "Check camera" (setupCheck off); the check: meeting-room-check.spec.ts.
      host.setupCheck.set(false);
      fixture.detectChanges();
      await settle();
      expect(adapter.previewCount).toBe(0);
      const check = q('[data-testid="preview-toggle"]');
      expect(check?.textContent?.trim()).toBe('Check camera');
      expect(check?.getAttribute('aria-expanded')).toBe('false');
      expect(q('[data-testid="preview"]')).toBeNull();
      await click('preview-toggle');
      await settle();
      expect(adapter.previewCount).toBe(1);
      expect(adapter.previewActive).toBe(true);
      const box = q('[data-testid="preview"]');
      expect(box?.querySelector('[data-fake-preview]')).not.toBeNull();
      expect(q('[data-testid="preview-waiting"]')).toBeNull();
      // The picture comes first, above the sentence and the buttons.
      const invite = q('[data-testid="invite"]') as HTMLElement;
      expect(invite.firstElementChild).toBe(box?.parentElement);
      expect(q('[data-testid="preview-toggle"]')?.textContent?.trim()).toBe(
        'Hide preview',
      );
      await click('preview-toggle');
      expect(adapter.previewActive).toBe(false);
      expect(q('[data-testid="preview"]')).toBeNull();
    });

    it('lets go of the preview camera when Join is pressed', async () => {
      await click('preview-toggle');
      await settle();
      expect(adapter.previewActive).toBe(true);
      await enter();
      expect(adapter.previewActive).toBe(false);
      expect(view()).toBe('call');
    });

    it('lets go of the preview camera when the room goes away', async () => {
      await click('preview-toggle');
      await settle();
      fixture.destroy();
      expect(adapter.previewActive).toBe(false);
    });

    it('says why the preview could not start', async () => {
      adapter.failNextPreviewWith('permission-denied-camera');
      await click('preview-toggle');
      await settle();
      await settle();
      const text = 'Camera blocked. Allow it in your browser settings.';
      expect(q('[data-testid="preview-problem"]')?.textContent?.trim()).toBe(
        text,
      );
      expect(q('[data-testid="live"]')?.textContent).toContain(text);
      expect(q('[data-testid="preview"]')).toBeNull();
    });

    it('offers no camera check when the adapter has none', async () => {
      TestBed.resetTestingModule();
      adapter = new FakeMeetingMediaAdapter();
      (adapter as { preview?: unknown }).preview = undefined;
      setup([
        { provide: MEETING_MEDIA_ADAPTER_FACTORY, useValue: () => adapter },
      ]);
      await settle();
      expect(q('[data-testid="entry"]')).not.toBeNull();
      expect(q('[data-testid="preview-toggle"]')).toBeNull();
    });
  });

  describe('small touches', () => {
    it('rings whoever speaks, unless the ring is turned off', async () => {
      adapter.remoteParticipants = [remote('ann')];
      await enter();
      expect(q('sneat-meeting-room-people')?.classList.contains('ring')).toBe(
        true,
      );
      host.delight.set({ speakingRing: false });
      fixture.detectChanges();
      expect(q('sneat-meeting-room-people')?.classList.contains('ring')).toBe(
        false,
      );
    });

    it('fades a newcomer into the strip, unless the transition is turned off', async () => {
      const calls: Keyframe[][] = [];
      const proto = HTMLElement.prototype as { animate?: unknown };
      const had = proto.animate;
      proto.animate = function (k: Keyframe[]) {
        calls.push(k);
        return {} as Animation;
      };
      try {
        adapter.remoteParticipants = [remote('ann')];
        await enter();
        adapter.addRemote(remote('bob'));
        await settle();
        expect(calls.length).toBe(1);
        expect(calls[0][0]).toMatchObject({ opacity: 0 });
        host.delight.set({ layoutTransition: false });
        fixture.detectChanges();
        adapter.addRemote(remote('cy'));
        await settle();
        expect(calls.length).toBe(1);
      } finally {
        proto.animate = had;
      }
    });

    it('shows who is there while joining, unless turned off', async () => {
      host.presentCount.set(3);
      host.presentNames.set(['Maria', 'Daniel']);
      adapter.holdJoin();
      await enter();
      expect(q('.stage [data-testid="joining-who"]')?.textContent).toBe(
        'Maria, Daniel and 1 more are here',
      );
      host.delight.set({ joiningPeople: false });
      fixture.detectChanges();
      expect(q('[data-testid="joining-who"]')).toBeNull();
    });

    it('says the connection is unstable only while the adapter says it is poor', async () => {
      adapter.remoteParticipants = [remote('ann')];
      await enter();
      adapter.setConnectionQuality('poor');
      fixture.detectChanges();
      expect(q('[data-testid="status"]')?.textContent?.trim()).toBe(
        'Your connection is unstable',
      );
      expect(live()).toBe('Your connection is unstable');
      adapter.setConnectionQuality('good');
      fixture.detectChanges();
      expect(live()).toBe('Connected · 2 people here');
      host.delight.set({ connectionHint: false });
      adapter.setConnectionQuality('poor');
      fixture.detectChanges();
      expect(live()).toBe('Connected · 2 people here');
    });

    it('pulses the recording pill once each time recording starts, unless turned off', async () => {
      const pill = () => q('[data-testid="recording"]');
      host.recording.set({ state: 'starting' });
      fixture.detectChanges();
      expect(pill()?.classList.contains('pulse')).toBe(false);
      host.recording.set({ state: 'recording' });
      fixture.detectChanges();
      expect(pill()?.classList.contains('pulse')).toBe(true);
      pill()?.dispatchEvent(new Event('animationend'));
      fixture.detectChanges();
      expect(pill()?.classList.contains('pulse')).toBe(false);
      host.recording.set({ state: 'recording' });
      fixture.detectChanges();
      expect(pill()?.classList.contains('pulse')).toBe(false);
      host.delight.set({ recordingPulse: false });
      host.recording.set({ state: 'stopping' });
      fixture.detectChanges();
      host.recording.set({ state: 'recording' });
      fixture.detectChanges();
      expect(pill()?.classList.contains('pulse')).toBe(false);
    });

    it('peeks on Mute when hovered with a mouse, unless the peek is turned off', async () => {
      const had = window.matchMedia;
      window.matchMedia = ((m: string) =>
        ({
          matches: m === '(hover: hover) and (pointer: fine)',
          media: m,
        }) as MediaQueryList) as never;
      try {
        await enter();
        const mic = () => q('[data-testid="mic-toggle"]') as HTMLElement;
        const hover = () => {
          const e = new Event('pointerenter');
          Object.defineProperty(e, 'pointerType', { value: 'mouse' });
          mic().dispatchEvent(e);
          fixture.detectChanges();
        };
        hover();
        expect(mic().classList.contains('peek')).toBe(true);
        mic().querySelector('.flip')?.dispatchEvent(new Event('animationend'));
        fixture.detectChanges();
        expect(mic().classList.contains('peek')).toBe(false);
        host.delight.set({ controlPeek: false });
        fixture.detectChanges();
        hover();
        expect(mic().classList.contains('peek')).toBe(false);
      } finally {
        window.matchMedia = had;
      }
    });
  });
  describe('control labels that fit', () => {
    const de = () =>
      withMeetingLabels(MEETING_ROOM_LABELS_EN, {
        lang: 'de',
        mute: 'Stummschalten',
        unmute: 'Stummschaltung aufheben',
        stopVideo: 'Video beenden',
        startVideo: 'Video starten',
        settings: 'Einstellungen',
        exit: 'Verlassen',
        ...MEETING_ROOM_SHORT_LABELS_DE,
      });
    const parts = (testId: string) => {
      const b = q(`[data-testid="${testId}"]`);
      return {
        full: b?.querySelector('.full:not(.alt)')?.textContent?.trim(),
        short: b?.querySelector('.short')?.textContent?.trim(),
        name: b?.getAttribute('aria-label'),
        // The tooltip sits on the short word: only where it is shown.
        title:
          b?.getAttribute('title') ??
          b?.querySelector('[title]')?.getAttribute('title') ??
          null,
        hasShort: b?.classList.contains('has-short'),
      };
    };
    const twoCameras = () =>
      adapter.setDevices({
        cameras: [
          { id: 'c1', label: 'One' },
          { id: 'c2', label: 'Two' },
        ],
        microphones: [],
        speakers: [],
      });

    it('shows the short word on phones, the full action everywhere else, and never loses either', async () => {
      host.labels.set(de());
      await enter();
      twoCameras();
      await click('mic-toggle');
      expect(parts('mic-toggle')).toEqual({
        full: 'Stummschaltung aufheben',
        short: 'Mikrofon',
        // What is seen can be said: the short word leads the name.
        name: 'Mikrofon, Stummschaltung aufheben',
        title: 'Stummschaltung aufheben',
        hasShort: true,
      });
      expect(parts('camera-toggle').short).toBe('Kamera');
      expect(parts('settings')).toMatchObject({
        full: 'Einstellungen',
        short: 'Geräte',
      });
      // Same word both ways: one label, named by its text.
      expect(parts('exit')).toEqual({
        full: 'Verlassen',
        short: undefined,
        name: null,
        // Its tooltip would only repeat it.
        title: null,
        hasShort: false,
      });
    });

    it('sizes each toggle for the words of both its states, unseen and unnamed', async () => {
      host.labels.set(de());
      await enter();
      const alt = q('[data-testid="mic-toggle"] .alt');
      expect(alt?.textContent?.trim()).toBe('Stummschaltung aufheben');
      expect(alt?.getAttribute('aria-hidden')).toBe('true');
      await click('mic-toggle');
      expect(q('[data-testid="mic-toggle"] .alt')?.textContent?.trim()).toBe(
        'Stummschalten',
      );
      expect(q('[data-testid="exit"] .alt')?.textContent?.trim()).toBe(
        'Leaving…',
      );
    });

    it('names a button by its full action when the short word is part of it', async () => {
      host.labels.set(
        withMeetingLabels(MEETING_ROOM_LABELS_EN, {
          lang: 'ru',
          mute: 'Выключить микрофон',
          ...MEETING_ROOM_SHORT_LABELS_RU,
        }),
      );
      await enter();
      expect(parts('mic-toggle')).toMatchObject({
        full: 'Выключить микрофон',
        short: 'Микрофон',
        name: 'Выключить микрофон',
      });
    });

    it('keeps English as it is: one label per button, the full words, no tooltip repeating them', async () => {
      await enter();
      for (const id of ['mic-toggle', 'camera-toggle', 'exit']) {
        const p = parts(id);
        expect(p.short).toBeUndefined();
        expect(p.name).toBeNull();
        expect(p.title).toBeNull();
      }
      expect(parts('mic-toggle').full).toBe('Mute');
    });

    it('warns in dev mode about a short word over the phone budget', async () => {
      const warn = vi
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);
      try {
        host.labels.set({ ...de(), unmuteShort: 'Mikrofon an!!' });
        fixture.detectChanges();
        await settle();
        expect(warn).toHaveBeenCalledWith(
          expect.stringContaining('unmuteShort: "Mikrofon an!!" (13)'),
        );
        warn.mockClear();
        host.labels.set(de());
        await settle();
        expect(warn).not.toHaveBeenCalledWith(
          expect.stringContaining('phone budget'),
        );
        // No short words at all, and phrases a phone cannot fit: warned too.
        const { muteShort, unmuteShort, ...rest } = de();
        expect([muteShort, unmuteShort]).toEqual(['Mikrofon', 'Mikrofon']);
        host.labels.set(rest);
        await settle();
        expect(warn).toHaveBeenCalledWith(
          expect.stringContaining('mute: "Stummschalten" (13)'),
        );
      } finally {
        warn.mockRestore();
      }
    });

    it('puts the Settings panel right after its button: Settings, pickers, Exit', async () => {
      await enter();
      twoCameras();
      fixture.detectChanges();
      await click('settings');
      const gear = q('[data-testid="settings"]');
      const panel = q('sneat-meeting-room-settings');
      expect(gear?.nextElementSibling).toBe(panel);
      expect(panel?.nextElementSibling).toBe(q('[data-testid="exit"]'));
    });

    it('shows Settings open with its own style, never the "off" fill', async () => {
      await enter();
      twoCameras();
      fixture.detectChanges();
      await click('settings');
      const gear = q('[data-testid="settings"]');
      expect(gear?.classList.contains('open')).toBe(true);
      expect(gear?.classList.contains('off')).toBe(false);
    });
  });

  describe('Cancel and Exit before getting in', () => {
    it('reports the stage the person gave up at', async () => {
      host.entryResult = () => new Promise(() => undefined);
      await click('entry');
      await click('cancel');
      host.entryResult = async () => ({ credential: SECRET });
      adapter.holdJoin();
      await enter();
      await click('exit');
      await settle();
      expect(host.events).toEqual(['cancelled:entry', 'cancelled:joining']);
    });
  });

  describe('camera check, the hard cases', () => {
    it('lets the first preview go when Check, Hide, Check happen in one frame', async () => {
      const toggle = () =>
        q<HTMLButtonElement>('[data-testid="preview-toggle"]')?.click();
      toggle();
      toggle();
      toggle();
      await settle();
      await settle();
      expect(adapter.previewCount).toBe(2);
      expect(adapter.previewAbortReasons.length).toBe(1);
      expect(adapter.previewActive).toBe(true);
      expect(
        q('[data-testid="preview"]')?.querySelectorAll('[data-fake-preview]')
          .length,
      ).toBe(1);
    });

    it('says it is waiting for the camera until the picture shows', async () => {
      const release = adapter.holdNextPreview();
      await click('preview-toggle');
      await settle();
      expect(q('[data-testid="preview-waiting"]')?.textContent?.trim()).toBe(
        'Waiting for the camera…',
      );
      expect(q('[data-testid="live"]')?.textContent).toContain(
        'Waiting for the camera…',
      );
      release();
      await settle();
      await settle();
      expect(q('[data-testid="preview-waiting"]')).toBeNull();
      expect(adapter.previewActive).toBe(true);
    });

    it('stops a preview that never shows when it is hidden, or the room goes away', async () => {
      adapter.holdNextPreview();
      await click('preview-toggle');
      await settle();
      await click('preview-toggle');
      expect(adapter.previewAbortReasons.length).toBe(1);
      expect(q('[data-testid="preview-waiting"]')).toBeNull();
      adapter.holdNextPreview();
      await click('preview-toggle');
      await settle();
      fixture.destroy();
      expect(adapter.previewAbortReasons.length).toBe(2);
    });

    it('gives up on a preview that never shows, and says so', async () => {
      // The plain "Check camera" (setupCheck off); the check: meeting-room-check.spec.ts.
      host.setupCheck.set(false);
      fixture.detectChanges();
      vi.useFakeTimers();
      host.previewTimeoutMs.set(5000);
      fixture.detectChanges();
      adapter.holdNextPreview();
      q('[data-testid="preview-toggle"]')?.click();
      fixture.detectChanges();
      await vi.advanceTimersByTimeAsync(10);
      fixture.detectChanges();
      expect(q('[data-testid="preview-waiting"]')).not.toBeNull();
      await vi.advanceTimersByTimeAsync(5000);
      fixture.detectChanges();
      expect(adapter.previewAbortReasons).toEqual(['timeout']);
      expect(q('[data-testid="preview"]')).toBeNull();
      expect(q('[data-testid="preview-problem"]')?.textContent?.trim()).toBe(
        'The camera did not start.',
      );
      // A late camera may still start: Join stays, as the second way on.
      expect(
        all('sneat-meeting-room-actions button').map((b) => [
          b.getAttribute('data-testid'),
          b.textContent?.trim(),
          b.classList.contains('primary'),
        ]),
      ).toEqual([
        ['audio-only', 'Join without camera', true],
        ['entry', 'Start', false],
        ['preview-toggle', 'Check camera again', false],
      ]);
    });

    it('keeps the pressed way on busy while the entry is asked, never a dead "Join without camera"', async () => {
      adapter.failNextPreviewWith('no-camera');
      await click('preview-toggle');
      await settle();
      await settle();
      let answer: (e: IMeetingRoomEntry) => void = () => undefined;
      host.entryResult = () => new Promise((r) => (answer = r));
      await click('audio-only');
      await settle();
      const buttons = all('sneat-meeting-room-actions button');
      expect(buttons.map((b) => b.getAttribute('data-testid'))).not.toContain(
        'audio-only',
      );
      const busy = buttons.filter(
        (b) => b.getAttribute('aria-busy') === 'true',
      );
      expect(busy.length).toBe(1);
      expect(busy[0].textContent?.trim()).toBe('Join without camera');
      expect(
        buttons.every(
          (b) =>
            b.getAttribute('aria-busy') === 'true' ||
            b.getAttribute('data-testid') === 'cancel' ||
            !b.hasAttribute('disabled'),
        ),
      ).toBe(true);
      answer({ credential: SECRET, roomRef: 'room-1' });
      await settle();
      await settle();
      expect(adapter.joinRequests[0].startCameraOn).toBe(false);
    });

    it('tells the adapter Join was pressed, so it may keep the camera for the call', async () => {
      adapter.keepPreviewForJoin = true;
      await click('preview-toggle');
      await settle();
      await enter();
      expect(adapter.previewAbortReasons).toEqual(['join']);
      expect(adapter.joinReusedPreview).toBe(true);
      expect(adapter.previewActive).toBe(false);
    });

    it('keeps the self-view up while connecting, then hands the camera to the call', async () => {
      adapter.keepPreviewForJoin = true;
      let resolve!: (e: IMeetingRoomEntry) => void;
      host.entryResult = () => new Promise((r) => (resolve = r));
      await click('preview-toggle');
      await settle();
      await click('entry');
      expect(adapter.previewActive).toBe(true);
      expect(adapter.previewAbortReasons).toEqual([]);
      expect(
        q('[data-testid="preview"]')?.querySelector('[data-fake-preview]'),
      ).not.toBeNull();
      resolve({ credential: SECRET });
      await settle();
      expect(adapter.previewAbortReasons).toEqual(['join']);
      expect(adapter.joinReusedPreview).toBe(true);
      await new Promise((r) => setTimeout(r));
      expect(adapter.previewKeptWithoutJoin).toBe(0);
    });

    describe('never leaves the camera on when no call with it follows', () => {
      /** The camera check is on, with an adapter that would keep it for a call. */
      const previewing = async () => {
        adapter.keepPreviewForJoin = true;
        await click('preview-toggle');
        await settle();
        expect(adapter.previewActive).toBe(true);
      };
      const released = async () => {
        expect(adapter.previewAbortReasons).not.toContain('join');
        expect(adapter.previewActive).toBe(false);
        expect(adapter.previewHeldForJoin).toBe(false);
        await new Promise((r) => setTimeout(r));
        expect(adapter.previewKeptWithoutJoin).toBe(0);
      };

      it('when the entry is refused', async () => {
        await previewing();
        host.entryResult = async () => {
          throw new MeetingEntryError('entry-refused', 'Members only.');
        };
        await enter();
        expect(adapter.joinRequests.length).toBe(0);
        await released();
      });

      it('when asking for the entry takes too long', async () => {
        await previewing();
        host.timeoutMs.set(30);
        host.entryResult = () => new Promise(() => undefined);
        fixture.detectChanges();
        await click('entry');
        await new Promise((r) => setTimeout(r, 60));
        await settle();
        expect(q('[data-testid="entry"]')?.textContent?.trim()).toBe(
          'Try again',
        );
        await released();
      });

      it('when the person cancels', async () => {
        await previewing();
        host.entryResult = () => new Promise(() => undefined);
        await click('entry');
        expect(adapter.previewActive).toBe(true);
        await click('cancel');
        await released();
      });

      it('when the host refuses while the entry is on its way', async () => {
        await previewing();
        let resolve!: (e: IMeetingRoomEntry) => void;
        host.entryResult = () => new Promise((r) => (resolve = r));
        await click('entry');
        host.refusal.set('Members only.');
        await settle();
        resolve({ credential: SECRET });
        await settle();
        expect(adapter.joinRequests.length).toBe(0);
        await released();
      });

      it('when the room goes away while the entry is on its way', async () => {
        await previewing();
        host.entryResult = () => new Promise(() => undefined);
        await click('entry');
        fixture.destroy();
        await released();
      });

      it('when the call starts with the camera off', async () => {
        await previewing();
        host.startCameraOn.set(false);
        fixture.detectChanges();
        await enter();
        expect(adapter.joinRequests[0].startCameraOn).toBe(false);
        expect(adapter.joinReusedPreview).toBe(false);
        await released();
      });
    });

    it('lets go of the preview when the host refuses entry meanwhile', async () => {
      await click('preview-toggle');
      await settle();
      expect(adapter.previewActive).toBe(true);
      host.refusal.set('Members only.');
      await settle();
      expect(adapter.previewActive).toBe(false);
    });

    it('offers to join without camera when the check finds it blocked, if audio only is allowed', async () => {
      // The plain "Check camera" (setupCheck off); the check: meeting-room-check.spec.ts.
      host.setupCheck.set(false);
      fixture.detectChanges();
      adapter.failNextPreviewWith('permission-denied-camera');
      await click('preview-toggle');
      await settle();
      await settle();
      const kinds = all('sneat-meeting-room-actions button').map((b) => [
        b.getAttribute('data-testid'),
        b.textContent?.trim(),
        b.classList.contains('primary'),
      ]);
      expect(kinds).toEqual([
        ['audio-only', 'Join without camera', true],
        ['entry', 'Start', false],
        ['preview-toggle', 'Check camera', false],
      ]);
      await click('audio-only');
      await settle();
      expect(adapter.joinRequests[0].startCameraOn).toBe(false);
    });

    it('offers two ways on when there is no camera: without it, or check again', async () => {
      // The plain "Check camera" (setupCheck off); the check: meeting-room-check.spec.ts.
      host.setupCheck.set(false);
      fixture.detectChanges();
      adapter.failNextPreviewWith('no-camera');
      await click('preview-toggle');
      await settle();
      await settle();
      expect(
        all('sneat-meeting-room-actions button').map((b) => [
          b.getAttribute('data-testid'),
          b.textContent?.trim(),
          b.classList.contains('primary'),
        ]),
      ).toEqual([
        ['audio-only', 'Join without camera', true],
        ['preview-toggle', 'Check camera again', false],
      ]);
      await click('preview-toggle');
      await settle();
      expect(adapter.previewCount).toBe(2);
    });

    it('does not offer it when audio only is not allowed', async () => {
      host.allowAudioOnly.set(false);
      adapter.failNextPreviewWith('no-camera');
      await click('preview-toggle');
      await settle();
      await settle();
      expect(q('[data-testid="audio-only"]')).toBeNull();
      expect(q('[data-testid="entry"]')?.classList.contains('primary')).toBe(
        true,
      );
    });
  });

  describe('stage height, later changes', () => {
    class FakeObserver {
      static last: FakeObserver | undefined;
      readonly observed: Element[] = [];
      constructor(readonly callback: () => void) {
        FakeObserver.last = this;
      }
      observe(e: Element) {
        this.observed.push(e);
      }
      disconnect() {
        this.observed.length = 0;
      }
    }
    const withObserver = () => {
      const g = globalThis as { ResizeObserver?: unknown };
      const had = g.ResizeObserver;
      g.ResizeObserver = FakeObserver;
      TestBed.resetTestingModule();
      adapter = new FakeMeetingMediaAdapter();
      setup([
        { provide: MEETING_MEDIA_ADAPTER_FACTORY, useValue: () => adapter },
      ]);
      return () => (g.ResizeObserver = had);
    };

    it('measures again when something above the room changes size', async () => {
      const restore = withObserver();
      try {
        vi.useFakeTimers();
        document.body.appendChild(el);
        fixture.detectChanges();
        const room = el.querySelector('sneat-meeting-room') as HTMLElement;
        const observed = FakeObserver.last?.observed ?? [];
        // Every ancestor up to the page that scrolls.
        expect(observed[0]).toBe(room.parentElement);
        expect(observed).toContain(document.body);
        room.getBoundingClientRect = () => ({ top: 120 }) as DOMRect;
        FakeObserver.last?.callback();
        await vi.advanceTimersByTimeAsync(20);
        fixture.detectChanges();
        expect(room.style.getPropertyValue('--smr-auto-offset')).toBe('120px');
        el.remove();
      } finally {
        restore();
      }
    });

    it('measures again when the call starts', async () => {
      vi.useFakeTimers();
      const room = el.querySelector('sneat-meeting-room') as HTMLElement;
      room.getBoundingClientRect = () => ({ top: 90 }) as DOMRect;
      q('[data-testid="entry"]')?.click();
      await vi.advanceTimersByTimeAsync(0);
      fixture.detectChanges();
      expect(view()).toBe('call');
      await vi.advanceTimersByTimeAsync(20);
      fixture.detectChanges();
      expect(room.style.getPropertyValue('--smr-auto-offset')).toBe('90px');
    });
  });
});
