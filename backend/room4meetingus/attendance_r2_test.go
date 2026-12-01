package room4meetingus

import (
	"testing"
	"time"

	c "github.com/sneat-co/meetingus/backend/contract4meetingus"
)

// Identity cross-check: the credential and admission that explain a session
// must belong to the participant. The records are altered after the fixture
// is stored, so fixture derivation cannot repair them.
func TestAttendanceKindIdentityCrossCheck(t *testing.T) {
	min := time.Minute
	base := func(live bool) kindCase {
		return kindCase{creds: []CredentialEntry{cred("a1", 1, -time.Hour, 10*time.Hour)}, adms: []AdmissionRecord{adm("a1", c.KindMember)},
			docs: []SessionFact{closedSession("s1", 1, tStart, 10*min)}, live: live}
	}
	logged := func(mut func(*CredentialEntry)) func(*env) {
		return func(e *env) {
			var cr CredentialEntry
			if !e.get(CredentialLogKey(loc, 1, "a1"), &cr) {
				t.Fatal("no credential")
			}
			mut(&cr)
			e.put(CredentialLogKey(loc, 1, "a1"), &cr)
		}
	}
	admitted := func(mut func(*AdmissionRecord)) func(*env) {
		return func(e *env) {
			var a AdmissionRecord
			if !e.get(AdmissionKey(loc, 1, "a1"), &a) {
				t.Fatal("no admission")
			}
			mut(&a)
			e.put(AdmissionKey(loc, 1, "a1"), &a)
		}
	}
	for name, tc := range map[string]struct {
		live bool
		mut  func(*env)
	}{
		"credential names the mentor's admission":    {false, logged(func(cr *CredentialEntry) { cr.AdmissionID = "mentor-adm" })},
		"credential of another user":                 {false, logged(func(cr *CredentialEntry) { cr.UserID = "ment1" })},
		"credential of another alias":                {false, logged(func(cr *CredentialEntry) { cr.Alias = "aliasM" })},
		"credential of another slot":                 {false, logged(func(cr *CredentialEntry) { cr.Slot = 2 })},
		"live credential of another user":            {true, func(e *env) { g := e.gate(1); g.Credentials[0].UserID = "ment1"; e.put(EpochKey(loc, 1), &g) }},
		"admission with another id":                  {false, admitted(func(a *AdmissionRecord) { a.ID = "mentor-adm" })},
		"admission of another epoch":                 {false, admitted(func(a *AdmissionRecord) { a.Epoch = 2 })},
		"admission of another user":                  {false, admitted(func(a *AdmissionRecord) { a.UserID = "ment1" })},
		"admission of another alias":                 {false, admitted(func(a *AdmissionRecord) { a.Alias = "aliasM" })},
		"admission of another slot":                  {false, admitted(func(a *AdmissionRecord) { a.Slot = 2 })},
		"admission of an unknown kind after storing": {false, admitted(func(a *AdmissionRecord) { a.Kind = "wizard" })},
	} {
		t.Run(name, func(t *testing.T) {
			e := newEnv(t)
			f := kindFixture(base(tc.live))
			f.store(e)
			if a := e.mustAttendance(); !a.Final || intervalKinds(a) != "s1:member" {
				t.Fatalf("the fixture is not clean: %+v", a)
			}
			tc.mut(e)
			a, err := e.attendance(attendanceSubject)
			mustFault(t, name, a, err)
		})
	}
}

// Final is settle-ready, not immutable: a later report of a leave moves the
// interval and Revision together, and the consumer reconciles.
func TestAttendanceLateLeaveAfterFinalMovesIntervalAndRevision(t *testing.T) {
	r := newProbeRoom(t)
	e := r.e
	e.clk.Set(tStart)
	e.mustApply(r.in("cust1", "sC", 1, 0, 0, false))
	e.mustApply(r.in("ment1", "sM", 1, 0, 0, false))
	e.clk.Set(tStart.Add(40 * time.Minute))
	e.mustApply(r.in("cust1", "sC", 1, 0, 40*time.Minute, true))
	e.mustApply(r.in("ment1", "sM", 1, 0, 40*time.Minute, true))
	closed := r.closeRoom()
	e.clk.Set(settled(*closed.ClosedAt))
	first := e.mustAttendance()
	mentorEnd := func(a c.MeetingAttendance) time.Time {
		for _, iv := range a.Intervals {
			if iv.SessionID == "sM" {
				return iv.End
			}
		}
		t.Fatal("no mentor interval")
		return time.Time{}
	}
	if !first.Final || len(first.Intervals) != 2 || !mentorEnd(first).Equal(tStart.Add(40*time.Minute)) {
		t.Fatalf("%+v", first)
	}
	// a duplicate report of the leave one second later, hours after Final
	e.clk.Add(5 * time.Hour)
	e.mustApply(r.in("ment1", "sM", 1, 0, 40*time.Minute+time.Second, true))
	second := e.mustAttendance()
	if !second.Final || !mentorEnd(second).Equal(tStart.Add(40*time.Minute+time.Second)) || second.Revision == first.Revision {
		t.Fatalf("an interval moved after Final without a new Revision: %+v", second)
	}
	// a report two minutes later conflicts: the evidence is no longer final
	e.mustApply(r.in("ment1", "sM", 1, 0, 42*time.Minute, true))
	third := e.mustAttendance()
	if third.Final || third.Revision == second.Revision {
		t.Fatalf("%+v", third)
	}
}

// An event received just before the cutoff and stored just after it: the
// ingest slack keeps the room from being Final until it can be in storage,
// so the first Final already has its interval.
func TestAttendanceEventInFlightAtTheCutoff(t *testing.T) {
	r := newProbeRoom(t)
	e := r.e
	e.clk.Set(tStart)
	e.mustApply(r.in("cust1", "sC", 1, 0, 0, false))
	e.mustApply(r.in("ment1", "sMA", 1, 0, 0, false))
	e.clk.Set(tStart.Add(20 * time.Minute))
	e.mustApply(r.in("ment1", "sMA", 1, 0, 20*time.Minute, true))
	e.clk.Set(tStart.Add(21 * time.Minute))
	e.enter("ment1", 3) // a second credential, slot 2
	e.clk.Set(tStart.Add(45 * time.Minute))
	e.mustApply(r.in("cust1", "sC", 1, 0, 45*time.Minute, true))
	closed := r.closeRoom()
	cutoff := closed.ClosedAt.Add(AttendanceSettleMargin)
	e.clk.Set(cutoff.Add(-200 * time.Millisecond)) // the webhook is received
	join := r.in("ment1", "sMB", 2, 21*time.Minute+10*time.Second, 0, false)
	leave := r.in("ment1", "sMB", 2, 21*time.Minute+10*time.Second, 45*time.Minute, true)
	e.clk.Set(cutoff.Add(300 * time.Millisecond)) // and stored after the cutoff
	if a := e.mustAttendance(); a.Final || len(a.Intervals) != 2 {
		t.Fatalf("final before the event could be stored: %+v", a)
	}
	e.mustApply(join)
	e.mustApply(leave)
	e.clk.Set(settled(*closed.ClosedAt))
	if a := e.mustAttendance(); !a.Final || a.LateEvidence || len(a.Intervals) != 3 {
		t.Fatalf("the in-flight event is missing from the first Final: %+v", a)
	}
}

// Documented limitation: a session a presence readback showed but whose
// webhooks never arrived, and which a later readback replaced, leaves no
// trace. Only the latest readback is stored (GateRecord.Shown), so the room
// is Final without the session. The writer's own sequence: shown, omitted,
// retired, closed.
func TestAttendanceShownThenRetiredSessionIsNotCounted(t *testing.T) {
	f := newConnFixture(t)
	e := f.e
	s := e.join(f.res) // connected on the provider; no webhook is ever delivered
	e.clk.Add(reuseAfter + 1)
	e.tick() // a readback shows the session
	g := e.gate(1)
	if len(g.Shown) != 1 || g.Shown[0].SessionID != s || g.Shown[0].Left {
		t.Fatalf("%+v", g.Shown)
	}
	// the real shown record holds a closed room back: the session lacks a leave
	closedAt := e.clk.Now()
	held := g
	held.State, held.ClosedAt = GateClosed, &closedAt
	e.put(EpochKey(loc, 1), &held)
	e.clk.Set(settled(closedAt))
	if a := e.mustAttendance(); a.Final {
		t.Fatalf("final with a shown session without a leave: %+v", a)
	}
	e.put(EpochKey(loc, 1), &g)
	e.leave(s)
	for i := 0; i < 3 && e.gate(1).Shown != nil && len(e.gate(1).Shown) != 0 || len(e.gate(1).Credentials) != 0; i++ {
		e.clk.Add(DefaultConfirmInterval + DefaultReadbackInterval)
		e.tick() // omitted, then retired
	}
	if g := e.gate(1); len(g.Shown) != 0 || len(g.Credentials) != 0 {
		t.Fatalf("%+v", g)
	}
	closedGate := (&probeRoom{e: e}).closeRoom()
	e.clk.Set(settled(*closedGate.ClosedAt))
	a := e.mustAttendance()
	if !a.Final || len(a.Intervals) != 0 || a.LateEvidence {
		t.Fatalf("the documented limitation no longer holds: %+v", a)
	}
}

// Every stored input of the output moves Revision.
func TestAttendanceRevisionTermsAreExact(t *testing.T) {
	read := func(mut func(*attFixture)) int64 {
		e := newEnv(t)
		f := cleanFixture()
		if mut != nil {
			mut(f)
		}
		f.store(e)
		return e.mustAttendance().Revision
	}
	base := read(nil)
	at := tStart.Add(time.Hour)
	if got := read(func(f *attFixture) { f.docs[1][0].Readback = &ReadbackFact{At: at} }); got == base {
		t.Fatal("a readback does not move Revision")
	}
	if got := read(func(f *attFixture) { f.docs[1][0].OverflowEvents = 3 }); got == base || got == read(func(f *attFixture) { f.docs[1][0].OverflowEvents = 4 }) {
		t.Fatal(got, base)
	}
	if got := read(func(f *attFixture) { f.inbox = []inboxFixture{{"ev1", gateRoomName(1)}} }); got == base {
		t.Fatal("a blocking inbox event does not move Revision")
	}
}

// A fault in the kind of an open connection is a fault of the occurrence, and
// a live credential the writer found but retired as not issued explains
// nothing.
func TestAttendanceKindFaultsOfOpenAndLiveEvidence(t *testing.T) {
	min := time.Minute
	e := newEnv(t)
	f := kindFixture(kindCase{creds: []CredentialEntry{cred("a1", 1, -time.Hour, 10*time.Hour)}, adms: []AdmissionRecord{adm("a1", "wizard")},
		docs: []SessionFact{openSession("s1", 1, tStart)}})
	f.gates[0].State, f.gates[0].ClosedAt = GateOpen, nil
	f.store(e)
	a, err := e.attendance(attendanceSubject)
	mustFault(t, "open connection of an unknown kind", a, err)

	e = newEnv(t)
	kindFixture(kindCase{creds: []CredentialEntry{notIssued(cred("a1", 1, -time.Hour, 10*time.Hour))}, adms: []AdmissionRecord{adm("a1", c.KindMember)},
		docs: []SessionFact{closedSession("s1", 1, tStart, 10*min)}, live: true}).store(e)
	a, err = e.attendance(attendanceSubject)
	mustFault(t, "live credential not issued", a, err)
}
