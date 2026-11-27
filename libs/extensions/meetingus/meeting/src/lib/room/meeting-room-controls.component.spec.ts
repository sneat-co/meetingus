import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MeetingRoomControlsComponent } from './meeting-room-controls.component';
import {
  MEETING_ROOM_LABELS_EN,
  resolveMeetingLabels,
} from './meeting-room-view';

// The peek: on hover (a mouse, never touch) or keyboard focus, Mute and Stop
// video flip once to show the icon of what a press would do, then settle on
// the true icon. Privacy controls: the true icon is always the one left.

@Component({
  imports: [MeetingRoomControlsComponent],
  template: `
    <sneat-meeting-room-controls
      [labels]="labels"
      [micOn]="micOn()"
      [cameraOn]="cameraOn()"
      [peek]="peek()"
    />
  `,
})
class HostComponent {
  readonly labels = resolveMeetingLabels(MEETING_ROOM_LABELS_EN);
  readonly micOn = signal(true);
  readonly cameraOn = signal(true);
  readonly peek = signal(true);
}

type Media = Record<string, boolean>;

describe('MeetingRoomControlsComponent: the peek', () => {
  let fixture: ComponentFixture<HostComponent>;
  let host: HostComponent;
  let el: HTMLElement;
  let media: Media;
  const had = window.matchMedia;

  beforeEach(() => {
    vi.useFakeTimers();
    // A desktop with a mouse, motion allowed.
    media = {
      '(hover: hover) and (pointer: fine)': true,
      '(prefers-reduced-motion: reduce)': false,
    };
    window.matchMedia = ((q: string) =>
      ({ matches: !!media[q], media: q }) as MediaQueryList) as never;
    fixture = TestBed.createComponent(HostComponent);
    host = fixture.componentInstance;
    el = fixture.nativeElement as HTMLElement;
    fixture.detectChanges();
  });
  afterEach(() => {
    window.matchMedia = had;
    vi.useRealTimers();
    TestBed.resetTestingModule();
  });

  const btn = (id: string) =>
    el.querySelector(`[data-testid="${id}"]`) as HTMLButtonElement;
  const peeking = (id: string) => btn(id).classList.contains('peek');
  /** The icon in front (the one seen at rest), and the one on its back. */
  const icons = (id: string) =>
    Array.from(btn(id).querySelectorAll('use')).map((u) =>
      u.getAttribute('href'),
    );
  const hover = (id: string, pointerType = 'mouse') => {
    const e = new Event('pointerenter');
    Object.defineProperty(e, 'pointerType', { value: pointerType });
    btn(id).dispatchEvent(e);
    fixture.detectChanges();
  };
  const keyboardFocus = (id: string) => {
    const b = btn(id);
    vi.spyOn(b, 'matches').mockImplementation(
      (s: string) => s === ':focus-visible',
    );
    b.dispatchEvent(new FocusEvent('focus'));
    fixture.detectChanges();
  };
  const flipEnds = (id: string) => {
    btn(id).querySelector('.flip')?.dispatchEvent(new Event('animationend'));
    fixture.detectChanges();
  };

  it('stacks the true icon in front of the other state on Mute and Stop video', () => {
    expect(icons('mic-toggle')).toEqual(['#smr-mic', '#smr-mic-off']);
    expect(icons('camera-toggle')).toEqual(['#smr-cam', '#smr-cam-off']);
    expect(icons('exit')).toEqual(['#smr-leave']);
    host.micOn.set(false);
    fixture.detectChanges();
    expect(icons('mic-toggle')).toEqual(['#smr-mic-off', '#smr-mic']);
  });

  it('peeks once on mouse hover and settles on the true icon', () => {
    hover('mic-toggle');
    expect(peeking('mic-toggle')).toBe(true);
    expect(peeking('camera-toggle')).toBe(false);
    flipEnds('mic-toggle');
    expect(peeking('mic-toggle')).toBe(false);
    expect(icons('mic-toggle')[0]).toBe('#smr-mic');
  });

  it('peeks on Stop video in either state', () => {
    host.cameraOn.set(false);
    fixture.detectChanges();
    hover('camera-toggle');
    expect(peeking('camera-toggle')).toBe(true);
    flipEnds('camera-toggle');
    expect(peeking('camera-toggle')).toBe(false);
    expect(icons('camera-toggle')[0]).toBe('#smr-cam-off');
  });

  it('settles even when the browser never reports the end of the flip', () => {
    hover('camera-toggle');
    expect(peeking('camera-toggle')).toBe(true);
    vi.advanceTimersByTime(800);
    fixture.detectChanges();
    expect(peeking('camera-toggle')).toBe(false);
  });

  it('peeks on keyboard focus, not on a focus that is not shown', () => {
    btn('mic-toggle').dispatchEvent(new FocusEvent('focus'));
    fixture.detectChanges();
    expect(peeking('mic-toggle')).toBe(false);
    keyboardFocus('mic-toggle');
    expect(peeking('mic-toggle')).toBe(true);
  });

  it('never peeks on touch, or where the device cannot hover', () => {
    hover('mic-toggle', 'touch');
    expect(peeking('mic-toggle')).toBe(false);
    media['(hover: hover) and (pointer: fine)'] = false;
    hover('mic-toggle');
    expect(peeking('mic-toggle')).toBe(false);
  });

  it('never peeks under reduced motion', () => {
    media['(prefers-reduced-motion: reduce)'] = true;
    hover('mic-toggle');
    keyboardFocus('camera-toggle');
    expect(peeking('mic-toggle')).toBe(false);
    expect(peeking('camera-toggle')).toBe(false);
  });

  it('never peeks when turned off', () => {
    host.peek.set(false);
    fixture.detectChanges();
    hover('mic-toggle');
    keyboardFocus('camera-toggle');
    expect(peeking('mic-toggle')).toBe(false);
    expect(peeking('camera-toggle')).toBe(false);
  });

  it('never peeks on a disabled or busy button', () => {
    btn('mic-toggle').disabled = true;
    hover('mic-toggle');
    expect(peeking('mic-toggle')).toBe(false);
    btn('camera-toggle').setAttribute('aria-busy', 'true');
    hover('camera-toggle');
    expect(peeking('camera-toggle')).toBe(false);
  });

  it('never peeks on Settings or Exit', () => {
    hover('exit');
    expect(el.querySelector('.peek')).toBeNull();
  });

  it('a press mid-peek ends it at once on the new true state', () => {
    hover('mic-toggle');
    expect(peeking('mic-toggle')).toBe(true);
    host.micOn.set(false);
    fixture.detectChanges();
    expect(peeking('mic-toggle')).toBe(false);
    expect(icons('mic-toggle')[0]).toBe('#smr-mic-off');
    // The stale timer of the old peek changes nothing.
    vi.advanceTimersByTime(800);
    fixture.detectChanges();
    expect(peeking('mic-toggle')).toBe(false);
    expect(icons('mic-toggle')[0]).toBe('#smr-mic-off');
  });

  it('turning the peek off mid-flip stops it', () => {
    hover('mic-toggle');
    host.peek.set(false);
    fixture.detectChanges();
    expect(peeking('mic-toggle')).toBe(false);
  });
});
