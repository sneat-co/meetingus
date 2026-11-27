import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import {
  CONSENT_FACTS,
  consentDisclosure,
  consentRequest,
  consentState,
} from '@sneat/extension-meetingus-ui/testing';
import {
  IMeetingConsentAnswer,
  IMeetingConsentState,
  IMeetingConsentWithdrawal,
  MEETING_CONSENT_LABELS_EN,
  MeetingConsentNotice,
} from './meeting-consent';
import {
  MEETING_CONSENT_STATUS_PRIME_MS,
  MeetingConsentComponent,
} from './meeting-consent.component';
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
      [notice]="notice()"
      [result]="result()"
      (resultDismissed)="dismissed = dismissed + 1; result.set(next)"
      [pending]="pending()"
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
  readonly notice = signal<MeetingConsentNotice | undefined>(undefined);
  readonly result = signal<MeetingConsentNotice | undefined>(undefined);
  dismissed = 0;
  /** The result after a dismiss (the client's next one, or none). */
  next: MeetingConsentNotice | undefined = undefined;
  readonly pending = signal(false);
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
    // The status lines get their words once primed (empty first).
    await new Promise((r) => setTimeout(r, MEETING_CONSENT_STATUS_PRIME_MS));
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

  it('whenever it offers answers, the whole disclosure comes first and is never hidden', async () => {
    const cases: [string, Partial<IMeetingConsentState>, number][] = [
      ['series', {}, 6],
      ['call', { request: consentRequest('call') }, 4],
      [
        'one-to-one',
        {
          request: consentRequest(
            'series',
            consentDisclosure('en', {
              kind: 'one_to_one',
              facts: { ...CONSENT_FACTS, oneToOne: true },
            }),
          ),
        },
        5,
      ],
      ['after a no', { mine: 'no' }, 6],
    ];
    for (const [name, over, points] of cases) {
      await set(over);
      if (name === 'after a no') {
        host.changing.set(true);
        await render();
      }
      const text = must('consent-text');
      const first = must('consent').querySelector('.choices button');
      expect(first, name).not.toBeNull();
      expect(
        text.compareDocumentPosition(first as Node) &
          Node.DOCUMENT_POSITION_FOLLOWING,
        name,
      ).toBeTruthy();
      expect(text.querySelector('.body')?.textContent, name).toMatch(
        name === 'after a no' ? /You said no/ : /Maria has asked/,
      );
      expect(text.querySelectorAll('li').length, name).toBe(points);
      for (
        let e: HTMLElement | null = text;
        e && e !== root();
        e = e.parentElement
      ) {
        expect(e.hidden || e.style.display === 'none', name).toBe(false);
        expect(e.style.maxHeight || '', name).not.toMatch(/^0/);
      }
      host.changing.set(false);
    }
  });

  /** Lays the prompt out as a browser would (the test DOM has none): the
   *  text `whole` px tall, the box the room leaves it `box` px. */
  const layout = (box: number, whole = 600) => {
    const text = must('consent-text');
    const read = text.parentElement as HTMLElement;
    const last = text.lastElementChild as HTMLElement;
    Object.defineProperty(read, 'clientHeight', {
      configurable: true,
      get: () => box,
    });
    Object.defineProperty(last, 'offsetHeight', {
      configurable: true,
      get: () => whole,
    });
  };
  const flowing = () =>
    !!root().querySelector('sneat-meeting-consent')?.hasAttribute('data-flow');
  const resized = async (box: number) => {
    layout(box);
    window.dispatchEvent(new Event('resize'));
    await render();
  };

  it('bounded, only the text scrolls: the answers, the reassurance and the privacy link never do', async () => {
    // In the page's flow (phones): nothing bounded, every note on show.
    const read = () => root().querySelector<HTMLElement>('.read');
    expect(read()?.style.maxHeight).toBe('');
    expect(must('consent').classList.contains('compact')).toBe(false);
    // The wide call's column (--smc-h; set on the panel: the test DOM
    // does not inherit it), shorter than 640 px.
    must('consent').style.setProperty('--smc-h', '100%');
    await resized(300);
    expect(flowing()).toBe(false);
    // The text's box is never taller than the text, so the choices follow.
    expect(read()?.style.maxHeight).toMatch(/^\d+px$/);
    // The answers side by side, one size, label only; each note stays its
    // description, and the way out keeps its note on show.
    expect(must('consent').classList.contains('compact')).toBe(true);
    const choices = must('consent').querySelector<HTMLElement>('.choices');
    expect(choices?.style.getPropertyValue('--smc-n')).toBe('3');
    for (const id of ['series', 'call', 'no']) {
      const b = must('consent-' + id);
      const note = b.getAttribute('aria-describedby') ?? '';
      expect(
        root().querySelector('#' + note)?.textContent?.length,
      ).toBeGreaterThan(0);
    }
    expect(must('consent-later').textContent).toContain(
      'Recording stays off until you answer.',
    );
    // One scroll area: the panel has no hint of its own.
    expect(el('consent-below')).toBeNull();
    expect(root().querySelectorAll('.more').length).toBeLessThanOrEqual(1);
    // The foot is outside the text's scroll area, after it.
    const foot = must('consent').querySelector('.foot');
    expect(must('consent-text').contains(foot)).toBe(false);
    const css = readFileSync(
      resolve(__dirname, 'meeting-consent.component.scss'),
      'utf8',
    );
    expect(css).toMatch(/\.foot \{[^}]*flex: none;/);
    expect(css).toMatch(
      /\.compact \.choices \{\s*grid-template-columns: repeat\(var\(--smc-n\), minmax\(0, 1fr\)\);/,
    );
    expect(css).toMatch(/\.compact \.quiet \{\s*grid-column: 1 \/ -1;/);
  });

  it('a change from a full yes keeps its notes (they say what stops); one after a no is compact', async () => {
    await set({ mine: 'series', recording: 'recording' });
    host.changing.set(true);
    await render();
    must('consent').style.setProperty('--smc-h', '100%');
    await resized(300);
    expect(must('consent').classList.contains('compact')).toBe(false);
    host.changing.set(false);
    await set({ mine: 'no', recording: 'off' });
    host.changing.set(true);
    await render();
    must('consent').style.setProperty('--smc-h', '100%');
    await resized(300);
    expect(must('consent').classList.contains('compact')).toBe(true);
    host.changing.set(false);
  });

  it('a wide invitation fits the window: the prompt gets a height, the text scrolls', async () => {
    must('consent').style.setProperty('--smc-fit', '1');
    await resized(300);
    // From the prompt's top to the window's foot, no floor: the foot is
    // never pushed below the window.
    const max = Number.parseInt(must('consent').style.maxHeight, 10);
    expect(max).toBe(Math.floor(window.innerHeight - 40));
    expect(must('consent').classList.contains('compact')).toBe(max < 640);
  });

  it('too short for the title and 3 lines above the answers: in the page flow, the whole text first', async () => {
    const read = () => root().querySelector<HTMLElement>('.read');
    for (const bound of ['--smc-h', '--smc-fit']) {
      must('consent').style.setProperty(
        bound,
        bound === '--smc-h' ? '100%' : '1',
      );
      // A short or zoomed window: 60 px for the text.
      await resized(60);
      expect(flowing(), bound).toBe(true);
      expect(read()?.style.maxHeight, bound).toBe('');
      expect(must('consent').style.maxHeight, bound).toBe('');
      expect(must('consent').classList.contains('compact'), bound).toBe(false);
      expect(must('consent-text').hasAttribute('tabindex'), bound).toBe(false);
      // Decided bounded whatever shows: the window grows, it goes back.
      await resized(300);
      expect(flowing(), bound).toBe(false);
      expect(read()?.style.maxHeight, bound).toMatch(/^\d+px$/);
      // Short is under 640 px: the column (no layout here: 0 px) is; the
      // test window may not be.
      expect(must('consent').classList.contains('compact'), bound).toBe(
        bound === '--smc-h' || window.innerHeight - 40 < 640,
      );
      must('consent').style.removeProperty(bound);
    }
    // The room's slot leaves a flowing prompt under the controls.
    const slot = readFileSync(
      resolve(__dirname, 'meeting-room-consent-slot.component.scss'),
      'utf8',
    );
    expect(slot).toMatch(/:not\(:has\(> \[data-flow\]\)\)/);
    const room = readFileSync(
      resolve(__dirname, 'meeting-room.component.scss'),
      'utf8',
    );
    expect(room).toMatch(/\.consent > \[data-flow\]\)/);
  });

  it('makes the way out the quiet one, the same size, with its note', () => {
    const later = must('consent-later');
    expect(later.classList.contains('quiet')).toBe(true);
    expect(later.textContent).toContain(
      'Recording stays off until you answer.',
    );
    expect(later.getAttribute('aria-describedby')).toBe(
      later.querySelector('.n')?.id,
    );
    // Quiet by its fill only: the rule must beat `.choices button`'s.
    const css = readFileSync(
      resolve(__dirname, 'meeting-consent.component.scss'),
      'utf8',
    );
    expect(css).toMatch(/\.choices \.quiet \{\s*background: none;/);
  });

  it('never disables an answer for where the text is scrolled to', async () => {
    const text = must('consent-text');
    text.scrollTop = 0;
    text.dispatchEvent(new Event('scroll'));
    await render();
    for (const b of Array.from(
      must('consent').querySelectorAll<HTMLButtonElement>('.choices button'),
    )) {
      expect(b.disabled).toBe(false);
    }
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
    // Not "this version of the app": updating would not help.
    expect(text('consent-problem')).toBe(
      "The recording request can't be shown right now. Recording stays off.",
    );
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

  // Room UX audit F3.
  it('after this person said no: "Not recording." above their answer, calm, never "waiting for everyone"', async () => {
    await set({ mine: 'no', recording: 'waiting' });
    const line = must('recording-line');
    expect(line.textContent?.trim()).toBe('Not recording.');
    expect(text('recording-mine')).toBe(
      "You said no to recording this group's calls.",
    );
    expect(line.classList.contains('calm')).toBe(true);
    expect(line.getAttribute('data-tone')).toBe('calm');
    expect(root().textContent).not.toContain('Waiting for everyone');
    // The line itself is not a live region: the room's one region says it.
    expect(line.closest('[aria-live]')).toBeNull();
    // The answer's own line cannot show: the status says "You said no." itself.
    await set({
      mine: 'no',
      recording: 'waiting',
      request: { ...consentRequest('series'), unverified: true },
    });
    expect(text('recording-line')).toBe('Not recording. You said no.');
    expect(el('recording-mine')).toBeNull();
    expect(must('recording-line').classList.contains('calm')).toBe(true);
    // A yes (or no answer yet) with others pending keeps the waiting line.
    await set({ mine: 'series', recording: 'waiting' });
    expect(must('recording-line').classList.contains('calm')).toBe(false);
    expect(must('recording-line').hasAttribute('data-tone')).toBe(false);
    expect(text('recording-line')).toBe(
      'Not recording. Waiting for everyone to agree.',
    );
    // Capture on despite the no (e.g. not saved yet): never an "off" line.
    await set({ mine: 'no', recording: 'recording' });
    expect(text('recording-line')).toBe('This call is being recorded.');
    expect(must('recording-line').classList.contains('calm')).toBe(false);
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

  // Review of #3573 (round 3).
  it('recording unknown: says to assume it is, and offers Stop (never Start) to who may', async () => {
    await set({
      mine: 'series',
      recording: 'unknown',
      canControlRecording: true,
    });
    expect(text('recording-line')).toBe(
      "We can't confirm whether this call is being recorded. Assume it is.",
    );
    const stop = must('recording-control');
    expect(stop.getAttribute('data-control')).toBe('stop');
    expect(stop.textContent?.trim()).toBe('Stop recording');
    expect(stop.hasAttribute('disabled')).toBe(false);
    expect(root().textContent).not.toMatch(/stopping|start recording/i);
    stop.click();
    expect(host.stopped).toBe(1);
    expect(host.started).toBe(0);
    // "Change my answer" stays: a withdrawal is always one press away.
    expect(el('consent-change')).not.toBeNull();
  });

  it('keyboard focus stays on Stop when recording turns unknown', async () => {
    await set({
      mine: 'series',
      recording: 'recording',
      canControlRecording: true,
    });
    const stop = must('recording-control');
    stop.focus();
    await set({
      mine: 'series',
      recording: 'unknown',
      canControlRecording: true,
    });
    expect(must('recording-control')).toBe(stop);
    expect(document.activeElement).toBe(stop);
  });

  // Review of #3573 (round 4).
  it('B2: "Decide later" says recording stays off only when it is known off', async () => {
    const cases: [IMeetingConsentState['recording'], string][] = [
      ['off', 'Recording stays off until you answer.'],
      ['waiting', 'Recording stays off until you answer.'],
      ['failed', 'Recording stays off until you answer.'],
      ['starting', 'Not answering counts as no.'],
      ['recording', 'Not answering counts as no.'],
      ['stopping', 'Not answering counts as no.'],
      ['unknown', 'Not answering counts as no.'],
    ];
    for (const [recording, note] of cases) {
      await set({ mine: 'needed', recording });
      const later = must('consent-later');
      expect(later.querySelector('.n')?.textContent?.trim(), recording).toBe(
        note,
      );
    }
  });

  it('B1: a refused answer says "stays off" only when recording is known off', async () => {
    host.notice.set('unavailable');
    await set({ mine: 'series', recording: 'unknown' });
    expect(text('consent-notice')).toBe(
      'Your answer was not saved: recording consent is not available right now.',
    );
    await set({ mine: 'series', recording: 'off' });
    expect(text('consent-notice')).toBe(
      'Your answer was not saved: recording consent is not available right now. Recording stays off.',
    );
  });

  it('the problem line is its own status (the room’s live region leaves it out, so it is said once)', async () => {
    await set({ request: { ...consentRequest('series'), unverified: true } });
    expect(must('consent-problem').getAttribute('role')).toBe('status');
    expect(must('consent-problem').hasAttribute('aria-live')).toBe(false);
  });

  describe('F5: the status lines exist empty first, then are filled (announced, not inserted filled)', () => {
    const consent = () =>
      root().querySelector('sneat-meeting-consent') as HTMLElement;
    const region = (name: string) =>
      consent().querySelector<HTMLElement>(`[data-status="${name}"]`);
    const said = (e: HTMLElement | null) =>
      (e?.textContent ?? '').trim().replace(/\s+/g, ' ');
    const unverified = { ...consentRequest('series'), unverified: true };
    const PROBLEM =
      "The recording request can't be shown right now. Recording stays off.";

    it('the problem line: the same status element, empty before the problem, then its words', async () => {
      const seen: [HTMLElement | null, string][] = [];
      const look = () => {
        const e = region('problem');
        seen.push([e, said(e)]);
      };
      look();
      await set({ request: unverified, recording: 'off' });
      look();
      await set({});
      look();
      expect(seen.map(([, t]) => t)).toEqual(['', PROBLEM, '']);
      expect(seen[0][0]).not.toBeNull();
      expect(seen.every(([e]) => e === seen[0][0])).toBe(true);
      expect(seen[0][0]?.getAttribute('role')).toBe('status');
      // In the accessibility tree all along: never under [hidden].
      expect(consent().hidden).toBe(false);
      expect(consent().closest('[hidden]')).toBeNull();
    });

    it('created already in the problem state, the line is rendered empty and filled after', async () => {
      fixture.nativeElement.remove();
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({});
      fixture = TestBed.createComponent(HostComponent);
      host = fixture.componentInstance;
      host.state.set(consentState({ request: unverified, recording: 'off' }));
      document.body.appendChild(fixture.nativeElement);
      fixture.detectChanges();
      const first = region('problem');
      const firstText = said(first);
      await new Promise((r) => setTimeout(r, 200));
      await render();
      expect([firstText, said(region('problem'))]).toEqual(['', PROBLEM]);
      expect(region('problem')).toBe(first);
    });

    it('the notice line outside the prompt: the same status element, empty, then the notice, then empty', async () => {
      await set({ mine: 'series', recording: 'off' });
      const seen: [HTMLElement | null, string][] = [];
      const look = () => {
        const e = region('notice');
        seen.push([e, said(e)]);
      };
      look();
      host.notice.set('retrying');
      await render();
      look();
      host.notice.set(undefined);
      await render();
      look();
      expect(seen.map(([, t]) => t)).toEqual([
        '',
        'Not saved yet — retrying. Recording stays off.',
        '',
      ]);
      expect(seen[0][0]?.getAttribute('role')).toBe('status');
      expect(seen.every(([e]) => e === seen[0][0])).toBe(true);
      expect(consent().closest('[hidden]')).toBeNull();
    });

    it('the notice in the prompt’s foot: the same status element, empty before the press, then the notice', async () => {
      const before = region('foot-notice');
      const t0 = said(before);
      host.notice.set('changed');
      await render();
      expect([t0, said(region('foot-notice'))]).toEqual([
        '',
        'Your answer was not saved. The recording request changed. Please read it again.',
      ]);
      expect(before).not.toBeNull();
      expect(region('foot-notice')).toBe(before);
      expect(before?.getAttribute('role')).toBe('status');
    });

    it('R3 m2: the foot line of a prompt that opens with a notice already set is rendered empty, then filled', async () => {
      await set({ request: undefined, mine: 'series', recording: 'off' });
      host.notice.set('retrying_withdrawal');
      await render();
      expect(region('foot-notice')).toBeNull();
      await set({});
      const first = region('foot-notice');
      expect(first).not.toBeNull();
      expect(said(first)).toBe('');
      await new Promise((r) =>
        setTimeout(r, MEETING_CONSENT_STATUS_PRIME_MS + 20),
      );
      await render();
      expect(region('foot-notice')).toBe(first);
      expect(said(first)).toBe(
        'Not saved yet — retrying. Recording stops as soon as this is saved.',
      );
    });

    it('R3: the result is its own status line, beside the live retry, with a close control', async () => {
      const line = region('result');
      expect(line?.getAttribute('role')).toBe('status');
      expect(said(line)).toBe('');
      expect(el('consent-result-dismiss')).toBeNull();
      host.notice.set('retrying_withdrawal');
      host.result.set('elsewhere_not_saved');
      await render();
      expect(region('result')).toBe(line);
      expect(text('consent-result')).toBe(
        'An answer you gave in another meeting is not saved yet — retrying.',
      );
      // The live retry is not hidden by it.
      expect(said(region('foot-notice'))).toBe(
        'Not saved yet — retrying. Recording stops as soon as this is saved.',
      );
      const close = must('consent-result-dismiss');
      expect(close.textContent?.trim()).toBe('OK');
      expect(close.getAttribute('aria-describedby')).toBe(line?.id);
      close.click();
      expect(host.dismissed).toBe(1);
      await render();
      expect(said(region('result'))).toBe('');
      expect(el('consent-result-dismiss')).toBeNull();
    });

    it('R4.m3 closing the last result never drops the keyboard to the page: it goes to the prompt title, or the result line', async () => {
      const active = () => root().ownerDocument.activeElement as HTMLElement;
      // A next result: focus stays on the same OK.
      host.result.set('gone');
      host.next = 'not_saved';
      await render();
      must('consent-result-dismiss').focus();
      must('consent-result-dismiss').click();
      await render();
      expect(active()).toBe(must('consent-result-dismiss'));
      // The last one, prompt open: to the prompt's title.
      host.next = undefined;
      must('consent-result-dismiss').click();
      await render();
      expect(active()).not.toBe(root().ownerDocument.body);
      expect(active().tagName).toBe('H2');
      // The last one, prompt closed: to the result line itself.
      await set({ request: undefined, mine: 'series', recording: 'off' });
      host.result.set('gone');
      await render();
      must('consent-result-dismiss').focus();
      must('consent-result-dismiss').click();
      await render();
      expect(active()).toBe(region('result'));
    });

    it('R3: a result alone keeps the element on screen (not data-empty)', async () => {
      await set({ request: undefined, mine: 'series', recording: 'off' });
      expect(consent().hasAttribute('data-empty')).toBe(true);
      host.result.set('gone');
      await render();
      expect(consent().hasAttribute('data-empty')).toBe(false);
      expect(text('consent-result')).toBe(
        'Your answer was not saved: this meeting is no longer available.',
      );
    });
  });

  it('the "can’t be shown" line says "Recording stays off." only when it is known to be off', async () => {
    const wording = consentRequest('series', consentDisclosure('de'));
    const unverified = { ...consentRequest('series'), unverified: true };
    const cases: [IMeetingConsentState['recording'], boolean][] = [
      ['off', true],
      ['waiting', true],
      ['failed', true],
      ['starting', false],
      ['recording', false],
      ['stopping', false],
      ['unknown', false],
    ];
    for (const [recording, off] of cases) {
      await set({ request: wording, recording });
      expect(text('consent-problem'), recording).toBe(
        off
          ? "We can't show the recording request in this version of the app. Recording stays off."
          : "We can't show the recording request in this version of the app.",
      );
      await set({ request: unverified, recording });
      expect(text('consent-problem'), recording).toBe(
        off
          ? "The recording request can't be shown right now. Recording stays off."
          : "The recording request can't be shown right now.",
      );
    }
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

  describe('with the client (notice, pending, unverified)', () => {
    const choices = () =>
      Array.from(
        root().querySelectorAll<HTMLButtonElement>(
          'sneat-meeting-consent .choices button',
        ),
      );

    it('says the notice in the prompt’s foot, beside the answers', async () => {
      host.notice.set('changed');
      await render();
      const n = must('consent-notice');
      expect(n.getAttribute('role')).toBe('status');
      expect(n.closest('.foot')).not.toBeNull();
      expect(text('consent-notice')).toBe(
        'Your answer was not saved. The recording request changed. Please read it again.',
      );
      expect(
        root().querySelectorAll('[data-testid="consent-notice"]').length,
      ).toBe(1);
    });

    it('says the notice alone when no prompt is open', async () => {
      await set({ mine: 'series', recording: 'off' });
      const consent = root().querySelector(
        'sneat-meeting-consent',
      ) as HTMLElement;
      expect(consent.hasAttribute('data-empty')).toBe(true);
      host.notice.set('retrying');
      await render();
      expect(consent.hasAttribute('data-empty')).toBe(false);
      expect(el('consent')).toBeNull();
      expect(text('consent-notice')).toBe(
        'Not saved yet — retrying. Recording stays off.',
      );
      host.notice.set(undefined);
      await render();
      expect(consent.hasAttribute('data-empty')).toBe(true);
      expect(consent.hidden).toBe(false);
    });

    it('a withdrawal retried while the call records says recording stops once saved', async () => {
      await set({ mine: 'series', recording: 'recording' });
      host.notice.set('retrying');
      await render();
      expect(text('consent-notice')).toBe(
        'Not saved yet — retrying. Recording stops as soon as this is saved.',
      );
      await set({ mine: 'withdrawn', recording: 'stopping' });
      await render();
      expect(text('consent-notice')).toBe(
        'Not saved yet — retrying. Recording stops as soon as this is saved.',
      );
      await set({ mine: 'withdrawn', recording: 'off' });
      await render();
      expect(text('consent-notice')).toBe(
        'Not saved yet — retrying. Recording stays off.',
      );
    });

    it('pending: no answer can be pressed, but the way out stays (m5)', async () => {
      host.pending.set(true);
      await render();
      expect(choices().length).toBe(4);
      expect(
        choices()
          .filter((b) => !b.classList.contains('quiet'))
          .every((b) => b.disabled),
      ).toBe(true);
      expect(must('consent-later').hasAttribute('disabled')).toBe(false);
      host.pending.set(false);
      await render();
      expect(choices().some((b) => b.disabled)).toBe(false);
    });

    it('pending: withdrawing from every call can replace a "no" to one call (m5)', async () => {
      await set({ mine: 'series', recording: 'recording' });
      host.changing.set(true);
      host.pending.set(true);
      await render();
      expect(must('consent-withdraw-series').hasAttribute('disabled')).toBe(
        false,
      );
      expect(must('consent-withdraw-call').hasAttribute('disabled')).toBe(true);
      expect(must('consent-keep').hasAttribute('disabled')).toBe(false);
    });

    it('a yes in force with a request that cannot be shown can still be taken back (M3)', async () => {
      await set({
        mine: 'series',
        recording: 'recording',
        request: { ...consentRequest('series'), unverified: true },
      });
      // "Change my answer" is there.
      must('consent-change').click();
      await render();
      expect(host.changing()).toBe(true);
      expect(choices().map((b) => b.dataset['testid'])).toEqual([
        'consent-withdraw-call',
        'consent-withdraw-series',
        'consent-keep',
      ]);
      must('consent-withdraw-series').click();
      await render();
      expect(host.withdrawals.length).toBe(1);
      expect(host.withdrawals[0].scope).toEqual({ kind: 'series' });
    });

    it('a new notice gives the buttons back after a press', async () => {
      must('consent-series').click();
      await render();
      expect(choices().every((b) => b.disabled)).toBe(true);
      host.notice.set('changed');
      await render();
      expect(choices().some((b) => b.disabled)).toBe(false);
    });

    it('an unverified request: "can’t be shown right now", no answer, no mismatch report', async () => {
      const error = vi
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      await set({ request: { ...consentRequest('series'), unverified: true } });
      expect(el('consent')).toBeNull();
      expect(text('consent-problem')).toBe(
        "The recording request can't be shown right now. Recording stays off.",
      );
      expect(choices().length).toBe(0);
      expect(host.mismatches).toEqual([]);
      expect(error).not.toHaveBeenCalled();
    });

    it('an unknown asker is named neutrally', async () => {
      await set({ request: { ...consentRequest('series'), askedBy: '' } });
      expect(must('consent').querySelector('.body')?.textContent?.trim()).toBe(
        'Someone in this group has asked to record the calls of Morning builders.',
      );
    });
  });
});

// WebKit reports "ResizeObserver loop completed with undelivered
// notifications" when the observer's own callback changes what it observes
// (measure() toggles data-flow, the compact class and max-height, and sets
// signals that re-render the text). The callback only schedules one
// measure for the next animation frame.
describe('MeetingConsentComponent text measure', () => {
  const callbacks: (() => void)[] = [];
  const frames = new Map<number, FrameRequestCallback>();
  let next = 0;
  const flushFrames = () => {
    const due = [...frames.values()];
    frames.clear();
    due.forEach((f) => f(0));
  };

  beforeEach(() => {
    callbacks.length = 0;
    frames.clear();
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: () => void) {
          callbacks.push(cb);
        }
        observe(): void {
          /* the test calls the callback itself */
        }
        disconnect(): void {
          /* nothing to stop */
        }
      },
    );
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((f) => {
      frames.set(++next, f);
      return next;
    });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
      frames.delete(id);
    });
  });
  afterEach(() => {
    TestBed.resetTestingModule();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('measures in the next frame, once, never inside the observer callback', async () => {
    TestBed.configureTestingModule({});
    const fixture = TestBed.createComponent(HostComponent);
    document.body.appendChild(fixture.nativeElement);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const consent = fixture.debugElement.children
      .map((d) => d.componentInstance)
      .find((c) => c instanceof MeetingConsentComponent) as unknown as {
      measure: () => void;
    };
    expect(consent).toBeDefined();
    expect(callbacks.length).toBeGreaterThan(0);
    const measure = vi.spyOn(consent, 'measure');
    const observed = callbacks[callbacks.length - 1];
    observed();
    observed();
    expect(measure).not.toHaveBeenCalled();
    flushFrames();
    expect(measure).toHaveBeenCalledTimes(1);
    observed();
    fixture.nativeElement.remove();
    fixture.destroy();
    flushFrames();
    expect(measure).toHaveBeenCalledTimes(1);
  });
});
