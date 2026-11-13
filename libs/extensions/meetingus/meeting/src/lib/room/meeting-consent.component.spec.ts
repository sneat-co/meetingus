import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import {
  consentDisclosure,
  consentRequest,
  consentState,
} from '@sneat/ext-meeting/testing';
import {
  IMeetingConsentAnswer,
  IMeetingConsentState,
  IMeetingConsentWithdrawal,
  MEETING_CONSENT_LABELS_EN,
} from './meeting-consent';
import { MeetingConsentComponent } from './meeting-consent.component';
import { MeetingRecordingStatusComponent } from './meeting-recording-status.component';

@Component({
  imports: [MeetingConsentComponent, MeetingRecordingStatusComponent],
  template: `
    <button type="button" data-testid="outside">outside</button>
    <sneat-meeting-consent
      [state]="state()"
      [labels]="labels"
      [inCall]="inCall()"
      [(changing)]="changing"
      [(deferred)]="deferred"
      timeZone="UTC"
      locale="en-GB"
      hourCycle="h23"
      (answered)="answers.push($event)"
      (withdrawn)="withdrawals.push($event)"
      (privacy)="privacyOpened = privacyOpened + 1"
      (wordingMismatch)="mismatches.push($event)"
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
  readonly state = signal<IMeetingConsentState>(consentState());
  readonly inCall = signal(true);
  readonly changing = signal(false);
  readonly deferred = signal(false);
  readonly answers: IMeetingConsentAnswer[] = [];
  readonly withdrawals: IMeetingConsentWithdrawal[] = [];
  readonly mismatches: unknown[] = [];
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
  const must = (id: string): HTMLElement => {
    const e = el(id);
    if (!e) throw new Error(`no [data-testid="${id}"]`);
    return e;
  };
  const text = (id: string) => el(id)?.textContent?.trim().replace(/\s+/g, ' ');
  const render = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };
  const set = async (over: Partial<IMeetingConsentState>) => {
    host.state.set(consentState(over));
    await render();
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
    vi.restoreAllMocks();
  });

  it('is a labelled dialog whose description starts with the draft marker', () => {
    const dialog = must('consent');
    expect(dialog.getAttribute('role')).toBe('dialog');
    expect(
      root().querySelector(`#${dialog.getAttribute('aria-labelledby')}`)
        ?.textContent,
    ).toBe("Record this group's calls?");
    const described = dialog
      .getAttribute('aria-describedby')
      ?.split(' ')
      .map((id) => root().querySelector(`#${id}`)?.textContent?.trim());
    expect(described).toEqual([
      'Draft wording, not yet reviewed',
      'Maria has asked to record the calls of Morning builders.',
    ]);
    expect(dialog.querySelectorAll('li').length).toBe(6);
    expect(
      Array.from(dialog.querySelectorAll('.choices button .c'), (b) =>
        b.textContent?.trim(),
      ),
    ).toEqual([
      'Yes, record all calls',
      'Only this call',
      'No',
      'Decide later',
    ]);
    const only = must('consent-call');
    expect(
      root().querySelector(`#${only.getAttribute('aria-describedby')}`)
        ?.textContent,
    ).toContain('Tue 17 Nov, 19:00');
  });

  it('keeps the text in its own scrolling part and the choices apart', () => {
    expect(must('consent-text').querySelector('h2')).not.toBeNull();
    expect(must('consent-text').querySelector('button')).toBeNull();
    expect(must('consent').querySelector('.foot .choices')).not.toBeNull();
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
    escape(must('consent-series'));
    escape(must('consent'));
    await render();
    expect(host.answers).toEqual([]);
    expect(host.deferred()).toBe(false);
    expect(el('consent')).not.toBeNull();
  });

  it('sends the wording’s identity as it came, and stays busy until the person’s own answer arrives', async () => {
    must('consent-call').click();
    await render();
    expect(host.answers).toEqual([
      {
        requestId: 'ask-1',
        answer: 'yes',
        scope: { kind: 'call', occurrenceId: 'sess-42' },
        occurrenceStart: '2026-11-17T19:00:00Z',
        disclosure: {
          wordingId: 'cm-recording-consent-v1-draft',
          locale: 'en',
          version: 3,
          hash: 'sha256:ab12cd34',
          kind: 'group',
        },
      },
    ]);
    // Someone else's answer moves the recording state: still busy.
    await set({ recording: 'off' });
    expect(must('consent-no').hasAttribute('disabled')).toBe(true);
    must('consent-no').click();
    expect(host.answers.length).toBe(1);
    // The server confirms this person's answer: the prompt goes.
    await set({ mine: 'call' });
    expect(el('consent')).toBeNull();
  });

  it('gives the buttons back if the answer was not taken', async () => {
    vi.useFakeTimers();
    try {
      must('consent-no').click();
      fixture.detectChanges();
      expect(must('consent-series').hasAttribute('disabled')).toBe(true);
      vi.advanceTimersByTime(15000);
      fixture.detectChanges();
      expect(must('consent-series').hasAttribute('disabled')).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a series "No" is a no for the series', async () => {
    must('consent-no').click();
    await render();
    expect(host.answers[0]).toMatchObject({
      answer: 'no',
      scope: { kind: 'none' },
    });
  });

  it('"Decide later" sends nothing, leaves a chip that brings the prompt back', async () => {
    must('consent-later').click();
    await render();
    expect(host.answers).toEqual([]);
    expect(host.deferred()).toBe(true);
    expect(el('consent')).toBeNull();
    expect(text('consent-reopen')).toBe('Recording request · Answer');
    expect(document.activeElement).toBe(el('consent-reopen'));
    must('consent-reopen').click();
    await render();
    expect(el('consent')).not.toBeNull();
    expect(document.activeElement?.tagName).toBe('H2');
  });

  it('keeps a "Decide later" the host remembered when it mounts', async () => {
    fixture.nativeElement.remove();
    fixture.destroy();
    fixture = TestBed.createComponent(HostComponent);
    host = fixture.componentInstance;
    document.body.appendChild(fixture.nativeElement);
    host.deferred.set(true);
    await render();
    expect(el('consent')).toBeNull();
    expect(el('consent-reopen')).not.toBeNull();
    expect(host.deferred()).toBe(true);
  });

  it('a new request undoes "Decide later"', async () => {
    must('consent-later').click();
    await render();
    host.state.set({
      ...consentState(),
      request: { ...consentRequest('call'), requestId: 'ask-2' },
    });
    await render();
    expect(el('consent')).not.toBeNull();
  });

  it('opens the privacy notice from the prompt, with no stray punctuation', async () => {
    must('consent-privacy').click();
    expect(host.privacyOpened).toBe(1);
    const small = must('consent-privacy').parentElement;
    expect(small?.textContent?.trim().endsWith('See the Privacy Notice')).toBe(
      true,
    );
  });

  it('a single-call request offers yes or no for that call', async () => {
    await set({ request: consentRequest('call') });
    expect(
      Array.from(root().querySelectorAll('.choices .c'), (c) =>
        c.textContent?.trim(),
      ),
    ).toEqual(['Yes, record this call', 'No', 'Decide later']);
  });

  it('cannot show another wording: says so, offers no answer, and reports it once', async () => {
    await set({ request: consentRequest('series', consentDisclosure('de')) });
    expect(text('consent-problem')).toBe(
      "We can't show the recording request in this version of the app. Recording stays off.",
    );
    expect(root().querySelectorAll('sneat-meeting-consent button').length).toBe(
      0,
    );
    expect(host.mismatches).toEqual([
      {
        disclosure: {
          wordingId: 'cm-recording-consent-v1-draft',
          locale: 'de',
          version: 3,
          hash: 'sha256:ab12cd34',
          kind: 'group',
        },
        labels: { wordingId: 'cm-recording-consent-v1-draft', locale: 'en' },
      },
    ]);
    await set({
      request: consentRequest('series', consentDisclosure('de')),
      recording: 'off',
    });
    expect(host.mismatches.length).toBe(1);
  });

  it('refuses a disclosure that lacks a fact, and says why in development', async () => {
    const error = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    await set({
      request: consentRequest(
        'series',
        consentDisclosure('en', { facts: { privacyEmail: '' } }),
      ),
    });
    expect(el('consent')).toBeNull();
    expect(el('consent-problem')).not.toBeNull();
    expect(error).toHaveBeenCalledWith(expect.stringContaining('privacyEmail'));
    expect(host.mismatches).toEqual([]);
  });

  it('says only the neutral waiting line: no count, no names', async () => {
    await set({ mine: 'series', recording: 'waiting' });
    expect(text('recording-line')).toBe(
      'Not recording. Waiting for everyone to agree.',
    );
    expect(root().textContent).not.toMatch(/\d+ (has|have) not/);
  });

  it('"Change my answer" is a full button beside the answer; "Not this call" is told apart from a full withdrawal', async () => {
    await set({ mine: 'series', recording: 'recording' });
    const change = must('consent-change');
    expect(change.tagName).toBe('BUTTON');
    expect(change.classList).toContain('btn');
    expect(change.parentElement?.textContent).toContain(
      'You agreed to the recording of all calls.',
    );
    change.click();
    await render();
    expect(text('consent')).toContain('Change your answer?');
    expect(el('consent-privacy')).not.toBeNull();
    must('consent-withdraw-call').click();
    await render();
    expect(host.withdrawals).toEqual([
      expect.objectContaining({
        scope: { kind: 'call', occurrenceId: 'sess-42' },
      }),
    ]);
    await set({ mine: 'series-except-call', recording: 'stopping' });
    expect(text('recording-mine')).toBe(
      'You agreed to all calls except this one.',
    );
    expect(el('withdrawn-note')).toBeNull();
  });

  it('Escape and "Keep my answer" close a change without sending anything; focus goes back', async () => {
    await set({ mine: 'series', recording: 'recording' });
    must('consent-change').focus();
    must('consent-change').click();
    await render();
    escape(must('consent'));
    await render();
    expect(el('consent')).toBeNull();
    expect(document.activeElement).toBe(el('consent-change'));
    must('consent-change').click();
    await render();
    must('consent-keep').click();
    await render();
    expect(el('consent')).toBeNull();
    expect(host.withdrawals).toEqual([]);
  });

  it('before joining a change does not say "You stay in the call"', async () => {
    host.inCall.set(false);
    await set({ mine: 'series', recording: 'off' });
    host.changing.set(true);
    await render();
    expect(text('consent')).not.toContain('You stay in the call');
  });

  it('after a series withdrawal: what is kept, and the privacy address as a mail link', async () => {
    await set({ mine: 'withdrawn', recording: 'off' });
    expect(text('recording-mine')).toBe(
      'You took back your agreement to recording.',
    );
    const link = must('withdrawn-note').querySelector('a') as HTMLAnchorElement;
    expect(link.getAttribute('href')).toBe('mailto:privacy@committedme.com');
    expect(text('withdrawn-note')).toBe(
      'Calls you join will not be recorded from now on. Recordings already made are deleted 30 days after the call. To ask for one to be deleted sooner, email privacy@committedme.com.',
    );
  });

  it('offers start and stop only to who may; a failed start says nothing is recorded', async () => {
    await set({ mine: 'series', recording: 'recording' });
    expect(el('recording-control')).toBeNull();
    await set({
      mine: 'series',
      recording: 'recording',
      canControlRecording: true,
    });
    must('recording-control').click();
    expect(host.stopped).toBe(1);
    await set({
      mine: 'series',
      recording: 'failed',
      canControlRecording: true,
    });
    expect(text('recording-line')).toBe(
      'Recording could not start. Nothing is being recorded.',
    );
    expect(must('recording-control').getAttribute('data-control')).toBe(
      'start',
    );
    await set({
      mine: 'series',
      recording: 'stopping',
      canControlRecording: true,
    });
    expect(el('recording-line')).toBeNull();
    expect(must('recording-control').hasAttribute('disabled')).toBe(true);
  });

  it('does not take the keyboard from someone using the page', async () => {
    await set({ mine: 'series' });
    must('outside').focus();
    host.state.set({
      ...consentState(),
      request: { ...consentRequest('call'), requestId: 'ask-3' },
    });
    await render();
    expect(document.activeElement).toBe(el('outside'));
  });
});
