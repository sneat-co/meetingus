import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  MEETING_ENTRY_LABELS_EN,
  MeetingEntryFlowState,
} from './meeting-entry-flow';
import { MeetingEntryWaitComponent } from './meeting-entry-wait.component';

@Component({
  imports: [MeetingEntryWaitComponent],
  template: `<sneat-meeting-entry-wait [state]="state()" [labels]="labels" />`,
})
class HostComponent {
  readonly labels = MEETING_ENTRY_LABELS_EN;
  readonly state = signal<MeetingEntryFlowState>({ step: 'idle' });
}

describe('MeetingEntryWaitComponent', () => {
  beforeEach(() => vi.useFakeTimers({ now: 0 }));
  afterEach(() => {
    vi.useRealTimers();
    TestBed.resetTestingModule();
  });

  it('runs its clock only while the flow waits, and stops it after', () => {
    const fixture = TestBed.createComponent(HostComponent);
    const root = fixture.nativeElement as HTMLElement;
    fixture.detectChanges();
    // Idle: no timer at all.
    expect(vi.getTimerCount()).toBe(0);
    expect(root.querySelector('[role="status"]')?.textContent).toBe('');

    fixture.componentInstance.state.set({
      step: 'waiting',
      reason: 'checking_devices',
      retryAt: 4000,
      since: 0,
      tries: 1,
    });
    fixture.detectChanges();
    expect(vi.getTimerCount()).toBe(1);
    expect(root.textContent).toContain('retrying in 4 s');
    vi.advanceTimersByTime(1100);
    fixture.detectChanges();
    expect(root.textContent).toContain('retrying in 3 s');
    // The reason is the status; the clock is only shown.
    expect(root.querySelector('.count')?.getAttribute('aria-hidden')).toBe(
      'true',
    );

    fixture.componentInstance.state.set({ step: 'admitted' });
    fixture.detectChanges();
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(5000);
    expect(vi.getTimerCount()).toBe(0);
  });
});
