import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MeetingClockComponent } from './meeting-clock.component';
import { MeetingClockMode } from './meeting-clock';

@Component({
  imports: [MeetingClockComponent],
  template: `
    <sneat-meeting-clock
      startsAt="2027-03-24T10:00:00Z"
      [plannedSeconds]="1500"
      [now]="now()"
      [(mode)]="mode"
      [switchable]="switchable()"
      [pausedAt]="pausedAt()"
      [labels]="labels()"
    />
  `,
})
class HostComponent {
  readonly now = signal<Date | undefined>(new Date('2027-03-24T10:07:26Z'));
  readonly mode = signal<MeetingClockMode>('remaining');
  readonly switchable = signal(true);
  readonly pausedAt = signal<string | undefined>(undefined);
  readonly labels = signal({});
}

describe('MeetingClockComponent', () => {
  afterEach(() => {
    vi.useRealTimers();
    TestBed.resetTestingModule();
  });

  function create() {
    const fixture = TestBed.createComponent(HostComponent);
    fixture.detectChanges();
    const el = (fixture.nativeElement as HTMLElement).querySelector(
      'sneat-meeting-clock',
    ) as HTMLElement;
    // What a sighted viewer sees: the reading, without the hidden copy.
    const text = () =>
      (el.querySelector('.reading')?.textContent || '')
        .replace(/\s+/g, ' ')
        .trim();
    return { fixture, host: fixture.componentInstance, el, text };
  }

  it('counts down by default and switches to counting up when pressed', () => {
    const { fixture, host, el, text } = create();
    expect(text()).toBe('Time left 17:34');
    expect(el.getAttribute('role')).toBe('timer');
    expect(el.hasAttribute('aria-label')).toBe(false); // the text is the name
    expect(el.getAttribute('data-phase')).toBe('running');
    const fill = () => (el.querySelector('.fill') as HTMLElement).style.width;
    expect(parseFloat(fill())).toBeCloseTo(100 - (446 / 1500) * 100, 1);

    const button = el.querySelector('button') as HTMLButtonElement;
    // The button says what it does, and does not change every second.
    expect(button.getAttribute('aria-label')).toBe(
      'Time left, show time elapsed',
    );
    // Assistive technology reads the time from the hidden text.
    expect(el.querySelector('.sr-only')?.textContent).toBe('Time left 17:34');
    expect(button.hasAttribute('title')).toBe(false);
    const outer = vi.fn();
    el.parentElement?.addEventListener('click', outer);
    button.click();
    expect(outer).not.toHaveBeenCalled(); // safe inside a clickable row
    fixture.detectChanges();
    expect(host.mode()).toBe('elapsed'); // the host can remember the choice
    expect(text()).toBe('Elapsed 7:26');
    expect(parseFloat(fill())).toBeCloseTo((446 / 1500) * 100, 1);
    expect(
      (el.querySelector('button') as HTMLElement).getAttribute('aria-label'),
    ).toBe('Elapsed, show time left');
  });

  it('follows the host clock through start, last minute and overtime', () => {
    const { fixture, host, el, text } = create();
    host.now.set(new Date('2027-03-24T07:45:00Z'));
    fixture.detectChanges();
    expect(text()).toBe('Starts in 2 h 15 min');
    // Nothing to switch, and no bar, before the start.
    expect(el.querySelector('button')).toBeNull();
    expect(el.querySelector('.track')).toBeNull();

    host.now.set(new Date('2027-03-24T10:24:30Z'));
    fixture.detectChanges();
    expect(text()).toBe('Time left 0:30');
    expect(el.classList.contains('sneat-meeting-clock-urgent')).toBe(true);

    host.now.set(new Date('2027-03-24T10:26:12Z'));
    fixture.detectChanges();
    expect(text()).toBe('Over by 1:12');
    expect(el.classList.contains('sneat-meeting-clock-urgent')).toBe(true);
    expect(el.getAttribute('data-phase')).toBe('over');
  });

  it('can be fixed to one mode and reworded', () => {
    const { fixture, host, el, text } = create();
    host.switchable.set(false);
    host.labels.set({ left: 'Remaining' });
    fixture.detectChanges();
    expect(el.querySelector('button')).toBeNull();
    expect(text()).toBe('Remaining 17:34');
  });

  it('stands still while paused and rewords the switch', () => {
    const { fixture, host, el, text } = create();
    host.pausedAt.set('2027-03-24T10:05:00Z');
    host.labels.set({ showElapsed: 'Count up' });
    fixture.detectChanges();
    expect(text()).toBe('Paused · Time left 20:00');
    expect(el.classList.contains('sneat-meeting-clock-paused')).toBe(true);
    expect(el.querySelector('button')?.getAttribute('aria-label')).toBe(
      'Paused · Time left, count up',
    );
  });

  it('ticks by itself on the second when the host gives no clock, and stops when destroyed or given one', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2027-03-24T10:00:00.300Z'));
    const { fixture, host, text } = create();
    // Runs pending effects and render hooks, then re-renders: what the
    // framework does by itself between events.
    const settle = () => {
      TestBed.tick();
      fixture.detectChanges();
    };
    settle();
    expect(vi.getTimerCount()).toBe(0); // host clock: no timer of its own
    host.now.set(undefined);
    settle();
    expect(text()).toBe('Time left 25:00');
    // The next tick lands just after the second boundary, not 1 s later.
    vi.advanceTimersByTime(710);
    settle();
    expect(text()).toBe('Time left 24:59');
    vi.advanceTimersByTime(2000);
    settle();
    expect(text()).toBe('Time left 24:57');
    host.now.set(new Date('2027-03-24T10:07:26Z'));
    settle();
    expect(vi.getTimerCount()).toBe(0);
    host.now.set(undefined);
    settle();
    expect(vi.getTimerCount()).toBe(1);
    fixture.destroy();
    expect(vi.getTimerCount()).toBe(0);
  });
});
