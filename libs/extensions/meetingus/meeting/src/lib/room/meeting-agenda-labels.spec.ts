import {
  agendaAt as at,
  agendaTimeline as timeline,
  runningAgenda as running,
} from '@sneat/extension-meetingus-ui/testing';
import {
  IMeetingAgendaLabels,
  MEETING_AGENDA_LABELS_DE,
  MEETING_AGENDA_LABELS_EN,
  MEETING_AGENDA_LABELS_RU,
  agendaAnnouncement,
  agendaHeadline,
  agendaName,
  agendaRowNote,
  agendaSummary,
} from './meeting-agenda-labels';
import {
  IMeetingAgendaStep,
  agendaStep,
  agendaStepKey,
} from './meeting-agenda-timeline';
import { MEETING_CONTROL_LABEL_BUDGET } from './meeting-room-view';
import { agendaVoteAnnouncement } from './meeting-agenda-vote.component';
import itemsGolden from './testdata/agenda-view-items-wire.json';
import { IMeetingAgendaView } from './meeting-agenda-wire';

const L = MEETING_AGENDA_LABELS_EN;
const names = { A: 'Maria', B: 'Daniel', C: 'Aiko', D: 'Priya' };
const text = (step: IMeetingAgendaStep, me?: string, startTime?: string) => ({
  step,
  names,
  me,
  labels: L,
  startTime,
});

describe('agenda labels', () => {
  it('every language set is complete (no silent English fallback)', () => {
    const keys = Object.keys(MEETING_AGENDA_LABELS_EN).sort();
    for (const set of [MEETING_AGENDA_LABELS_DE, MEETING_AGENDA_LABELS_RU]) {
      expect(Object.keys(set).sort()).toEqual(keys);
      for (const k of keys) {
        expect(set[k as keyof IMeetingAgendaLabels]).toBeTruthy();
      }
    }
  });

  it('keeps the words of the agenda’s button row within the phone budget', () => {
    for (const set of [
      MEETING_AGENDA_LABELS_EN,
      MEETING_AGENDA_LABELS_DE,
      MEETING_AGENDA_LABELS_RU,
    ]) {
      for (const w of [
        set.extendShort,
        set.doneShort,
        set.skipShort,
        set.pauseShort,
        set.resumeShort,
        set.topicDoneShort ?? '',
      ]) {
        expect(Array.from(w).length, `${set.lang} "${w}"`).toBeLessThanOrEqual(
          MEETING_CONTROL_LABEL_BUDGET,
        );
      }
      // The vote's two answers have a row of their own.
      for (const w of [set.approve, set.decline]) {
        expect(Array.from(w).length, `${set.lang} "${w}"`).toBeLessThanOrEqual(
          16,
        );
      }
      // "Keep going" is never the resume word (review minor 3, 4).
      expect(set.decline).not.toBe(set.resumeShort);
    }
  });

  it('words the vote as "End agenda now" / "Keep going" (design 5)', () => {
    expect([L.approve, L.decline]).toEqual(['End agenda now', 'Keep going']);
    expect([
      MEETING_AGENDA_LABELS_DE.approve,
      MEETING_AGENDA_LABELS_DE.decline,
    ]).toEqual(['Jetzt beenden', 'Weitermachen']);
    expect([
      MEETING_AGENDA_LABELS_RU.approve,
      MEETING_AGENDA_LABELS_RU.decline,
    ]).toEqual(['Закончить сейчас', 'Продолжить']);
  });

  it('says the agenda is not available when the plan source is down', () => {
    expect([
      L.unavailable,
      MEETING_AGENDA_LABELS_DE.unavailable,
      MEETING_AGENDA_LABELS_RU.unavailable,
    ]).toEqual([
      'The agenda is not available right now.',
      'Der Ablauf ist gerade nicht verfügbar.',
      'Программа встречи сейчас недоступна.',
    ]);
  });

  it('takes the review’s Russian and German fixes (minor 3, 4)', () => {
    const ru = MEETING_AGENDA_LABELS_RU;
    expect(ru.nextUp('Мария')).toBe('Дальше: Мария');
    expect(ru.master('Мария')).toBe('Ведёт встречу: Мария');
    expect(ru.rowLate).toBe('Позднее подключение');
    expect(ru.waitingForSpeaker).toBe('Ждём следующего выступающего…');
    const de = MEETING_AGENDA_LABELS_DE;
    expect(de.waitingFor(['Maria'])).toBe('Warten auf Maria…');
    for (const w of [de.waitingForSpeaker, de.rowWaiting]) {
      expect(w).not.toMatch(/^Warte\b/);
    }
  });

  it('formats names, lists and counts per language', () => {
    expect(L.waitingFor(['Maria', 'Daniel'])).toBe(
      'Waiting for Maria and Daniel…',
    );
    expect(MEETING_AGENDA_LABELS_DE.waitingFor(['Maria', 'Daniel'])).toBe(
      'Warten auf Maria und Daniel…',
    );
    expect(MEETING_AGENDA_LABELS_RU.waitingFor(['Мария', 'Даниил'])).toBe(
      'Ждём: Мария и Даниил…',
    );
    for (const set of [L, MEETING_AGENDA_LABELS_DE, MEETING_AGENDA_LABELS_RU]) {
      expect(set.duration(4, 15)).toMatch(/4.*15/);
      expect(set.duration(4, 0)).not.toMatch(/0/);
      expect(set.duration(0, 45)).not.toMatch(/^0/);
    }
  });
});

describe('agendaName', () => {
  it('says "You" for the viewer and never shows a raw id', () => {
    expect(agendaName('A', names, 'A', L)).toBe('You');
    expect(agendaName('B', names, 'A', L)).toBe('Daniel');
    expect(agendaName('X9f3', names, 'A', L)).toBe('Someone');
    expect(agendaName(undefined, names, 'A', L)).toBe('Someone');
  });
});

describe('agendaHeadline and agendaSummary', () => {
  it('names the speaker, the viewer’s own turn, and the time left', () => {
    const s = agendaStep(running(100), at(210));
    expect(agendaHeadline(text(s))).toBe("Maria's turn");
    expect(agendaSummary(text(s))).toBe("Maria's turn · 1:45 left");
    expect(agendaSummary(text(s, 'A'))).toBe('Your turn · 1:45 left');
  });

  it('puts Paused first while paused, and keeps the time (minor 15)', () => {
    const paused = agendaStep(running(100, { paused: true }), at(100));
    expect(agendaSummary(text(paused))).toBe('Paused · 3:35 left');
  });

  it('waits by name, or for "the next speaker" when the server names nobody', () => {
    const tl = running(100, {
      expected: [{ id: 'B', state: 'left' }],
    });
    expect(agendaSummary(text(agendaStep(tl, at(320))))).toBe(
      'Waiting for Daniel…',
    );
    const anon = agendaStep(
      timeline(100, { phase: 'waiting', slots: [], waitingFor: [] }),
      at(100),
    );
    expect(agendaHeadline(text(anon))).toBe('Waiting for the next speaker…');
  });

  it('says when it starts, before it starts', () => {
    const before = agendaStep(
      timeline(-170, { phase: 'not_started' }),
      at(-170),
    );
    expect(agendaSummary(text(before, undefined, '19:00'))).toBe(
      'Starts at 19:00 · in 3 min',
    );
    expect(agendaHeadline(text(before, undefined, '19:00'))).toBe(
      'Starts at 19:00 · in 3 min',
    );
    expect(agendaSummary(text(before))).toBe('Starts in 3 min');
    expect(agendaHeadline(text({ ...before, startsInMs: undefined }))).toBe(
      'Agenda',
    );
  });

  it('names the phases without a speaker', () => {
    const k = (kind: IMeetingAgendaStep['kind']) =>
      agendaSummary(text({ ...agendaStep(running(10), at(10)), kind }));
    expect(k('opening')).toBe('Opening · 0:50 left');
    expect(k('closing')).toBe('Closing · 0:50 left');
    expect(k('informal')).toBe('Open discussion');
    expect(k('extension')).toBe('Extra time');
    expect(k('ended')).toBe('The session has ended');
    // A kind this client does not know is an item, never the end.
    expect(k('break' as never)).toBe('Agenda item');
  });

  it('names a running topic by its title, with its time left (backend T1)', () => {
    const v = (itemsGolden as unknown as { view: IMeetingAgendaView }).view;
    const step = agendaStep(v.timeline, Date.parse(v.timeline.serverNow));
    expect(agendaHeadline(text(step))).toBe('Budget');
    expect(agendaSummary(text(step))).toBe('Budget · 4:59 left');
    expect(agendaSummary(text({ ...step, paused: true }))).toBe(
      'Paused · 4:59 left',
    );
    // An untitled topic still has a name, in every language.
    expect(agendaHeadline(text({ ...step, title: '' }))).toBe('Agenda item');
    for (const l of [MEETING_AGENDA_LABELS_DE, MEETING_AGENDA_LABELS_RU]) {
      expect(agendaHeadline({ step: { ...step, title: '' }, labels: l })).toBe(
        l.topic,
      );
    }
    // A host's older label set without the topic words falls back to its own heading.
    const older: IMeetingAgendaLabels = { ...L };
    delete older.topic;
    expect(
      agendaHeadline({ step: { ...step, title: '' }, labels: older }),
    ).toBe('Agenda');
  });
});

describe('agendaAnnouncement', () => {
  const tl = running(100);
  const say = (prevAt: number, nextAt: number, me?: string) =>
    agendaAnnouncement(
      agendaStep(tl, at(prevAt)),
      agendaStep(tl, at(nextAt)),
      agendaStepKey,
      { names, me, labels: L },
    );

  it('says nothing on the first render and nothing as the clock ticks', () => {
    expect(
      agendaAnnouncement(undefined, agendaStep(tl, at(100)), agendaStepKey, {
        labels: L,
      }),
    ).toBe('');
    for (let t = 100; t < 250; t++) expect(say(t, t + 1)).toBe('');
  });

  it('says each turn change once', () => {
    expect(say(314, 316)).toBe("Daniel's turn");
    expect(say(316, 317)).toBe('');
    expect(say(314, 316, 'B')).toBe('Your turn');
  });

  it('tells only the current speaker about one minute and ten seconds left, once each', () => {
    expect(say(254, 255, 'A')).toBe('One minute left in your turn');
    expect(say(255, 256, 'A')).toBe('');
    expect(say(304, 305, 'A')).toBe('10 seconds left');
    expect(say(305, 306, 'A')).toBe('');
    expect(say(254, 255, 'B')).toBe('');
    expect(say(304, 305)).toBe('');
  });

  it('says pause and resume', () => {
    const run = agendaStep(tl, at(100));
    const paused = { ...run, paused: true };
    const i = { labels: L };
    expect(agendaAnnouncement(run, paused, agendaStepKey, i)).toBe(
      'The agenda is paused',
    );
    expect(agendaAnnouncement(paused, run, agendaStepKey, i)).toBe(
      'The agenda goes on',
    );
  });
});

describe('agendaVoteAnnouncement', () => {
  const name = (id: string) => (names as Record<string, string>)[id] ?? id;
  const open = {
    status: 'open' as const,
    requestedBy: 'A',
    key: 'k1',
    voters: 3,
    approvals: 1,
    iAmVoter: true,
    iApproved: false,
    lapsesInMs: 40000,
  };
  it('says the request once and its result once; never the counts', () => {
    const i = { me: 'B', labels: L };
    expect(agendaVoteAnnouncement(undefined, open, name, i)).toBe(
      'Maria proposes to end the agenda early',
    );
    expect(
      agendaVoteAnnouncement(open, { ...open, approvals: 2 }, name, i),
    ).toBe('');
    expect(
      agendaVoteAnnouncement(open, { ...open, status: 'lapsed' }, name, i),
    ).toBe('Not everyone agreed. The agenda goes on.');
    expect(
      agendaVoteAnnouncement(open, { ...open, status: 'approved' }, name, i),
    ).toBe('Everyone agreed. The agenda ends early.');
    expect(agendaVoteAnnouncement(open, undefined, name, i)).toBe('');
    expect(
      agendaVoteAnnouncement(undefined, open, name, { me: 'A', labels: L }),
    ).toBe('You proposed to end the agenda early');
  });
});

describe('agendaRowNote', () => {
  it('words each state, and who skipped', () => {
    expect(agendaRowNote('done', '', L)).toBe('Done');
    expect(agendaRowNote('skipped', 'absent', L)).toBe(
      'Not here, moved to the end',
    );
    expect(agendaRowNote('skipped', 'master', L)).toBe(
      'Skipped, moved to the end',
    );
    expect(agendaRowNote('dropped', 'no_time', L)).toBe('No time left');
    expect(agendaRowNote('dropped', 'master', L)).toBe('Skipped');
    expect(agendaRowNote('cut', '', L)).toBe('Not reached');
    expect(agendaRowNote('waiting', '', L)).toBe('Waiting…');
    expect(agendaRowNote('upcoming', '', L)).toBe('');
    expect(agendaRowNote('current', '', L)).toBe('');
  });
});
