import {
  AGENDA_T0 as T0,
  AGENDA_WIRE_GOLDEN as WIRE,
  AGENDA_WIRE_GOLDEN_JSON,
  agendaAt as at,
  agendaEarlyEnd as earlyEnd,
  agendaIso as iso,
  agendaPlan as plan,
  agendaSlot as slot,
  agendaTimeline as timeline,
  runningAgenda as running,
} from '@sneat/extension-meetingus-ui/testing';
import {
  IMeetingAgendaEarlyEnd,
  IMeetingAgendaTimeline,
  RESULT_SHOWN_MS,
  agendaIntent,
  agendaRows,
  agendaStep,
  agendaStepKey,
  formatAgendaClock,
  meetingClockOffset,
} from './meeting-agenda-timeline';

describe('agendaStep', () => {
  describe('the server wire shape', () => {
    it('mirrors the pinned golden bytes field for field', () => {
      expect(WIRE).toEqual(JSON.parse(AGENDA_WIRE_GOLDEN_JSON));
      expect(WIRE.pauseEndsAt).toBe('2026-11-12T19:05:50.000Z');
      expect(WIRE.next).toEqual({ slotId: 'tB', ownerId: 'B' });
    });

    it('reads the pinned golden timeline: paused in A’s turn, frozen at pausedAt', () => {
      for (const later of [0, 5000, 600000]) {
        const s = agendaStep(WIRE, Date.parse(WIRE.serverNow) + later);
        expect(s).toMatchObject({
          kind: 'turn',
          speaker: 'A',
          index: 1,
          slotKey: 'tA#1',
          paused: true,
          remainingMs: 180000,
          elapsedMs: 20000,
          next: 'B',
          provisional: false,
        });
      }
      expect(
        agendaRows(WIRE, agendaStep(WIRE, T0)).map((r) => r.state),
      ).toEqual(['done', 'current', 'upcoming', 'upcoming']);
    });
  });

  describe('a running turn', () => {
    const tl = running(100);
    it('counts down the server’s current slot', () => {
      expect(agendaStep(tl, at(100))).toMatchObject({
        kind: 'turn',
        speaker: 'A',
        remainingMs: 215000,
        elapsedMs: 40000,
        next: 'B',
      });
      expect(agendaStep(tl, at(314.5)).remainingMs).toBe(500);
    });

    it('adds the clock offset to the device time', () => {
      const deviceAhead = 7000;
      const offset = meetingClockOffset(tl, at(100) + deviceAhead);
      expect(offset).toBe(-deviceAhead);
      expect(agendaStep(tl, at(150) + deviceAhead, offset).remainingMs).toBe(
        165000,
      );
    });

    it('never reads earlier than the server did (a device clock behind adds no time)', () => {
      expect(agendaStep(tl, at(40)).remainingMs).toBe(215000);
    });

    it('moves to the projected next turn when its owner was connected, as provisional', () => {
      const s = agendaStep(tl, at(320));
      expect(s).toMatchObject({
        kind: 'turn',
        speaker: 'B',
        slotKey: 'tB#1',
        remainingMs: 250000,
        provisional: true,
        next: 'C',
      });
    });

    it('never names a speaker the server may still skip: "Waiting for B"', () => {
      const away = running(100, {
        expected: [
          { id: 'A', state: 'connected' },
          { id: 'B', state: 'left' },
          { id: 'C', state: 'connected' },
          { id: 'D', state: 'absent' },
        ],
      });
      const s = agendaStep(away, at(320));
      expect(s).toMatchObject({
        kind: 'waiting',
        waitingFor: ['B'],
        provisional: true,
      });
      expect(s.speaker).toBeUndefined();
      expect(agendaStep(away, at(830))).toMatchObject({
        kind: 'waiting',
        waitingFor: ['D'],
      });
      // The rows show who is waited for, not "current".
      const rows = agendaRows(away, agendaStep(away, at(320)));
      expect(rows.find((r) => r.slot.id === 'tB')?.state).toBe('waiting');
      expect(rows.find((r) => r.slot.id === 'tA')?.state).toBe('done');
    });

    it('treats an unknown owner as not seen', () => {
      const noEvidence = running(100, { expected: [] });
      expect(agendaStep(noEvidence, at(320)).kind).toBe('waiting');
    });

    it('shows the opening and the closing as they come', () => {
      expect(agendaStep(running(10), at(10))).toMatchObject({
        kind: 'opening',
        remainingMs: 50000,
        next: 'A',
      });
      expect(agendaStep(running(1100), at(1100))).toMatchObject({
        kind: 'closing',
        remainingMs: 100000,
        next: undefined,
      });
    });

    it('says when the viewer is next', () => {
      expect(agendaStep(tl, at(100), 0, 'B').next).toBe('B');
    });

    it('keeps the step key stable when the server inserts a slot before it', () => {
      const before = agendaStep(running(400), at(400));
      const inserted = running(400, {
        slots: [
          ...plan().slice(0, 1),
          slot('tX', 'turn', 'X', 60, 60, 'skipped', { skipReason: 'absent' }),
          ...plan().slice(1),
        ],
      });
      const after = agendaStep(inserted, at(400));
      expect(after.index).not.toBe(before.index);
      expect(agendaStepKey(after)).toBe(agendaStepKey(before));
    });
  });

  describe('a provisional boundary of the server', () => {
    it('is provisional until its provisionalUntil passes', () => {
      const tl = running(320, {
        slots: plan().map((s) =>
          s.id === 'tB'
            ? { ...s, provisional: true, provisionalUntil: iso(345) }
            : s,
        ),
      });
      expect(agendaStep(tl, at(320)).provisional).toBe(true);
      expect(agendaStep(tl, at(346)).provisional).toBe(false);
    });
  });

  describe('pause', () => {
    it('freezes at effectiveNow whatever the device clock says, and resumes on a newer timeline', () => {
      const paused = running(130, {
        paused: true,
        pausedAt: iso(120),
        effectiveNow: iso(120),
        // Projected as if resumed at pausedAt.
      });
      for (const t of [130, 500, 2000]) {
        expect(agendaStep(paused, at(t))).toMatchObject({
          kind: 'turn',
          speaker: 'A',
          paused: true,
          remainingMs: 195000,
        });
      }
      const resumed = running(200, {
        slots: plan().map((s) => (s.id === 'tA' ? { ...s, end: iso(395) } : s)),
      });
      expect(agendaStep(resumed, at(200))).toMatchObject({
        paused: false,
        remainingMs: 195000,
      });
    });
  });

  describe('waiting', () => {
    const waiting = (over: Partial<IMeetingAgendaTimeline>) =>
      timeline(100, {
        phase: 'waiting',
        currentIndex: -1,
        slots: [
          slot('open', 'opening', '', 0, 60, 'done'),
          slot('tA', 'turn', 'A', 90, 90, 'skipped', { skipReason: 'absent' }),
          slot('tB', 'turn', 'B', 120, 375),
          slot('close', 'closing', '', 1080, 1200),
        ],
        ...over,
      });

    it('waits for the person inside the grace, by name, provisionally', () => {
      const tl = waiting({
        waitingFor: ['B'],
        waitingUntil: iso(120),
        waitingReason: 'grace',
        expected: [
          { id: 'A', state: 'absent' },
          { id: 'B', state: 'absent' },
        ],
      });
      expect(agendaStep(tl, at(110))).toMatchObject({
        kind: 'waiting',
        waitingFor: ['B'],
        provisional: true,
        next: 'B',
      });
      // A stale timeline after the grace still names nobody else.
      expect(agendaStep(tl, at(130))).toMatchObject({
        kind: 'waiting',
        waitingFor: ['B'],
      });
    });

    it('waits for absent owners until the closing anchor, then closes', () => {
      const tl = waiting({
        waitingFor: ['A', 'B'],
        waitingUntil: iso(1080),
        waitingReason: 'absent',
        slots: [
          slot('open', 'opening', '', 0, 60, 'done'),
          slot('close', 'closing', '', 1080, 1200),
        ],
      });
      expect(agendaStep(tl, at(500))).toMatchObject({
        kind: 'waiting',
        waitingFor: ['A', 'B'],
        provisional: false,
      });
      expect(agendaStep(tl, at(1090))).toMatchObject({
        kind: 'closing',
        remainingMs: 110000,
      });
    });
  });

  describe('before the start', () => {
    const tl = timeline(-180, {
      phase: 'not_started',
      meetingRemainingMs: 1200000,
    });
    it('counts down to the opening and names the first speaker', () => {
      expect(agendaStep(tl, at(-180))).toMatchObject({
        kind: 'before',
        startsInMs: 180000,
        next: 'A',
      });
    });
    it('starts the opening by itself at the start, provisionally', () => {
      expect(agendaStep(tl, at(5))).toMatchObject({
        kind: 'opening',
        provisional: true,
        remainingMs: 55000,
      });
    });
    it('has no start to count to without slots', () => {
      expect(agendaStep({ ...tl, slots: [] }, at(-10))).toMatchObject({
        kind: 'before',
        startsInMs: undefined,
      });
    });
  });

  describe('late joiners and skips', () => {
    const tl = running(400, {
      slots: [
        slot('open', 'opening', '', 0, 60),
        slot('tA', 'turn', 'A', 60, 315),
        slot('tB', 'turn', 'B', 315, 315, 'skipped', { skipReason: 'absent' }),
        slot('tC', 'turn', 'C', 315, 570),
        slot('late-E', 'turn', 'E', 570, 670, 'pending', { late: true }),
        slot('tB', 'turn', 'B', 670, 925, 'pending', { attempt: 2 }),
        slot('tD', 'turn', 'D', 925, 925, 'dropped', { skipReason: 'master' }),
        slot('close', 'closing', '', 1080, 1200),
      ],
      expected: ['A', 'B', 'C', 'D', 'E'].map((id) => ({
        id,
        state: 'connected' as const,
      })),
    });

    it('follows the server’s order: the late joiner, then the moved turn', () => {
      expect(agendaStep(tl, at(400))).toMatchObject({
        speaker: 'C',
        next: 'E',
      });
      expect(agendaStep(tl, at(600))).toMatchObject({
        speaker: 'E',
        next: 'B',
      });
      expect(agendaStep(tl, at(700))).toMatchObject({
        speaker: 'B',
        slotKey: 'tB#2',
      });
    });

    it('lists each state as the server said it', () => {
      expect(
        agendaRows(tl, agendaStep(tl, at(400))).map(
          (r) => `${r.slot.id}#${r.slot.attempt}:${r.state}`,
        ),
      ).toEqual([
        'open#1:done',
        'tA#1:done',
        'tB#1:skipped',
        'tC#1:current',
        'late-E#1:upcoming',
        'tB#2:upcoming',
        'tD#1:dropped',
        'close#1:upcoming',
      ]);
    });
  });

  describe('after the agenda', () => {
    it('is open discussion once the plan is done, extra time after the end, ended after the extension', () => {
      const tl = running(1150);
      expect(agendaStep(tl, at(1210)).kind).toBe('extension');
      const informal = timeline(1205, {
        phase: 'informal',
        informal: true,
        structuredEnd: iso(1200),
        meetingRemainingMs: 0,
        slots: plan().map((s) => ({ ...s, status: 'done' as const })),
      });
      expect(agendaStep(informal, at(1205)).kind).toBe('extension');
      expect(agendaStep(informal, at(1800)).kind).toBe('ended');
      expect(agendaStep({ ...informal, phase: 'closed' }, at(1205)).kind).toBe(
        'ended',
      );
    });

    it('says the agenda ended early when a vote ended it', () => {
      const early = timeline(400, {
        phase: 'informal',
        informal: true,
        structuredEnd: iso(390),
        structuredEndedBy: 'early_end',
        slots: [
          slot('open', 'opening', '', 0, 60, 'done'),
          slot('tA', 'turn', 'A', 60, 315, 'done'),
          slot('tB', 'turn', 'B', 315, 390, 'done', { truncated: true }),
          slot('tC', 'turn', 'C', 390, 390, 'cut'),
          slot('close', 'closing', '', 390, 390, 'cut'),
        ],
      });
      const s = agendaStep(early, at(400));
      expect(s).toMatchObject({ kind: 'informal', endedEarly: true });
      expect(agendaRows(early, s).map((r) => r.state)).toEqual([
        'done',
        'done',
        'done',
        'cut',
        'cut',
      ]);
    });

    it('moves to open discussion when a stale timeline passes the structured end', () => {
      const tl = running(1150, { structuredEnd: iso(1200) });
      const end = timeline(1150, {
        ...tl,
        scheduledEnd: iso(1750),
      });
      expect(agendaStep(end, at(1250))).toMatchObject({ kind: 'informal' });
    });

    it('holds the server’s current slot at zero between slots it has not projected', () => {
      const gap = running(100, {
        slots: [
          slot('open', 'opening', '', 0, 60, 'done'),
          slot('tA', 'turn', 'A', 60, 120, 'current'),
          slot('tB', 'turn', 'B', 200, 300),
        ],
        currentIndex: 1,
      });
      expect(agendaStep(gap, at(150))).toMatchObject({
        kind: 'turn',
        speaker: 'A',
        remainingMs: 0,
        provisional: true,
      });
    });
  });

  describe('the end-early vote', () => {
    const vote = (
      over: Partial<IMeetingAgendaEarlyEnd> = {},
      tl: Partial<IMeetingAgendaTimeline> = {},
    ) =>
      running(240, {
        earlyEnds: [earlyEnd(230, { voters: ['A', 'B', 'C', 'C'], ...over })],
        ...tl,
      });

    it('is open with counts only until it lapses', () => {
      expect(agendaStep(vote(), at(240), 0, 'B').vote).toEqual({
        status: 'open',
        requestedBy: 'A',
        key: iso(230),
        voters: 3,
        approvals: 1,
        iAmVoter: true,
        iApproved: false,
        lapsesInMs: 50000,
      });
      expect(agendaStep(vote(), at(240), 0, 'A').vote?.iApproved).toBe(true);
      expect(agendaStep(vote(), at(240), 0, 'Z').vote?.iAmVoter).toBe(false);
      expect(agendaStep(vote(), at(291)).vote).toBeUndefined();
    });

    it('shows its result for a while', () => {
      const lapsed = vote({ outcome: 'lapsed' });
      expect(agendaStep(lapsed, at(295)).vote?.status).toBe('lapsed');
      expect(
        agendaStep(lapsed, at(290) + RESULT_SHOWN_MS).vote,
      ).toBeUndefined();
      const approved = vote({
        outcome: 'approved',
        approvedAt: iso(250),
        effectiveAt: iso(280),
      });
      expect(agendaStep(approved, at(260)).vote?.status).toBe('approved');
      expect(agendaStep(approved, at(320)).vote).toBeUndefined();
    });

    it('closes at once when declined, and never says who declined', () => {
      const declined = vote({ outcome: 'declined', declinedAt: iso(245) });
      const v = agendaStep(declined, at(250), 0, 'B').vote;
      expect(v?.status).toBe('declined');
      expect(Object.keys(v ?? {})).not.toContain('declinedBy');
      expect(
        agendaStep(declined, at(245) + RESULT_SHOWN_MS).vote,
      ).toBeUndefined();
    });

    it('shows nothing for a moot request', () => {
      expect(
        agendaStep(vote({ outcome: 'moot' }), at(240)).vote,
      ).toBeUndefined();
    });

    it('runs on wall time while the agenda is paused (minor 5)', () => {
      const paused = vote(
        {},
        { paused: true, pausedAt: iso(235), effectiveNow: iso(235) },
      );
      const a = agendaStep(paused, at(240));
      const b = agendaStep(paused, at(260));
      expect(a.remainingMs).toBe(b.remainingMs);
      expect(a.vote?.lapsesInMs).toBe(50000);
      expect(b.vote?.lapsesInMs).toBe(30000);
      expect(agendaStep(paused, at(291)).vote).toBeUndefined();
    });
  });
});

describe('meetingClockOffset', () => {
  it('reads the server clock at the midpoint of the round trip (minor 6)', () => {
    // Sent at 0, received at 4 s: the server said 10 s at about 2 s.
    expect(meetingClockOffset({ serverNow: iso(10) }, at(4), at(0))).toBe(8000);
  });

  it('is 0 for a timeline without a readable clock', () => {
    expect(meetingClockOffset({ serverNow: 'nope' }, at(0))).toBe(0);
    expect(meetingClockOffset({ serverNow: iso(10) }, new Date(at(4)))).toBe(
      6000,
    );
  });
});

describe('formatAgendaClock', () => {
  it('rounds up to whole seconds and never goes below 0:00', () => {
    expect(formatAgendaClock(0)).toBe('0:00');
    expect(formatAgendaClock(-500)).toBe('0:00');
    expect(formatAgendaClock(1)).toBe('0:01');
    expect(formatAgendaClock(59001)).toBe('1:00');
    expect(formatAgendaClock(105000)).toBe('1:45');
    expect(formatAgendaClock(3723000)).toBe('1:02:03');
  });
});

describe('agendaStepKey', () => {
  it('names the kind for steps without a slot', () => {
    const tl = timeline(-10, { phase: 'not_started' });
    expect(agendaStepKey(agendaStep(tl, at(-10)))).toBe('before');
    expect(
      agendaStepKey({
        ...agendaStep(tl, at(-10)),
        kind: 'waiting',
        waitingFor: ['A', 'B'],
      }),
    ).toBe('waiting:A,B');
  });
});

describe('agendaIntent', () => {
  const tl = running(100);
  const step = agendaStep(tl, at(100));
  it('carries the shown slot for skip, extend_60 and done', () => {
    for (const kind of ['skip', 'extend_60', 'done'] as const) {
      expect(agendaIntent(kind, tl, step)).toEqual({
        kind,
        basedOnSlot: { id: 'tA', attempt: 1 },
      });
    }
    // The projected next slot, when that is what the screen shows.
    expect(
      agendaIntent('skip', tl, agendaStep(tl, at(320))).basedOnSlot,
    ).toEqual({ id: 'tB', attempt: 1 });
  });

  it('carries nothing more for pause, resume and the master seat', () => {
    for (const kind of [
      'pause',
      'resume',
      'master_set',
      'master_release',
    ] as const) {
      expect(agendaIntent(kind, tl, step)).toEqual({ kind });
    }
  });

  it('carries the version for a proposal and a reorder', () => {
    const v = running(100, { timelineVersion: 7 });
    expect(agendaIntent('early_end_propose', v, step)).toEqual({
      kind: 'early_end_propose',
      basedOnVersion: 7,
    });
    expect(agendaIntent('reorder', v, step, undefined, ['C', 'B'])).toEqual({
      kind: 'reorder',
      basedOnVersion: 7,
      order: ['C', 'B'],
    });
  });

  it('answers the shown request with its requestedAt', () => {
    const v = running(240, { earlyEnds: [earlyEnd(230)] });
    expect(
      agendaIntent('early_end_vote', v, agendaStep(v, at(240)), 'decline'),
    ).toEqual({
      kind: 'early_end_vote',
      vote: 'decline',
      requestedAt: iso(230),
    });
  });
});

describe('who is next comes from the server', () => {
  it('uses the timeline’s next, never a scan of the slots', () => {
    const tl = running(100, { next: { slotId: 'tD', ownerId: 'D' } });
    expect(agendaStep(tl, at(100)).next).toBe('D');
    expect(
      agendaStep(
        timeline(-60, {
          phase: 'not_started',
          next: { slotId: 'tC', ownerId: 'C' },
        }),
        at(-60),
      ).next,
    ).toBe('C');
  });

  it('names nobody when the server’s next is null', () => {
    expect(agendaStep(running(100, { next: null }), at(100)).next).toBe(
      undefined,
    );
  });

  it('follows the server’s pending order across a boundary it has not confirmed', () => {
    const tl = running(100, {
      pending: [
        { slotId: 'tB', ownerId: 'B' },
        { slotId: 'tD', ownerId: 'D' },
        { slotId: 'tC', ownerId: 'C' },
      ],
    });
    // tB is projected current at 320; tD comes before tC in the server's order
    // but starts later in the (stale) slots, so the first pending turn after tB
    // that starts after it is named.
    expect(agendaStep(tl, at(320)).next).toBe('D');
  });
});
