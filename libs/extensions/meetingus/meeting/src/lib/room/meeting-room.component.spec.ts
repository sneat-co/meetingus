import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FakeMeetingMediaAdapter } from './fake-meeting-media-adapter';
import {
  IMeetingMediaParticipant,
  MEETING_MEDIA_ADAPTER,
  MeetingMediaFailureReason,
} from './meeting-media-adapter';
import {
  IMeetingRoomEntry,
  MeetingRoomComponent,
} from './meeting-room.component';

const SECRET = 'SECRET-ENTRY-TOKEN-123';

@Component({
  imports: [MeetingRoomComponent],
  template: `
    <sneat-meeting-room
      [requestEntry]="requestEntry"
      [presentCount]="presentCount()"
      [opensAt]="opensAt()"
      [now]="now()"
      timeZone="UTC"
      [refusal]="refusal()"
      [testLabel]="testLabel()"
      [recordingLabel]="recordingLabel()"
      [startCameraOn]="startCameraOn()"
      [labels]="labels()"
      (entered)="events.push('entered')"
      (exited)="events.push('exited')"
      (failed)="events.push('failed:' + $event)"
    >
      <p class="agenda">{{ agenda() }}</p>
    </sneat-meeting-room>
  `,
})
class HostComponent {
  readonly presentCount = signal<number | undefined>(0);
  readonly opensAt = signal<string | undefined>(undefined);
  readonly now = signal<Date | undefined>(new Date('2027-03-24T18:40:00Z'));
  readonly refusal = signal<string | undefined>(undefined);
  readonly testLabel = signal<string | undefined>(undefined);
  readonly recordingLabel = signal<string | undefined>(undefined);
  readonly startCameraOn = signal(true);
  readonly labels = signal({});
  readonly agenda = signal('Opening');
  readonly events: string[] = [];
  entryCalls = 0;
  entryResult: () => Promise<IMeetingRoomEntry> = async () => ({
    credential: SECRET,
    roomRef: 'room-1',
  });
  readonly requestEntry = () => {
    this.entryCalls++;
    return this.entryResult();
  };
}

describe('MeetingRoomComponent', () => {
  let adapter: FakeMeetingMediaAdapter;
  let fixture: ComponentFixture<HostComponent>;
  let host: HostComponent;
  let el: HTMLElement;

  beforeEach(() => {
    adapter = new FakeMeetingMediaAdapter();
    TestBed.configureTestingModule({
      providers: [{ provide: MEETING_MEDIA_ADAPTER, useValue: adapter }],
    });
    fixture = TestBed.createComponent(HostComponent);
    host = fixture.componentInstance;
    el = fixture.nativeElement as HTMLElement;
    fixture.detectChanges();
  });
  afterEach(() => TestBed.resetTestingModule());

  const q = <T extends HTMLElement = HTMLElement>(sel: string) =>
    el.querySelector(sel) as T | null;
  const click = async (testId: string) => {
    q(`[data-testid="${testId}"]`)?.click();
    await fixture.whenStable();
    fixture.detectChanges();
  };
  const status = () => q('.status')?.textContent?.trim();
  const enter = async () => {
    await click('entry');
    await fixture.whenStable();
    fixture.detectChanges();
  };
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

  it('shows Start when empty and Join when someone is present', () => {
    expect(q('[data-testid="entry"]')?.textContent?.trim()).toBe('Start');
    host.presentCount.set(2);
    fixture.detectChanges();
    expect(q('[data-testid="entry"]')?.textContent?.trim()).toBe('Join');
    expect(status()).toBe('2 people are here');
  });

  it('goes entry -> joined -> exit with exactly two primary actions', async () => {
    adapter.remoteParticipants = [remote('ann')];
    expect(el.querySelectorAll('button.primary').length).toBe(1);
    await enter();
    expect(host.events).toEqual(['entered']);
    expect(status()).toBe('Connected · 2 people here');
    expect(q('[data-testid="entry"]')).toBeNull();
    expect(el.querySelectorAll('button.primary').length).toBe(1);
    expect(q('[data-testid="exit"]')?.textContent?.trim()).toBe('Exit');
    expect(adapter.joinRequests[0]).toMatchObject({
      credential: SECRET,
      roomRef: 'room-1',
      startCameraOn: true,
      startMicOn: true,
    });
    await click('exit');
    expect(adapter.leaveCount).toBe(1);
    expect(host.events).toEqual(['entered', 'exited']);
    expect(status()).toBe('You left the room');
    expect(q('[data-testid="entry"]')).not.toBeNull();
  });

  it('passes the camera default input through, and audio-only explicitly', async () => {
    host.startCameraOn.set(false);
    fixture.detectChanges();
    await enter();
    expect(adapter.joinRequests[0].startCameraOn).toBe(false);
    expect(q('[data-testid="camera-toggle"]')?.textContent).toContain('off');
  });

  it('toggles microphone and camera while joined', async () => {
    await enter();
    expect(q('[data-testid="mic-toggle"]')?.textContent?.trim()).toBe(
      'Microphone: on',
    );
    await click('mic-toggle');
    expect(adapter.micOn()).toBe(false);
    expect(q('[data-testid="mic-toggle"]')?.textContent?.trim()).toBe(
      'Microphone: off',
    );
    await click('camera-toggle');
    expect(adapter.cameraOn()).toBe(false);
    await click('camera-toggle');
    expect(adapter.cameraOn()).toBe(true);
  });

  it('shows Opens at HH:MM and a disabled button before opening', () => {
    host.opensAt.set('2027-03-24T18:55:00Z');
    fixture.detectChanges();
    const btn = q<HTMLButtonElement>('[data-testid="entry"]');
    expect(btn?.textContent?.trim()).toBe('Opens at 18:55');
    expect(btn?.disabled).toBe(true);
    expect(q('.hint')?.textContent).toBe('in 15 min');
    expect(status()).toBe('Opens at 18:55 · in 15 min');
    // The button and the countdown are what is seen; the status stays for readers.
    expect(q('.status')?.classList.contains('visually-hidden')).toBe(true);
    host.now.set(new Date('2027-03-24T18:55:00Z'));
    fixture.detectChanges();
    expect(q<HTMLButtonElement>('[data-testid="entry"]')?.disabled).toBe(false);
  });

  it('hides entry and shows the host refusal text', () => {
    host.refusal.set("This session isn't available to you");
    fixture.detectChanges();
    expect(q('[data-testid="entry"]')).toBeNull();
    expect(status()).toBe("This session isn't available to you");
    // Said once: the status line carries it, no second copy beside the button.
    expect(q('.hint')).toBeNull();
    expect(q('.status')?.getAttribute('data-tone')).toBe('problem');
    expect(q('.placeholder p')).toBeNull();
  });

  it('moves focus to the next step when the pressed button is replaced', async () => {
    document.body.appendChild(el);
    q('[data-testid="entry"]')?.focus();
    await enter();
    expect(document.activeElement).toBe(q('[data-testid="mic-toggle"]'));
    q('[data-testid="exit"]')?.focus();
    await click('exit');
    await fixture.whenStable();
    fixture.detectChanges();
    expect(document.activeElement).toBe(q('[data-testid="entry"]'));
    el.remove();
  });

  describe('failures', () => {
    const cases: [MeetingMediaFailureReason, string][] = [
      [
        'permission-denied-camera',
        'Camera blocked — allow it in your browser settings, then Try again',
      ],
      [
        'permission-denied-microphone',
        'Microphone blocked — allow it in your browser settings, then Try again',
      ],
      ['no-camera', 'No camera found — join with audio only'],
      ['no-microphone', 'No microphone found — connect one, then Try again'],
      ['room-full', 'This room is full'],
      ['token-rejected', 'Your entry has expired. Try again'],
      ['network', 'Connection problem. Check your network, then Try again'],
    ];
    it.each(cases)('%s', async (reason, message) => {
      adapter.failNextJoinWith(reason);
      await enter();
      expect(status()).toBe(message);
      expect(host.events).toEqual([`failed:${reason}`]);
      expect(q('[data-testid="entry"]')?.textContent?.trim()).toBe('Try again');
      expect(!!q('[data-testid="audio-only"]')).toBe(reason === 'no-camera');
      // Try again works.
      await enter();
      expect(status()).toBe('Connected · you are the only one here');
    });

    it('joins with audio only after "No camera found"', async () => {
      adapter.failNextJoinWith('no-camera');
      await enter();
      await click('audio-only');
      expect(adapter.joinRequests[1].startCameraOn).toBe(false);
      expect(adapter.cameraOn()).toBe(false);
      expect(status()).toContain('Connected');
    });

    it('treats a rejected entry request as a refusal, without joining', async () => {
      host.entryResult = () => Promise.reject(new Error('403'));
      await enter();
      expect(adapter.joinRequests.length).toBe(0);
      expect(status()).toBe("You can't enter right now");
      expect(host.events).toEqual(['failed:entry-refused']);
      host.entryResult = async () => ({ credential: SECRET });
      await enter();
      expect(host.events).toEqual(['failed:entry-refused', 'entered']);
    });

    it('treats an adapter that throws as a network failure', async () => {
      adapter.join = () => Promise.reject(new Error('boom'));
      await enter();
      expect(status()).toBe(
        'Connection problem. Check your network, then Try again',
      );
      expect(host.events).toEqual(['failed:network']);
    });

    it('keeps the adapter failure reason when it both throws and fails', async () => {
      adapter.join = async () => {
        adapter.failConnection('room-full');
        throw new Error('full');
      };
      await enter();
      expect(status()).toBe('This room is full');
    });

    it('ignores a second press while the entry is in flight', async () => {
      let release: (e: IMeetingRoomEntry) => void = () => undefined;
      host.entryResult = () => new Promise((r) => (release = r));
      q('[data-testid="entry"]')?.click();
      fixture.detectChanges();
      expect(q<HTMLButtonElement>('[data-testid="entry"]')?.disabled).toBe(
        true,
      );
      release({ credential: SECRET });
      await fixture.whenStable();
      expect(host.entryCalls).toBe(1);
    });

    it('fails with a connection lost for good while in the room', async () => {
      await enter();
      adapter.failConnection('network');
      fixture.detectChanges();
      expect(status()).toContain('Connection problem');
      expect(host.events).toEqual(['entered', 'failed:network']);
    });
  });

  it('shows joining, then reconnecting, then back without re-emitting entered', async () => {
    adapter.holdJoin();
    await enter();
    expect(status()).toBe('Joining…');
    expect(q('[data-testid="exit"]')).not.toBeNull();
    adapter.completeJoin();
    fixture.detectChanges();
    adapter.dropConnection();
    fixture.detectChanges();
    expect(status()).toBe('Connection lost. Reconnecting…');
    expect(q('[data-testid="exit"]')).not.toBeNull();
    adapter.restoreConnection();
    fixture.detectChanges();
    expect(status()).toContain('Connected');
    expect(host.events).toEqual(['entered']);
  });

  it('reports leaving when the room ends the session', async () => {
    await enter();
    adapter.kick();
    fixture.detectChanges();
    expect(host.events).toEqual(['entered', 'exited']);
    expect(status()).toBe('You left the room');
  });

  describe('media container', () => {
    it('is never re-created when other inputs change', async () => {
      const container = q('[data-testid="room-media"]');
      await enter();
      expect(adapter.lastContainer).toBe(container);
      // The adapter draws into it.
      const frame = document.createElement('div');
      container?.appendChild(frame);
      host.presentCount.set(5);
      host.refusal.set('x');
      host.refusal.set(undefined);
      host.testLabel.set('TEST');
      host.recordingLabel.set('Recording');
      host.opensAt.set('2027-03-24T19:55:00Z');
      host.labels.set({ exit: 'Leave' });
      host.agenda.set('Turn 1');
      fixture.detectChanges();
      adapter.speak('local');
      adapter.addRemote(remote('ann'));
      adapter.dropConnection();
      fixture.detectChanges();
      adapter.restoreConnection();
      fixture.detectChanges();
      await click('exit');
      expect(q('[data-testid="room-media"]')).toBe(container);
      expect(container?.contains(frame)).toBe(true);
    });

    it('is a child of nothing Angular conditionally renders', () => {
      const container = q('[data-testid="room-media"]');
      expect(container?.closest('.stage')).not.toBeNull();
      expect(container?.children.length).toBe(0);
    });
  });

  it('projects agenda content without remounting media', async () => {
    const agenda = q('.agenda');
    expect(q('.aside')?.contains(agenda)).toBe(true);
    await enter();
    host.agenda.set('Turn 2');
    fixture.detectChanges();
    expect(q('.agenda')).toBe(agenda);
    expect(agenda?.textContent).toBe('Turn 2');
  });

  it('labels TEST prominently, and the recording state in words', () => {
    expect(q('.test-label')).toBeNull();
    host.testLabel.set('TEST — no real money');
    host.recordingLabel.set('Recording');
    fixture.detectChanges();
    expect(q('.test-label')?.textContent?.trim()).toBe('TEST — no real money');
    expect(q('.recording')?.textContent?.trim()).toBe('Recording');
  });

  it('keeps one polite live region with no clock in it', () => {
    const live = el.querySelectorAll('[aria-live]');
    expect(live.length).toBe(1);
    expect(live[0].getAttribute('aria-live')).toBe('polite');
    expect(live[0].textContent).not.toMatch(/\d:\d\d:\d\d/);
  });

  describe('people', () => {
    it('shows the speaker large, You in the strip, and pins on press', async () => {
      adapter.remoteParticipants = [remote('ann'), remote('bob')];
      await enter();
      adapter.speak('bob');
      fixture.detectChanges();
      const large = q('.tile.large');
      expect(large?.getAttribute('aria-label')).toBe('BOB, speaking');
      expect(large?.classList).toContain('speaking');
      const strip = Array.from(el.querySelectorAll('.strip .tile')).map((t) =>
        t.getAttribute('aria-label'),
      );
      expect(strip).toEqual(['You', 'ANN']);
      (el.querySelectorAll('.strip .tile')[1] as HTMLElement).click();
      fixture.detectChanges();
      expect(q('.tile.large')?.getAttribute('aria-label')).toBe('ANN');
      expect(adapter.focusedAlias).toBe('ann');
      // Press again to unpin.
      q('.tile.large')?.click();
      fixture.detectChanges();
      expect(adapter.focusedAlias).toBeUndefined();
      expect(q('.tile.large')?.getAttribute('aria-label')).toBe(
        'BOB, speaking',
      );
    });

    it('drops the pin when that person leaves', async () => {
      adapter.remoteParticipants = [remote('ann')];
      await enter();
      (q('.tile.large') as HTMLElement).click();
      fixture.detectChanges();
      expect(adapter.focusedAlias).toBe('ann');
      adapter.setParticipants([
        {
          alias: 'local',
          displayName: 'L',
          isLocal: true,
          audioOn: true,
          videoOn: true,
          isActiveSpeaker: false,
        },
      ]);
      fixture.detectChanges();
      expect(adapter.focusedAlias).toBeUndefined();
      expect(q('.strip')).toBeNull();
    });

    it('works with an adapter that cannot focus a participant', async () => {
      adapter.focusParticipant = undefined;
      adapter.remoteParticipants = [remote('ann')];
      await enter();
      (q('.tile.large') as HTMLElement).click();
      fixture.detectChanges();
      expect(q('.tile.large')?.getAttribute('aria-pressed')).toBe('true');
    });

    it('offers device choice only when there is a choice', async () => {
      await enter();
      expect(q('.devices')).toBeNull();
      adapter.selectDevice('camera', 'cam-1');
      const base = adapter.devices();
      (
        adapter as unknown as { deviceState: { set(v: unknown): void } }
      ).deviceState.set({
        ...base,
        cameras: [...base.cameras, { id: 'cam-2', label: 'Second' }],
        microphones: [...base.microphones, { id: 'mic-2', label: 'M2' }],
        speakers: [...base.speakers, { id: 'spk-2', label: 'S2' }],
      });
      fixture.detectChanges();
      for (const [id, kind, value] of [
        ['camera-select', 'selectedCameraId', 'cam-2'],
        ['microphone-select', 'selectedMicrophoneId', 'mic-2'],
        ['speaker-select', 'selectedSpeakerId', 'spk-2'],
      ] as const) {
        const select = q<HTMLSelectElement>(`[data-testid="${id}"]`);
        if (!select) throw new Error(`missing ${id}`);
        select.value = value;
        select.dispatchEvent(new Event('change'));
        expect(adapter.devices()[kind]).toBe(value);
      }
    });
  });

  describe('credential handling', () => {
    it('goes only to the adapter: not rendered, stored, in the URL or logged', async () => {
      const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map(
        (m) => vi.spyOn(console, m).mockImplementation(() => undefined),
      );
      await enter();
      host.presentCount.set(3);
      adapter.dropConnection();
      fixture.detectChanges();
      adapter.failConnection('network');
      fixture.detectChanges();
      await enter();
      fixture.detectChanges();
      expect(adapter.joinRequests[0].credential).toBe(SECRET);
      expect(document.documentElement.outerHTML).not.toContain(SECRET);
      expect(window.location.href).not.toContain(SECRET);
      expect(JSON.stringify({ ...localStorage })).not.toContain(SECRET);
      expect(JSON.stringify({ ...sessionStorage })).not.toContain(SECRET);
      for (const s of spies) {
        expect(JSON.stringify(s.mock.calls)).not.toContain(SECRET);
        s.mockRestore();
      }
    });

    it('is not kept on the component instance', async () => {
      await enter();
      const room = fixture.debugElement.children[0].componentInstance;
      const dump = (v: unknown, seen = new Set<unknown>()): string => {
        if (typeof v === 'string') return v;
        if (typeof v === 'function') return '';
        if (
          v === null ||
          typeof v !== 'object' ||
          seen.has(v) ||
          v instanceof Node
        )
          return '';
        seen.add(v);
        return Object.keys(v)
          .map((k) => dump((v as Record<string, unknown>)[k], seen))
          .join('|');
      };
      const own = Object.entries(room)
        .filter(
          ([k]) => !['adapter', 'entered', 'exited', 'failed'].includes(k),
        )
        .map(([, v]) => dump(v))
        .join('|');
      expect(own).not.toContain(SECRET);
    });
  });

  it('destroys the adapter with the component', () => {
    fixture.destroy();
    expect(adapter.destroyCount).toBe(1);
  });

  it('exposes the strip mode as a host attribute (wide by default)', () => {
    expect(
      el.querySelector('sneat-meeting-room')?.getAttribute('data-strip'),
    ).toBe('side');
  });
});
