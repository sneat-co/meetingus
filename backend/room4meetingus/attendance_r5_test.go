package room4meetingus

import (
	"fmt"
	"slices"
	"testing"
	"time"

	c "github.com/sneat-co/meetingus/backend/contract4meetingus"
)

// lateRoom is a 1:1 room whose epoch is closed and whose evidence is Final:
// the customer has one session and the mentor has mentorSessions short ones,
// all received on time. cutoff is the close plus the settle margin.
type lateRoom struct {
	*probeRoom
	closed GateRecord
	cutoff time.Time
}

func newLateRoom(t *testing.T, mentorSessions int) *lateRoom {
	r := newProbeRoom(t)
	e := r.e
	e.clk.Set(tStart)
	e.mustApply(r.in("cust1", "sessCust", 1, 0, 0, false))
	for i := range mentorSessions {
		id, at := fmt.Sprintf("sM%03d", i), time.Duration(i)*10*time.Millisecond
		e.mustApply(r.in("ment1", id, 1, at, 0, false))
		e.mustApply(r.in("ment1", id, 1, at, at+time.Second, true))
	}
	e.clk.Set(tStart.Add(20 * time.Minute))
	e.mustApply(r.in("cust1", "sessCust", 1, 0, 20*time.Minute, true))
	closed := r.closeRoom()
	return &lateRoom{probeRoom: r, closed: closed, cutoff: closed.ClosedAt.Add(AttendanceSettleMargin)}
}

// read reads the attendance once the epoch can be Final.
func (r *lateRoom) read() c.MeetingAttendance {
	r.e.clk.Set(settled(*r.closed.ClosedAt))
	return r.e.mustAttendance()
}

// Exception to the rule that a late session does not change Final: ingestion that leaves
// evidence the reader cannot attribute to a session (a stored anomaly, an
// overflow, a leave without a join instant) turns Final off, for good, when
// it is received after the cutoff; received before it, it blocks Final too.
func TestAttendanceLateAnomaliesTurnFinalOffThroughApplyConnection(t *testing.T) {
	const late, onTime = time.Hour, -time.Minute // relative to the cutoff
	for name, tc := range map[string]struct {
		sessions int
		input    func(r *lateRoom) ConnectionInput
		lateEv   bool                           // LateEvidence when received late
		stored   func(d ConnectionsRecord) bool // the evidence the ingestion left
	}{
		"join at ClosesAt (join_after_close)": {0, func(r *lateRoom) ConnectionInput {
			in := r.in("ment1", "sLate", 1, 0, 0, false)
			in.JoinedAt = r.e.gate(1).ClosesAt
			return in
		}, true, func(d ConnectionsRecord) bool { return slices.Contains(d.Anomalies, AnomalyJoinAfterClose) }},
		"join past its token expiry (join_unattributed)": {0, func(r *lateRoom) ConnectionInput {
			return r.in("ment1", "sLate", 1, 30*time.Minute, 0, false)
		}, true, func(d ConnectionsRecord) bool { return slices.Contains(d.Anomalies, AnomalyJoinUnattributed) }},
		"the 257th session of one alias (overflow)": {MaxSessionsPerAlias, func(r *lateRoom) ConnectionInput {
			return r.in("ment1", "sOver", 1, 300*time.Millisecond, 0, false)
		}, false, func(d ConnectionsRecord) bool { return d.OverflowEvents == 1 && len(d.Sessions) == MaxSessionsPerAlias }},
		"a leave with no join instant (join_unknown)": {0, func(r *lateRoom) ConnectionInput {
			in := r.in("ment1", "sLate", 1, 0, 25*time.Minute, true)
			in.JoinedAt = time.Time{}
			return in
		}, false, func(d ConnectionsRecord) bool { return slices.Contains(d.Gaps(), GapJoinUnknown) }},
	} {
		t.Run(name, func(t *testing.T) {
			base := newLateRoom(t, tc.sessions)
			before := base.read()
			if !before.Final || before.LateEvidence {
				t.Fatalf("the settled room is not final: %+v", before)
			}
			base.e.clk.Set(base.cutoff.Add(late))
			base.e.mustApply(tc.input(base))
			if d, _ := base.e.conns(base.alias["ment1"]); !tc.stored(d) {
				t.Fatalf("stored evidence: %+v", d)
			}
			after := base.read()
			if after.Final || after.LateEvidence != tc.lateEv || after.Revision == before.Revision ||
				len(after.Intervals) != len(before.Intervals) {
				t.Fatalf("late: %+v (before %+v)", after, before)
			}

			// the control: the same ingestion before the cutoff blocks Final too
			ctl := newLateRoom(t, tc.sessions)
			ctl.e.clk.Set(ctl.cutoff.Add(onTime))
			ctl.e.mustApply(tc.input(ctl))
			if a := ctl.read(); a.Final || a.LateEvidence {
				t.Fatalf("on time: %+v", a)
			}
		})
	}
}

// The readback instant is a term of the token: two reads that differ only in
// the instant of the latest readback have different revisions.
func TestAttendanceRevisionCoversReadbackInstant(t *testing.T) {
	read := func(at time.Duration) int64 {
		e := newEnv(t)
		f := cleanFixture()
		f.docs[1][1].Readback = &ReadbackFact{At: tStart.Add(at), Shown: []int{}}
		f.store(e)
		return e.mustAttendance().Revision
	}
	first, same := read(time.Minute), read(time.Minute)
	if first == read(2*time.Minute) {
		t.Fatal("the readback instant is not in the revision")
	}
	if first != same {
		t.Fatal("equal readbacks differ")
	}
}

// The open-connections observation is a term of the token: of two reads of
// the same open room, whose only difference is that a stored LiveSuperseded
// entry makes the open list unknown, the revisions differ. The token of the
// known list is also pinned exactly.
func TestAttendanceRevisionCoversOpenKnown(t *testing.T) {
	read := func(mut func(*attFixture)) c.MeetingAttendance {
		e := newEnv(t)
		f := openedFixture()
		mut(f)
		f.store(e)
		return e.mustAttendance()
	}
	known := read(func(*attFixture) {})
	unknown := read(func(f *attFixture) { f.gates[0].LiveSuperseded = []string{"aliasM"} })
	if !known.OpenConnectionsKnown || unknown.OpenConnectionsKnown || known.Revision == unknown.Revision {
		t.Fatalf("known %+v unknown %+v", known, unknown)
	}
	f := openedFixture()
	want := newRevision()
	want.term(revGate, 1, int64(f.gates[0].Seq))
	for _, d := range f.docs[1] {
		want.term(revOverflow, 1, 0)
		want.text(d.Alias)
		for _, s := range d.Sessions {
			want.term(revSession, 1, int64(s.Joins), int64(s.Leaves))
			want.text(d.Alias)
			want.text(s.SessionID)
		}
	}
	want.term(revOpenKnown)
	if known.Revision != want.token() {
		t.Fatalf("revision %d, want %d", known.Revision, want.token())
	}
}
