import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FakeMeetingMediaAdapter } from '@sneat/extension-meetingus-ui/testing';
import { MEETING_MEDIA_ADAPTER_FACTORY } from './meeting-media-adapter';
import {
  IMeetingRoomLabels,
  MEETING_ROOM_CHECK_LABELS_DE,
  MEETING_ROOM_CHECK_LABELS_RU,
  MEETING_ROOM_LABELS_EN,
  resolveMeetingLabels,
} from './meeting-room-view';
import { MEETING_CHECK_QUIET_MS } from './meeting-room-check.component';
import { MeetingRoomComponent } from './meeting-room.component';
import { MEETING_TEST_SOUND } from './meeting-test-sound';

// The setup check before joining: "Check your camera and mic" with its why,
// then the preview with the microphone, the switches that are the call's
// own start choice, the live level, the pickers, the test sound and All set.

@Component({
  imports: [MeetingRoomComponent],
  template: `
    <sneat-meeting-room
      [requestEntry]="requestEntry"
      [labels]="labels()"
      [presentCount]="1"
      [opensAt]="opensAt()"
      [now]="now()"
      [startMicOn]="startMicOn()"
      [startCameraOn]="startCameraOn()"
      [setupCheck]="setupCheck()"
    />
  `,
})
class HostComponent {
  readonly labels = signal<IMeetingRoomLabels>(MEETING_ROOM_LABELS_EN);
  readonly opensAt = signal<Date | undefined>(undefined);
  readonly now = signal<Date | undefined>(new Date('2027-03-24T18:40:00Z'));
  readonly startMicOn = signal(true);
  readonly startCameraOn = signal(true);
  readonly setupCheck = signal(true);
  entry: () => Promise<{ credential: string }> = async () => ({
    credential: 'SECRET',
  });
  readonly requestEntry = () => this.entry();
}

describe('MeetingRoomComponent setup check', () => {
  let adapter: FakeMeetingMediaAdapter;
  let fixture: ComponentFixture<HostComponent>;
  let host: HostComponent;
  let el: HTMLElement;
  let sounds: (string | undefined)[];
  let endSound: (() => void) | undefined;

  beforeEach(() => {
    adapter = new FakeMeetingMediaAdapter();
    sounds = [];
    TestBed.configureTestingModule({
      providers: [
        { provide: MEETING_MEDIA_ADAPTER_FACTORY, useValue: () => adapter },
        {
          provide: MEETING_TEST_SOUND,
          useValue: (id: string | undefined) => {
            sounds.push(id);
            return new Promise<void>((r) => (endSound = r));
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

  const q = <T extends HTMLElement = HTMLElement>(sel: string) =>
    el.querySelector(sel) as T | null;
  const t = (id: string) =>
    q(`[data-testid="${id}"]`)?.textContent?.replace(/\s+/g, ' ').trim();
  const settle = async () => {
    await fixture.whenStable();
    fixture.detectChanges();
  };
  const click = async (id: string) => {
    q(`[data-testid="${id}"]`)?.click();
    await settle();
  };
  const open = async () => {
    await settle();
    await click('preview-toggle');
    await settle();
    await settle();
  };
  const checked = (id: string) =>
    q(`[data-testid="${id}"]`)?.getAttribute('aria-checked');

  it('invites with a short why and an honest, sourced fact, and asks for nothing until pressed', async () => {
    await settle();
    expect(
      Array.from(el.querySelectorAll('[data-testid="check-invite"] > *'), (n) =>
        n.textContent?.trim(),
      ),
    ).toEqual([
      'Check your camera and mic',
      'Takes 20 seconds. A muted or wrong microphone is much easier to fix before you join.',
      'In a 2021 survey of Zoom users, 7 in 10 had said “You’re on mute.”',
      'Start check',
    ]);
    const toggle = q('[data-testid="preview-toggle"]');
    expect(toggle?.getAttribute('aria-expanded')).toBe('false');
    // One toggle: the plain "Check camera" is not in the row as well.
    expect(el.querySelectorAll('[data-testid="preview-toggle"]').length).toBe(
      1,
    );
    expect(
      q('sneat-meeting-room-actions [data-testid="preview-toggle"]'),
    ).toBeNull();
    expect(adapter.previewCount).toBe(0);
    expect(q('[data-testid="check-panel"]')).toBeNull();
  });

  it('a host can drop the fact (empty) and keep the rest', async () => {
    host.labels.set({ ...MEETING_ROOM_LABELS_EN, checkSetupFact: '' });
    await settle();
    expect(q('[data-testid="check-fact"]')).toBeNull();
    expect(t('check-invite')).toContain('Takes 20 seconds.');
  });

  it('on the press: previews the camera with the microphone and shows what the call starts with', async () => {
    host.startMicOn.set(false);
    await open();
    expect(adapter.previewCount).toBe(1);
    expect(adapter.lastPreviewOptions).toEqual({ microphone: true });
    expect(q('[data-testid="preview"] [data-fake-preview]')).not.toBeNull();
    expect(checked('check-camera-switch')).toBe('true');
    expect(checked('check-mic-switch')).toBe('false');
    expect(t('check-mic-off')).toBe('You’ll join muted.');
    expect(t('check-camera')).toContain('Working');
    // The pickers name the one device there is, so a wrong one is seen.
    const pickers = Array.from(
      el.querySelectorAll('[data-testid="check-panel"] select'),
    ).map((s) => [s.getAttribute('data-testid'), s.getAttribute('aria-label')]);
    expect(pickers).toEqual([
      ['camera-select', 'Camera'],
      ['microphone-select', 'Microphone'],
      ['speaker-select', 'Speakers'],
    ]);
    const toggle = q('[data-testid="preview-toggle"]');
    expect(toggle?.textContent?.trim()).toBe('Hide check');
    expect(toggle?.getAttribute('aria-expanded')).toBe('true');
  });

  it('the switches are the call’s start choice: it joins as they say, also after Hide', async () => {
    await open();
    await click('check-mic-switch');
    await click('check-camera-switch');
    expect(checked('check-mic-switch')).toBe('false');
    expect(checked('check-camera-switch')).toBe('false');
    // The picture stays for the check, dimmed: the call starts without it.
    expect(q('[data-testid="preview-off"]')).not.toBeNull();
    expect(t('check-camera-off')).toBe('You’ll join with your camera off.');
    await click('preview-toggle');
    expect(q('[data-testid="preview"]')).toBeNull();
    await click('entry');
    await settle();
    expect(adapter.joinRequests[0]).toMatchObject({
      startMicOn: false,
      startCameraOn: false,
    });
    // In the call the controls show the same choice.
    expect(t('mic-toggle')).toContain('Unmute');
    expect(t('camera-toggle')).toContain('Start video');
  });

  it('moves the level bar as the person speaks and says All set once picture and sound were seen', async () => {
    await open();
    const meter = () => q('[data-testid="check-level"]');
    expect(meter()?.getAttribute('aria-valuenow')).toBe('0');
    expect(t('check-mic-state')).toBe('Say something');
    expect(t('all-set')).toBe('');
    adapter.setMicLevel(0.01);
    await settle();
    expect(Number(meter()?.getAttribute('aria-valuenow'))).toBeGreaterThan(0);
    expect(t('all-set')).toBe('');
    adapter.setMicLevel(0.3);
    await settle();
    expect(Number(meter()?.getAttribute('aria-valuenow'))).toBeGreaterThan(70);
    expect(t('check-mic-state')).toBe('Working');
    expect(t('all-set')).toBe('All set. Your camera and mic work.');
    expect(q('[data-testid="all-set"]')?.getAttribute('role')).toBe('status');
    // Quiet again: the bar falls, All set stays.
    adapter.setMicLevel(0);
    await settle();
    expect(meter()?.getAttribute('aria-valuenow')).toBe('0');
    expect(t('all-set')).toBe('All set. Your camera and mic work.');
    // Hide and check again: it starts over.
    await click('preview-toggle');
    await open();
    expect(t('all-set')).toBe('');
  });

  it('waits for the picture before All set', async () => {
    const release = adapter.holdNextPreview();
    adapter.setMicLevel(0.4);
    await open();
    expect(t('check-camera')).toContain('Waiting for the camera…');
    expect(t('all-set')).toBe('');
    release();
    await settle();
    await settle();
    adapter.setMicLevel(0.4);
    await settle();
    expect(t('all-set')).toBe('All set. Your camera and mic work.');
  });

  it('suggests another microphone when nothing is heard for a while', async () => {
    vi.useFakeTimers();
    q('[data-testid="preview-toggle"]')?.click();
    fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(20);
    fixture.detectChanges();
    expect(q('[data-testid="check-mic-quiet"]')).toBeNull();
    await vi.advanceTimersByTimeAsync(MEETING_CHECK_QUIET_MS);
    fixture.detectChanges();
    expect(t('check-mic-quiet')).toBe(
      'No sound yet. Say something, or pick another microphone.',
    );
    adapter.setMicLevel(0.2);
    fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(1);
    fixture.detectChanges();
    expect(q('[data-testid="check-mic-quiet"]')).toBeNull();
  });

  it('plays the test sound on the chosen speakers, busy while it plays, then a hint', async () => {
    adapter.setDevices({
      cameras: [{ id: 'c1', label: 'Cam' }],
      microphones: [{ id: 'm1', label: 'Mic' }],
      speakers: [
        { id: 's1', label: 'Built-in' },
        { id: 's2', label: 'Headphones' },
      ],
      selectedSpeakerId: 's1',
    });
    await open();
    const select = q<HTMLSelectElement>('[data-testid="speaker-select"]');
    if (!select) throw new Error('no speaker picker');
    select.value = 's2';
    select.dispatchEvent(new Event('change'));
    await settle();
    expect(adapter.devices().selectedSpeakerId).toBe('s2');
    await click('check-sound');
    expect(sounds).toEqual(['s2']);
    const b = q<HTMLButtonElement>('[data-testid="check-sound"]');
    expect(b?.textContent?.trim()).toBe('Playing…');
    expect(b?.disabled).toBe(true);
    endSound?.();
    await settle();
    expect(b?.textContent?.trim()).toBe('Play test sound');
    expect(t('check-sound-hint')).toBe(
      'Didn’t hear it? Turn the volume up or pick other speakers.',
    );
  });

  it('All set says what the call starts with when a switch is off', async () => {
    await open();
    adapter.setMicLevel(0.3);
    await settle();
    await click('check-mic-switch');
    expect(t('all-set')).toBe(
      'All set. Your camera and mic work. You’ll join muted.',
    );
    await click('check-camera-switch');
    expect(t('all-set')).toBe(
      'All set. Your camera and mic work. You’ll join muted, with your camera off.',
    );
    await click('check-mic-switch');
    expect(t('all-set')).toBe(
      'All set. Your camera and mic work. You’ll join with your camera off.',
    );
    await click('check-camera-switch');
    expect(t('all-set')).toBe('All set. Your camera and mic work.');
  });

  it('during the countdown Start check is the primary button; once open, Join is', async () => {
    host.opensAt.set(new Date('2027-03-24T18:50:00Z'));
    await settle();
    expect(q<HTMLButtonElement>('[data-testid="entry"]')?.disabled).toBe(true);
    const primary = () =>
      Array.from(el.querySelectorAll('button.primary'), (b) =>
        b.getAttribute('data-testid'),
      ).filter(
        (id) =>
          id !== 'entry' ||
          !q<HTMLButtonElement>('[data-testid="entry"]')?.disabled,
      );
    expect(primary()).toEqual(['preview-toggle']);
    host.now.set(new Date('2027-03-24T18:51:00Z'));
    await settle();
    expect(primary()).toEqual(['entry']);
    expect(
      q('[data-testid="preview-toggle"]')?.classList.contains('primary'),
    ).toBe(false);
  });

  it('works during the countdown, before the room opens', async () => {
    host.opensAt.set(new Date('2027-03-24T18:50:00Z'));
    await settle();
    expect(q<HTMLButtonElement>('[data-testid="entry"]')?.disabled).toBe(true);
    await open();
    expect(adapter.previewCount).toBe(1);
    adapter.setMicLevel(0.3);
    await settle();
    expect(t('all-set')).toBe('All set. Your camera and mic work.');
  });

  it('keeps the check (without its toggle) while the entry is asked for', async () => {
    host.entry = () => new Promise(() => undefined);
    await open();
    await click('entry');
    expect(q('[data-testid="check-panel"]')).not.toBeNull();
    expect(q('[data-testid="preview-toggle"]')).toBeNull();
  });

  it('a blocked camera leads with "Join without camera", and the check can be tried again', async () => {
    adapter.failNextPreviewWith('permission-denied-camera');
    await open();
    expect(q('[data-testid="check-panel"]')).toBeNull();
    expect(q('[data-testid="audio-only"]')?.classList.contains('primary')).toBe(
      true,
    );
    expect(t('preview-toggle')).toBe('Start check');
    adapter.failNextPreviewWith('no-camera');
    await open();
    expect(t('preview-toggle')).toBe('Check camera again');
  });

  it('never caps the picture’s height (that crops it): the box narrows instead (geometry: prejoin-check.e2e.ts)', async () => {
    await open();
    const box = q('[data-testid="preview"]')?.parentElement;
    expect(box?.style.maxHeight).toBe('');
  });

  it('off (setupCheck false): the plain "Check camera", camera only', async () => {
    host.setupCheck.set(false);
    await settle();
    expect(q('[data-testid="check-invite"]')).toBeNull();
    expect(t('preview-toggle')).toBe('Check camera');
    await open();
    expect(adapter.lastPreviewOptions).toBeUndefined();
    expect(q('[data-testid="check-panel"]')).toBeNull();
  });

  it('ships every check word in German and Russian, and English fills a set without them', () => {
    const keys = Object.keys(MEETING_ROOM_CHECK_LABELS_DE).sort();
    expect(Object.keys(MEETING_ROOM_CHECK_LABELS_RU).sort()).toEqual(keys);
    const en = resolveMeetingLabels(MEETING_ROOM_LABELS_EN);
    for (const k of keys) {
      expect(en[k as keyof typeof en]).toBeTruthy();
    }
    const older = { ...MEETING_ROOM_LABELS_EN };
    delete older.checkSetupTitle;
    expect(resolveMeetingLabels(older).checkSetupTitle).toBe(
      'Check your camera and mic',
    );
  });
});
