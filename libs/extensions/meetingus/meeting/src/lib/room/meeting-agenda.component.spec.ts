import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import {
  agendaAt as at,
  agendaIso as iso,
  agendaTimeline as timeline,
  runningAgenda as running,
} from '@sneat/ext-meeting/testing';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  IMeetingAgendaLabels,
  MEETING_AGENDA_LABELS_DE,
  MEETING_AGENDA_LABELS_EN,
} from './meeting-agenda-labels';
import { IMeetingAgendaTimeline } from './meeting-agenda-timeline';
import {
  IMeetingAgendaAction,
  MeetingAgendaComponent,
  agendaButtonName,
} from './meeting-agenda.component';

@Component({
  imports: [MeetingAgendaComponent],
  template: `
    <sneat-meeting-agenda
      [timeline]="timeline()"
      [labels]="labels()"
      [me]="me()"
      [names]="names"
      [now]="now()"
      timeZone="UTC"
      locale="en-GB"
      hourCycle="h23"
      (action)="actions.push($event)"
    />
  `,
})
class HostComponent {
  readonly timeline = signal<IMeetingAgendaTimeline>(running(100));
  readonly labels = signal<IMeetingAgendaLabels>(MEETING_AGENDA_LABELS_EN);
  readonly me = signal<string | undefined>('B');
  readonly now = signal(new Date(at(100)));
  readonly names = { A: 'Maria', B: 'Daniel', C: 'Aiko', D: 'Priya' };
  readonly actions: IMeetingAgendaAction[] = [];
}

const allowAll = {
  extend: true,
  done: true,
  skip: true,
  pause: true,
  resume: true,
  endEarlyRequest: true,
  endEarlyVote: true,
};

describe('MeetingAgendaComponent', () => {
  let fixture: ComponentFixture<HostComponent>;
  let host: HostComponent;
  const el = (id: string) =>
    fixture.nativeElement.querySelector(
      `[data-testid="${id}"]`,
    ) as HTMLElement | null;
  const text = (id: string) => el(id)?.textContent?.trim().replace(/\s+/g, ' ');
  const render = () => fixture.detectChanges();
  const at$ = (sec: number) => {
    host.now.set(new Date(at(sec)));
    render();
  };

  beforeEach(() => {
    TestBed.configureTestingModule({});
    fixture = TestBed.createComponent(HostComponent);
    host = fixture.componentInstance;
    render();
  });
  afterEach(() => TestBed.resetTestingModule());

  it('never uses the room’s client timer (D5, Fable-m14)', () => {
    const src = readFileSync(
      join(__dirname, 'meeting-agenda.component.ts'),
      'utf8',
    );
    const uses = /import[^;]*\bTimerService\b|inject\(\s*TimerService/;
    expect(src).not.toMatch(uses);
    for (const f of [
      'meeting-agenda-timeline.ts',
      'meeting-agenda-list.component.ts',
      'meeting-agenda-vote.component.ts',
    ]) {
      expect(readFileSync(join(__dirname, f), 'utf8')).not.toMatch(uses);
    }
  });

  it('shows the speaker, the time left, who is next and the summary line', () => {
    at$(210);
    const now = () =>
      Array.from(
        el('agenda-now')!.querySelectorAll('.who, .clock, .sub'),
        (e) => e.textContent?.trim(),
      );
    expect(now()).toEqual(["Maria's turn", '1:45 left', "You're next"]);
    host.me.set('D');
    render();
    expect(now()).toEqual(["Maria's turn", '1:45 left', 'Next: Daniel']);
    expect(text('agenda-summary')).toBe("Maria's turn · 1:45 left");
    expect(text('agenda-clock')).toBe('1:45 left');
    expect(el('agenda-row-tA-1')?.dataset['state']).toBe('current');
  });

  it('says "Your turn" to the speaker', () => {
    host.me.set('A');
    at$(210);
    expect(text('agenda-summary')).toBe('Your turn · 1:45 left');
  });

  it('shows no buttons without the server’s allowed flags', () => {
    expect(fixture.nativeElement.querySelector('.acts')).toBeNull();
    expect(el('agenda-end_early_request')).toBeNull();
    expect(el('agenda-end_early_approve')).toBeNull();
  });

  it('shows the allowed buttons and sends their payloads with the version and slot', () => {
    host.timeline.set(running(100, { allowed: allowAll, timelineVersion: 7 }));
    render();
    expect(
      Array.from(
        fixture.nativeElement.querySelectorAll('.acts button'),
        (b: Element) => b.textContent?.trim(),
      ),
    ).toEqual(['+60 s', "I'm done", 'Skip', 'Pause']);
    expect(el('agenda-extend')?.getAttribute('aria-label')).toBe(
      '+60 s, Add 60 seconds',
    );
    el('agenda-extend')!.click();
    render();
    expect(host.actions).toEqual([
      { kind: 'extend', timelineVersion: 7, slotId: 'tA', attempt: 1 },
    ]);
    // Busy until the server answers with a newer version.
    expect(el('agenda-done')?.hasAttribute('disabled')).toBe(true);
    expect(el('agenda-extend')?.getAttribute('aria-busy')).toBe('true');
    host.timeline.set(running(100, { allowed: allowAll, timelineVersion: 8 }));
    render();
    expect(el('agenda-done')?.hasAttribute('disabled')).toBe(false);
    el('agenda-pause')!.click();
    expect(host.actions[1]).toEqual({ kind: 'pause', timelineVersion: 8 });
  });

  it('shows Resume and the paused chip while paused', () => {
    host.timeline.set(running(100, { allowed: allowAll, paused: true }));
    render();
    expect(el('agenda-pause')).toBeNull();
    expect(text('agenda-resume')).toBe('Resume');
    expect(text('agenda-paused')).toBe('Paused');
    expect(text('agenda-summary')).toBe("Paused · Maria's turn");
  });

  it('never rewinds to an older timeline', () => {
    host.timeline.set(running(100, { timelineVersion: 5 }));
    render();
    host.timeline.set(running(100, { timelineVersion: 4, paused: true }));
    render();
    expect(el('agenda-paused')).toBeNull();
  });

  it('waits by name for a speaker not seen yet', () => {
    host.me.set('D');
    host.timeline.set(
      running(100, {
        expected: [
          { id: 'A', state: 'connected' },
          { id: 'B', state: 'left' },
        ],
      }),
    );
    at$(320);
    expect(text('agenda-summary')).toBe('Waiting for Daniel…');
    expect(el('agenda-row-tB-1')?.dataset['state']).toBe('waiting');
  });

  describe('announcements', () => {
    const live = () => text('agenda-live');

    it('says nothing at first and nothing as seconds tick', () => {
      expect(live()).toBe('');
      for (let t = 101; t < 140; t++) at$(t);
      expect(live()).toBe('');
    });

    it('says a turn change once', () => {
      at$(314);
      at$(316);
      expect(live()).toBe('Your turn');
      const said = live();
      at$(317);
      at$(330);
      expect(live()).toBe(said);
    });

    it('tells the speaker about one minute left', () => {
      host.me.set('A');
      at$(254);
      at$(255);
      expect(live()).toBe('One minute left in your turn');
    });
  });

  describe('the end-early vote', () => {
    const withVote = (over: object = {}) =>
      running(240, {
        allowed: { endEarlyVote: true, endEarlyRequest: true },
        timelineVersion: 9,
        earlyEnds: [
          {
            requestedAt: iso(230),
            requestedBy: 'A',
            lapsesAt: iso(290),
            voters: ['A', 'B', 'C'],
            approvals: ['A'],
            outcome: 'pending',
            approvedAt: null,
            effectiveAt: null,
            ...over,
          },
        ],
      });

    it('offers to propose ending early only when allowed and no vote runs', () => {
      host.timeline.set(running(100, { allowed: { endEarlyRequest: true } }));
      render();
      el('agenda-end_early_request')!.click();
      expect(host.actions).toEqual([
        { kind: 'end_early_request', timelineVersion: 1 },
      ]);
      host.timeline.set(withVote());
      at$(240);
      expect(el('agenda-end_early_request')).toBeNull();
    });

    it('shows counts only, never who agreed, and answers with the request’s key', () => {
      host.timeline.set(withVote());
      at$(240);
      expect(text('vote-count')).toBe('1 of 3 agreed');
      const vote = fixture.nativeElement.querySelector(
        'sneat-meeting-agenda-vote',
      );
      expect(vote.textContent).toContain('Maria');
      expect(vote.textContent).not.toMatch(/Daniel|Aiko|Priya|You\b/);
      expect(text('agenda-live')).toBe(
        'Maria proposes to end the agenda early',
      );
      el('agenda-end_early_approve')!.click();
      expect(host.actions).toEqual([
        {
          kind: 'end_early_approve',
          timelineVersion: 9,
          requestedAt: iso(230),
        },
      ]);
    });

    it('keeps a decline local and shows the result', () => {
      host.timeline.set(withVote());
      at$(240);
      el('agenda-end_early_decline')!.click();
      render();
      expect(host.actions[0]).toMatchObject({
        kind: 'end_early_decline',
        requestedAt: iso(230),
      });
      expect(el('agenda-end_early_approve')).toBeNull();
      host.timeline.set({
        ...withVote({ outcome: 'lapsed' }),
        timelineVersion: 10,
      });
      at$(292);
      expect(text('vote-result')).toBe(
        'Not everyone agreed. The agenda goes on.',
      );
    });
  });

  it('switches every word with the label set', () => {
    host.labels.set(MEETING_AGENDA_LABELS_DE);
    at$(210);
    expect(
      fixture.nativeElement
        .querySelector('sneat-meeting-agenda')
        .getAttribute('lang'),
    ).toBe('de');
    expect(text('agenda-summary')).toBe('Maria ist dran · noch 1:45');
  });

  it('counts down to the start before it', () => {
    host.timeline.set(
      timeline(-170, { phase: 'not_started', timelineVersion: 2 }),
    );
    at$(-170);
    expect(text('agenda-summary')).toBe('Starts at 19:00 · in 3 min');
  });
});

describe('agendaButtonName', () => {
  it('speaks the short word first, then the full name (WCAG label in name)', () => {
    expect(agendaButtonName('Skip', 'Skip Maria', 'en')).toBe('Skip Maria');
    expect(agendaButtonName('+60 s', 'Add 60 seconds', 'en')).toBe(
      '+60 s, Add 60 seconds',
    );
  });
});
