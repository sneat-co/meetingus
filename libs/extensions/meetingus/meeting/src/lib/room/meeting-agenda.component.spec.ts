import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import {
  agendaAt as at,
  agendaEarlyEnd as earlyEnd,
  agendaIso as iso,
  agendaPlanUnavailableView,
  agendaTimeline as timeline,
  agendaView,
  runningAgenda as running,
} from '@sneat/extension-meetingus-ui/testing';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  IMeetingAgendaLabels,
  MEETING_AGENDA_LABELS_DE,
  MEETING_AGENDA_LABELS_EN,
} from './meeting-agenda-labels';
import {
  IMeetingAgendaAllowed,
  IMeetingAgendaIntent,
  IMeetingAgendaPending,
  IMeetingAgendaTimeline,
  IMeetingAgendaView,
} from './meeting-agenda-timeline';
import {
  MeetingAgendaComponent,
  agendaButtonName,
} from './meeting-agenda.component';
import itemsGolden from './testdata/agenda-view-items-wire.json';

@Component({
  imports: [MeetingAgendaComponent],
  template: `
    <sneat-meeting-agenda
      [view]="view()"
      [unavailable]="unavailable()"
      [pending]="pending()"
      [labels]="labels()"
      [names]="names"
      [now]="now()"
      timeZone="UTC"
      locale="en-GB"
      hourCycle="h23"
      (adjust)="intents.push($event)"
    />
  `,
})
class HostComponent {
  readonly view = signal<IMeetingAgendaView | undefined>(
    agendaView(running(100)),
  );
  readonly unavailable = signal(false);
  readonly pending = signal<IMeetingAgendaPending | undefined>(undefined);
  readonly labels = signal<IMeetingAgendaLabels>(MEETING_AGENDA_LABELS_EN);
  readonly now = signal(new Date(at(100)));
  readonly names: Record<string, string> = {
    A: 'Maria',
    B: 'Daniel',
    C: 'Aiko',
    D: 'Priya',
    'c-u1': 'Maria',
    'c-u2': 'Daniel',
    'c-mentor1': 'Aiko',
  };
  readonly intents: IMeetingAgendaIntent[] = [];
}

const allowAll: Partial<IMeetingAgendaAllowed> = {
  extend_60: true,
  done: true,
  skip: true,
  pause: true,
  resume: true,
  early_end_propose: true,
  early_end_vote: true,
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
  const show = (
    tl: IMeetingAgendaTimeline,
    allowed: Partial<IMeetingAgendaAllowed> = {},
    viewer = 'B',
  ) => {
    host.view.set(agendaView(tl, allowed, viewer));
    render();
  };
  const get = (id: string): HTMLElement => {
    const e = el(id);
    if (!e) throw new Error(`no [data-testid="${id}"]`);
    return e;
  };
  const disabled = (id: string) => el(id)?.hasAttribute('disabled');

  beforeEach(() => {
    TestBed.configureTestingModule({});
    fixture = TestBed.createComponent(HostComponent);
    host = fixture.componentInstance;
    render();
  });
  afterEach(() => TestBed.resetTestingModule());

  it('never uses the room’s client timer (D5, Fable-m14)', () => {
    const uses = /import[^;]*\bTimerService\b|inject\(\s*TimerService/;
    for (const f of [
      'meeting-agenda.component.ts',
      'meeting-agenda-timeline.ts',
      'meeting-agenda-wire.ts',
      'meeting-agenda-client.ts',
      'meeting-agenda-list.component.ts',
      'meeting-agenda-now.component.ts',
      'meeting-agenda-vote.component.ts',
    ]) {
      expect(readFileSync(join(__dirname, f), 'utf8')).not.toMatch(uses);
    }
  });

  it('shows the speaker, the time left, who is next and the summary line', () => {
    at$(210);
    const now = () =>
      Array.from(
        get('agenda-now').querySelectorAll('.who, .clock, .sub'),
        (e) => e.textContent?.trim(),
      );
    expect(now()).toEqual(["Maria's turn", '1:45 left', "You're next"]);
    show(running(100), {}, 'D');
    expect(now()).toEqual(["Maria's turn", '1:45 left', 'Next: Daniel']);
    expect(text('agenda-summary')).toBe(
      "Maria's turn · 1:45 left Next: Daniel",
    );
    expect(text('agenda-clock')).toBe('1:45 left');
    expect(el('agenda-row-tA-1')?.dataset['state']).toBe('current');
  });

  describe('a topic (an agenda item, backend T1)', () => {
    const items = itemsGolden as unknown as {
      view: IMeetingAgendaView;
      skipApplied: { view: IMeetingAgendaView };
    };
    const showGolden = (
      v: IMeetingAgendaView,
      allowed?: Partial<IMeetingAgendaAllowed>,
    ) => {
      host.view.set(
        allowed ? { ...v, allowed: { ...v.allowed, ...allowed } } : v,
      );
      host.now.set(new Date(v.timeline.serverNow));
      render();
    };
    const now = () =>
      Array.from(
        get('agenda-now').querySelectorAll('.who, .clock, .sub'),
        (e) => e.textContent?.trim(),
      );

    it('shows the topic’s title, its countdown and the next item, never "The session has ended"', () => {
      showGolden(items.view);
      expect(now()).toEqual(['Budget', '4:59 left', 'Next: Hiring']);
      expect(text('agenda-summary')).toBe('Budget · 4:59 left Next: Hiring');
      expect(fixture.nativeElement.textContent).not.toContain(
        'The session has ended',
      );
      expect(
        fixture.nativeElement
          .querySelector('sneat-meeting-agenda')
          .getAttribute('data-kind'),
      ).toBe('topic');
    });

    it('lists the items by title, with who presents them', () => {
      showGolden(items.view);
      const row = (key: string) => get(`agenda-row-${key}`);
      expect(row('item-budget-1').dataset['state']).toBe('current');
      expect(row('item-budget-1').querySelector('.who')?.textContent).toContain(
        'Budget',
      );
      expect(row('item-budget-1').querySelector('.tag')?.textContent).toBe(
        'Maria',
      );
      expect(row('item-hiring-1').querySelector('.tag')).toBeNull();
      expect(row('item-aob-1').textContent).toContain('Any other business');
      expect(row('item-aob-1').querySelector('.dur')?.textContent).toBe('3:00');
    });

    it('offers the server’s allowed actions on a topic, worded for an item', () => {
      // The golden's master view after a skip allows extend, done, skip, pause.
      showGolden(items.skipApplied.view);
      expect(now()).toEqual([
        'Hiring',
        '4:00 left',
        'Next: Any other business',
      ]);
      expect(
        Array.from(
          fixture.nativeElement.querySelectorAll('.acts button'),
          (b: Element) => b.textContent?.trim(),
        ),
      ).toEqual(['+60 s', 'Done', 'Skip', 'Pause']);
      expect(el('agenda-done')?.getAttribute('aria-label')).toBe(
        'Done, go to the next item',
      );
      expect(el('agenda-skip')?.getAttribute('aria-label')).toBe('Skip Hiring');
      get('agenda-done').click();
      expect(host.intents).toEqual([
        { kind: 'done', basedOnSlot: { id: 'item-hiring', attempt: 1 } },
      ]);
    });

    it('offers nothing the server does not allow (a member during a topic)', () => {
      showGolden(items.view);
      expect(fixture.nativeElement.querySelector('.acts')).toBeNull();
      expect(el('agenda-early_end_propose')).not.toBeNull();
    });
  });

  it('says "Your turn" to the speaker, with an accent fill', () => {
    show(running(100), {}, 'A');
    at$(210);
    const line = get('agenda-summary').querySelector('.line');
    expect(line?.textContent?.trim()).toBe('Your turn · 1:45 left');
    expect(line?.classList).toContain('mine');
    expect(get('agenda-now').querySelector('.who.mine')).not.toBeNull();
  });

  it('shows no buttons without the server’s allowed flags', () => {
    expect(fixture.nativeElement.querySelector('.acts')).toBeNull();
    expect(fixture.nativeElement.querySelector('.more')).toBeNull();
    expect(el('agenda-vote-approve')).toBeNull();
  });

  it('emits wire intents with the shown slot', () => {
    show(running(100, { timelineVersion: 7 }), allowAll);
    expect(
      Array.from(
        fixture.nativeElement.querySelectorAll('.acts button'),
        (b: Element) => b.textContent?.trim(),
      ),
    ).toEqual(['+60 s', "I'm done", 'Skip', 'Pause']);
    expect(el('agenda-extend_60')?.getAttribute('aria-label')).toBe(
      '+60 s, Add 60 seconds',
    );
    get('agenda-extend_60').click();
    get('agenda-pause').click();
    expect(host.intents).toEqual([
      { kind: 'extend_60', basedOnSlot: { id: 'tA', attempt: 1 } },
      { kind: 'pause' },
    ]);
  });

  it('stays busy until its own outcome arrives, not on any timeline change (minor 8)', () => {
    show(running(100, { timelineVersion: 7 }), allowAll);
    host.pending.set({ kind: 'extend_60' });
    render();
    expect(disabled('agenda-done')).toBe(true);
    expect(el('agenda-extend_60')?.getAttribute('aria-busy')).toBe('true');
    expect(el('agenda-done')?.getAttribute('aria-busy')).toBeNull();
    // Someone else's change moves the version: still busy.
    show(running(100, { timelineVersion: 8 }), allowAll);
    expect(disabled('agenda-done')).toBe(true);
    host.pending.set(undefined);
    render();
    expect(disabled('agenda-done')).toBe(false);
  });

  it('keeps the time while paused and offers Resume', () => {
    show(running(100, { paused: true }), allowAll);
    expect(el('agenda-pause')).toBeNull();
    expect(text('agenda-resume')).toBe('Resume');
    expect(text('agenda-paused')).toBe('Paused');
    expect(text('agenda-clock')).toBe('3:35 left');
    expect(
      get('agenda-summary').querySelector('.line')?.textContent?.trim(),
    ).toBe('Paused · 3:35 left');
  });

  it('offers the master seat only as the server allows', () => {
    expect(el('agenda-master_set')).toBeNull();
    show(running(100), { master_set: true });
    expect(text('agenda-master_set')).toBe('Become meeting master');
    get('agenda-master_set').click();
    expect(host.intents).toEqual([{ kind: 'master_set' }]);
    show(running(100, { master: 'B' }), { master_release: true });
    expect(el('agenda-master_set')).toBeNull();
    expect(text('agenda-master_release')).toBe('Release meeting master');
    expect(
      fixture.nativeElement.querySelector('.master')?.textContent,
    ).toContain('Meeting master: You');
  });

  it('renders the view it is given (the client orders the answers)', () => {
    show(running(100, { timelineVersion: 5 }));
    show(running(100, { timelineVersion: 4, paused: true }));
    expect(el('agenda-paused')).not.toBeNull();
  });

  it('waits by name for a speaker not seen yet', () => {
    show(
      running(100, {
        expected: [
          { id: 'A', state: 'connected' },
          { id: 'B', state: 'left' },
        ],
      }),
      {},
      'D',
    );
    at$(320);
    expect(
      get('agenda-summary').querySelector('.line')?.textContent?.trim(),
    ).toBe('Waiting for Daniel…');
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
      show(running(100), {}, 'A');
      at$(254);
      at$(255);
      expect(live()).toBe('One minute left in your turn');
    });
  });

  describe('the end-early vote', () => {
    const withVote = (over: object = {}) =>
      running(240, { timelineVersion: 9, earlyEnds: [earlyEnd(230, over)] });

    it('offers to propose ending early as a button only when allowed and no vote runs', () => {
      show(running(100), { early_end_propose: true });
      const b = get('agenda-early_end_propose');
      expect(b.closest('.more')).not.toBeNull();
      expect(b.textContent?.trim()).toBe('Propose to end early');
      b.click();
      expect(host.intents).toEqual([
        { kind: 'early_end_propose', basedOnVersion: 1 },
      ]);
      show(withVote(), { early_end_propose: true, early_end_vote: true });
      at$(240);
      expect(el('agenda-early_end_propose')).toBeNull();
    });

    it('shows counts only, never who agreed, and answers the request with two equal real votes', () => {
      show(withVote(), { early_end_vote: true });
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
      expect(text('agenda-vote-approve')).toBe('End agenda now');
      expect(text('agenda-vote-decline')).toBe('Keep going');
      get('agenda-vote-decline').click();
      get('agenda-vote-approve').click();
      expect(host.intents).toEqual([
        { kind: 'early_end_vote', vote: 'decline', requestedAt: iso(230) },
        { kind: 'early_end_vote', vote: 'approve', requestedAt: iso(230) },
      ]);
    });

    it('marks the vote in flight busy, and shows the server’s result (M9)', () => {
      show(withVote(), { early_end_vote: true });
      at$(240);
      host.pending.set({ kind: 'early_end_vote', vote: 'decline' });
      render();
      expect(el('agenda-vote-decline')?.getAttribute('aria-busy')).toBe('true');
      expect(el('agenda-vote-approve')?.getAttribute('aria-busy')).toBeNull();
      expect(disabled('agenda-vote-approve')).toBe(true);
      host.pending.set(undefined);
      show(withVote({ outcome: 'declined', declinedAt: iso(241) }));
      at$(242);
      expect(text('vote-result')).toBe(
        'Not everyone agreed. The agenda goes on.',
      );
    });

    it('takes everything from the server after a reload: my approval, whether I may vote', () => {
      show(withVote({ approvals: ['A', 'B'] }), { early_end_vote: false });
      at$(240);
      expect(text('vote-count')).toBe('2 of 3 agreed');
      expect(text('vote-mine')).toBe('You agreed');
      expect(el('agenda-vote-approve')).toBeNull();
      show(withVote(), { early_end_vote: false }, 'C');
      expect(el('agenda-vote-approve')).toBeNull();
      expect(el('vote-mine')).toBeNull();
    });

    it('keeps counting down while the agenda is paused', () => {
      show(
        running(240, {
          paused: true,
          pausedAt: iso(235),
          effectiveNow: iso(235),
          earlyEnds: [earlyEnd(230)],
        }),
      );
      at$(240);
      expect(
        fixture.nativeElement.querySelector('.meta')?.textContent,
      ).toContain('Closes in 0:50');
      at$(260);
      expect(
        fixture.nativeElement.querySelector('.meta')?.textContent,
      ).toContain('Closes in 0:30');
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
    expect(
      get('agenda-summary').querySelector('.line')?.textContent?.trim(),
    ).toBe('Maria ist dran · noch 1:45');
  });

  describe('plan_unavailable (decision 16)', () => {
    const buttons = () =>
      fixture.nativeElement.querySelectorAll('button').length as number;

    it('a planUnavailable view: the line, the list read-only, no action at all', () => {
      // Even flags the server would never send with it offer nothing.
      host.view.set({
        ...agendaPlanUnavailableView(running(100, { master: 'A' })),
        allowed: agendaView(running(100), { ...allowAll, master_set: true })
          .allowed,
      });
      render();
      expect(text('agenda-unavailable')).toBe(
        'The agenda is not available right now.',
      );
      expect(buttons()).toBe(0);
      expect(el('agenda-now')).toBeNull();
      expect(el('agenda-row-tA-1')).not.toBeNull();
      expect(
        fixture.nativeElement
          .querySelector('sneat-meeting-agenda')
          .getAttribute('data-kind'),
      ).toBe('unavailable');
    });

    it('a plan_unavailable body (no view): only the line', () => {
      host.view.set(undefined);
      host.unavailable.set(true);
      render();
      expect(text('agenda-unavailable')).toBe(
        'The agenda is not available right now.',
      );
      expect(buttons()).toBe(0);
      expect(
        fixture.nativeElement.querySelector('[data-testid^="agenda-row-"]'),
      ).toBeNull();
    });

    it('the client’s unavailable hides every action of a held view, in every language', () => {
      show(running(240, { earlyEnds: [earlyEnd(230)] }), allowAll);
      expect(buttons()).toBeGreaterThan(0);
      host.unavailable.set(true);
      host.labels.set(MEETING_AGENDA_LABELS_DE);
      render();
      expect(text('agenda-unavailable')).toBe(
        'Der Ablauf ist gerade nicht verfügbar.',
      );
      expect(buttons()).toBe(0);
      expect(el('agenda-vote-approve')).toBeNull();
      host.unavailable.set(false);
      render();
      expect(el('agenda-unavailable')).toBeNull();
      expect(buttons()).toBeGreaterThan(0);
    });

    it('no view and not unavailable: nothing but the heading', () => {
      host.view.set(undefined);
      render();
      expect(el('agenda-unavailable')).toBeNull();
      expect(buttons()).toBe(0);
      expect(el('agenda-now')).toBeNull();
    });
  });

  it('says when it starts, with the countdown, before it', () => {
    show(timeline(-170, { phase: 'not_started', timelineVersion: 2 }));
    at$(-170);
    expect(
      get('agenda-summary').querySelector('.line')?.textContent?.trim(),
    ).toBe('Starts at 19:00 · in 3 min');
    expect(get('agenda-now').querySelector('.who')?.textContent?.trim()).toBe(
      'Starts at 19:00 · in 3 min',
    );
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
