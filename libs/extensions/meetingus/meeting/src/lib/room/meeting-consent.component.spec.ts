import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import {
  IMeetingConsentAnswer,
  IMeetingConsentRequest,
  IMeetingConsentState,
  IMeetingConsentWithdrawal,
  MEETING_CONSENT_LABELS_EN,
} from './meeting-consent';
import { MeetingConsentComponent } from './meeting-consent.component';
import { MeetingRecordingStatusComponent } from './meeting-recording-status.component';

const disclosure = {
  version: 3,
  hash: 'sha256:ab12cd34',
  kind: 'group' as const,
};
const series: IMeetingConsentRequest = {
  requestId: 'ask-1',
  scope: 'series',
  askedBy: 'Maria',
  occurrenceId: 'sess-42',
  occurrenceStart: '2026-11-17T19:00:00Z',
  disclosure,
};

@Component({
  imports: [MeetingConsentComponent, MeetingRecordingStatusComponent],
  template: `
    <button type="button" data-testid="outside">outside</button>
    <sneat-meeting-consent
      [state]="state()"
      [labels]="labels"
      [context]="{
        moderators: 'CommittedMe moderators',
        groupName: 'Morning builders',
      }"
      [(changing)]="changing"
      timeZone="UTC"
      locale="en-GB"
      hourCycle="h23"
      (answered)="answers.push($event)"
      (withdrawn)="withdrawals.push($event)"
      (privacy)="privacyOpened = privacyOpened + 1"
    />
    <sneat-meeting-recording-status
      [state]="state()"
      [labels]="labels"
      (changeAnswer)="changing.set(true)"
      (startRecording)="started = started + 1"
      (stopRecording)="stopped = stopped + 1"
    />
  `,
})
class HostComponent {
  readonly labels = MEETING_CONSENT_LABELS_EN;
  readonly state = signal<IMeetingConsentState>({
    request: series,
    mine: 'needed',
    recording: 'waiting',
    notAgreed: 2,
  });
  readonly changing = signal(false);
  readonly answers: IMeetingConsentAnswer[] = [];
  readonly withdrawals: IMeetingConsentWithdrawal[] = [];
  privacyOpened = 0;
  started = 0;
  stopped = 0;
}

describe('MeetingConsentComponent', () => {
  let fixture: ComponentFixture<HostComponent>;
  let host: HostComponent;
  const root = () => fixture.nativeElement as HTMLElement;
  const el = (id: string) =>
    root().querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
  const text = (id: string) => el(id)?.textContent?.trim().replace(/\s+/g, ' ');
  const render = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };
  const escape = (target: HTMLElement) =>
    target.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );

  beforeEach(async () => {
    TestBed.configureTestingModule({});
    fixture = TestBed.createComponent(HostComponent);
    host = fixture.componentInstance;
    document.body.appendChild(fixture.nativeElement);
    await render();
  });
  afterEach(() => {
    fixture.nativeElement.remove();
    TestBed.resetTestingModule();
  });

  it('is a labelled dialog region with the draft marker, title, points and choices', () => {
    const dialog = el('consent')!;
    expect(dialog.getAttribute('role')).toBe('dialog');
    const title = root().querySelector(
      `#${dialog.getAttribute('aria-labelledby')}`,
    );
    expect(title?.textContent).toBe("Record this group's calls?");
    expect(
      root().querySelector(`#${dialog.getAttribute('aria-describedby')}`)
        ?.textContent,
    ).toBe('Maria has asked to record the calls of Morning builders.');
    expect(dialog.textContent).toContain('Draft wording, not yet reviewed');
    expect(dialog.querySelectorAll('li').length).toBe(6);
    expect(
      Array.from(
        dialog.querySelectorAll('.choices button .c'),
        (b) => b.textContent,
      ),
    ).toEqual(['Yes, record all calls', 'Only this call', 'No']);
    // The choice's note is its description, not part of its name.
    const only = el('consent-call')!;
    expect(
      root().querySelector(`#${only.getAttribute('aria-describedby')}`)
        ?.textContent,
    ).toContain('Tue 17 Nov, 19:00');
  });

  it('is never pre-selected: no choice is pressed, checked, default or focused', () => {
    for (const b of Array.from(
      root().querySelectorAll<HTMLButtonElement>('.choices button'),
    )) {
      expect(b.getAttribute('aria-pressed')).toBeNull();
      expect(b.getAttribute('aria-checked')).toBeNull();
      expect(b.getAttribute('type')).toBe('button');
      expect(b.hasAttribute('autofocus')).toBe(false);
      expect(document.activeElement).not.toBe(b);
    }
    expect(root().querySelector('input')).toBeNull();
    expect(host.answers).toEqual([]);
  });

  it('takes the keyboard to its title when nothing else had it', () => {
    expect(document.activeElement?.tagName).toBe('H2');
  });

  it('Escape does not answer and does not close it', async () => {
    escape(el('consent-series')!);
    escape(el('consent')!);
    await render();
    expect(host.answers).toEqual([]);
    expect(host.withdrawals).toEqual([]);
    expect(el('consent')).not.toBeNull();
  });

  it('sends the press with the disclosure (version, hash, kind) exactly as it came', async () => {
    el('consent-call')!.click();
    await render();
    expect(host.answers).toEqual([
      {
        requestId: 'ask-1',
        answer: 'yes',
        scope: { kind: 'call', occurrenceId: 'sess-42' },
        occurrenceStart: '2026-11-17T19:00:00Z',
        disclosure: { version: 3, hash: 'sha256:ab12cd34', kind: 'group' },
      },
    ]);
    // Busy until the server's newer state: a second press is not sent.
    expect(el('consent-no')!.hasAttribute('disabled')).toBe(true);
    el('consent-no')!.click();
    expect(host.answers.length).toBe(1);
  });

  it('a series "No" is a no for the series', async () => {
    el('consent-no')!.click();
    await render();
    expect(host.answers[0]).toMatchObject({
      answer: 'no',
      scope: { kind: 'none' },
    });
  });

  it('opens the privacy notice', async () => {
    el('consent-privacy')!.click();
    expect(host.privacyOpened).toBe(1);
  });

  it('a single-call request offers yes or no for that call', async () => {
    host.state.set({
      request: { ...series, scope: 'call' },
      mine: 'needed',
      recording: 'waiting',
    });
    await render();
    expect(text('consent')).toContain('Record this call?');
    expect(
      Array.from(
        root().querySelectorAll('.choices button .c'),
        (b) => b.textContent,
      ),
    ).toEqual(['Yes, record this call', 'No']);
  });

  it('shows counts only while waiting, and no names of who has not agreed', async () => {
    host.state.set({
      request: series,
      mine: 'series',
      recording: 'waiting',
      notAgreed: 2,
    });
    await render();
    expect(el('consent')).toBeNull();
    expect(text('recording-line')).toBe(
      'Waiting for everyone to agree · 2 have not agreed yet',
    );
    expect(text('recording-mine')).toBe(
      'You agreed to the recording of all calls.',
    );
    expect(el('recording-control')).toBeNull();
  });

  it('changes an answer: withdraw is sent at once; Escape keeps the answer; focus goes back', async () => {
    host.state.set({ request: series, mine: 'series', recording: 'recording' });
    await render();
    expect(text('recording-line')).toBe(
      'This call is being recorded. Everyone here agreed.',
    );
    el('consent-change')!.focus();
    el('consent-change')!.click();
    await render();
    expect(el('consent')?.dataset['mode']).toBe('change');
    expect(document.activeElement?.tagName).toBe('H2');
    escape(el('consent')!);
    await render();
    expect(el('consent')).toBeNull();
    expect(host.withdrawals).toEqual([]);
    expect(document.activeElement).toBe(el('consent-change'));

    el('consent-change')!.click();
    await render();
    el('consent-withdraw-call')!.click();
    await render();
    expect(host.withdrawals).toEqual([
      {
        requestId: 'ask-1',
        scope: { kind: 'call', occurrenceId: 'sess-42' },
        disclosure,
      },
    ]);
    expect(host.changing()).toBe(false);
  });

  it('"Keep my answer" sends nothing', async () => {
    host.state.set({ request: series, mine: 'call', recording: 'recording' });
    await render();
    el('consent-change')!.click();
    await render();
    el('consent-keep')!.click();
    await render();
    expect(el('consent')).toBeNull();
    expect(host.withdrawals).toEqual([]);
    expect(host.answers).toEqual([]);
  });

  it('says why recording stopped, and offers start and stop only to who may', async () => {
    host.state.set({
      request: series,
      mine: 'series',
      recording: 'stopped-not-agreed',
    });
    await render();
    expect(text('recording-line')).toBe(
      'Recording stopped: not everyone in the call has agreed.',
    );
    expect(el('recording-control')).toBeNull();
    host.state.set({
      request: series,
      mine: 'series',
      recording: 'recording',
      canControlRecording: true,
    });
    await render();
    el('recording-control')!.click();
    expect(host.stopped).toBe(1);
    host.state.set({
      request: series,
      mine: 'series',
      recording: 'stopping',
      canControlRecording: true,
    });
    await render();
    expect(text('recording-control')).toBe('Stopping…');
    expect(el('recording-line')).toBeNull();
    expect(el('recording-control')!.hasAttribute('disabled')).toBe(true);
    host.state.set({
      mine: undefined,
      recording: 'not-recorded',
      canControlRecording: true,
    });
    await render();
    expect(text('recording-line')).toBe('This call is not being recorded.');
    el('recording-control')!.click();
    expect(host.started).toBe(1);
  });

  it('a person who withdrew is told they stay and what is kept', async () => {
    host.state.set({
      request: series,
      mine: 'withdrawn',
      recording: 'stopped-not-agreed',
    });
    await render();
    expect(text('withdrawn-note')).toBeTruthy();
    expect(text('recording-mine')).toBe('You said no to recording.');
  });

  it('does not take the keyboard from someone using the page', async () => {
    host.state.set({ recording: 'off' });
    await render();
    el('outside')!.focus();
    host.state.set({ request: series, mine: 'needed', recording: 'waiting' });
    await render();
    expect(document.activeElement).toBe(el('outside'));
    expect(el('consent')).not.toBeNull();
  });
});
