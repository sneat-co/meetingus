package room4meetingus

import (
	"errors"
	"testing"
	"time"

	c "github.com/sneat-co/meetingus/backend/contract4meetingus"
	p "github.com/sneat-co/meetingus/backend/provider4meetingus"
)

// A session first received after the close plus the margin never becomes an
// interval and moves Revision; it does not change Final (except the fail-safe
// anomalies, see TestAttendanceLateAnomaliesTurnFinalOff...) (once a
// consumer settled, Final turning off would read as attendance_pending). A
// session received before the cutoff still goes through every completeness
// check.
func TestAttendanceLateSessionMovesRevisionNotFinal(t *testing.T) {
	cutoff := tStart.Add(50*time.Minute + AttendanceSettleMargin)
	read := func(extra ...SessionFact) c.MeetingAttendance {
		e := newEnv(t)
		f := cleanFixture()
		f.docs[1][0].Sessions = append(f.docs[1][0].Sessions, extra...)
		f.store(e)
		return e.mustAttendance()
	}
	base := read()
	withLeave := closedSession("sLate", 1, tStart.Add(10*time.Minute), 5*time.Minute)
	withLeave.JoinReceivedAt = tp(cutoff.Add(time.Minute))
	noLeave := openSession("sLateOpen", 1, tStart.Add(10*time.Minute))
	noLeave.JoinReceivedAt = tp(cutoff.Add(time.Minute))
	for name, tc := range map[string]struct {
		s SessionFact
	}{"with a leave": {withLeave}, "without a leave": {noLeave}} {
		a := read(tc.s)
		if !a.Final || !a.LateEvidence || len(a.Intervals) != len(base.Intervals) || a.Revision == base.Revision {
			t.Fatal(name, a, base.Revision)
		}
	}
	// the same session received before the cutoff blocks Final
	early := openSession("sEarly", 1, tStart.Add(10*time.Minute))
	early.JoinReceivedAt = tp(cutoff)
	if a := read(early); a.Final || a.LateEvidence {
		t.Fatalf("%+v", a)
	}
}

func viewerThenSpeaker(superseded bool) kindCase {
	viewer, speaker := cred("a1", 1, -time.Hour, 10*time.Hour), cred("a2", 1, 3*time.Second, 10*time.Hour)
	viewer.RetiredAt, viewer.RetiredBy, viewer.ViewOnly = nil, "", true
	if superseded {
		viewer.SupersededAt = tp(tStart.Add(3 * time.Second))
	}
	speaker.RetiredAt, speaker.RetiredBy = nil, ""
	a2 := adm("a2", c.KindSpeaker)
	a2.CreatedAt = tStart.Add(p.TokenSkew + 3*time.Second) // beyond the clock tolerance of the join receipt
	return kindCase{creds: []CredentialEntry{viewer, speaker}, adms: []AdmissionRecord{adm("a1", c.KindViewer), a2},
		docs: []SessionFact{closedSession("s1", 1, tStart, time.Second)}, live: true}
}

// A credential created after a session's join receipt cannot explain it: a
// viewer who left and was re-admitted as a speaker on the same slot keeps the
// viewer session. Credentials of different kinds that still overlap a join,
// live ones included, are a tie.
func TestAttendanceLaterCredentialDoesNotRelabelEarlierSession(t *testing.T) {
	for name, superseded := range map[string]bool{"viewer superseded by the speaker": true, "both live": false} {
		e := newEnv(t)
		kindFixture(viewerThenSpeaker(superseded)).store(e)
		a := e.mustAttendance()
		if !a.Final || intervalKinds(a) != "s1:viewer" {
			t.Fatal(name, intervalKinds(a), a.Final)
		}
	}
	// retired credentials: the later one is excluded too
	k := viewerThenSpeaker(true)
	for i := range k.creds {
		k.creds[i].RetiredAt, k.creds[i].RetiredBy = tp(tStart.Add(11*time.Hour)), retiredLeave
	}
	k.live = false
	e := newEnv(t)
	kindFixture(k).store(e)
	if a := e.mustAttendance(); !a.Final || intervalKinds(a) != "s1:viewer" {
		t.Fatal(intervalKinds(a), a.Final)
	}
	// a session joined after both admissions existed sees an overlap of two
	// live credentials of different kinds and is ambiguous
	k = viewerThenSpeaker(false)
	k.docs = []SessionFact{closedSession("s1", 1, tStart.Add(time.Minute), time.Second)}
	e = newEnv(t)
	kindFixture(k).store(e)
	if a := e.mustAttendance(); a.Final || len(a.Intervals) != 0 {
		t.Fatalf("%+v", a)
	}
	// the same overlap, the viewer already superseded: the active speaker wins as in the writer
	k = viewerThenSpeaker(true)
	k.docs = []SessionFact{closedSession("s1", 1, tStart.Add(time.Minute), time.Second)}
	e = newEnv(t)
	kindFixture(k).store(e)
	if a := e.mustAttendance(); !a.Final || intervalKinds(a) != "s1:speaker" {
		t.Fatal(intervalKinds(a), a.Final)
	}
}

// The same stored records read through a service of another provider scope
// are another observation, and so another Revision.
func TestAttendanceRevisionCoversProviderScope(t *testing.T) {
	e := newEnv(t)
	f := openedFixture()
	f.docs[1][0].Sessions = append(f.docs[1][0].Sessions, openSession("sOpen", 1, tStart.Add(time.Hour)))
	f.store(e)
	matching := e.mustAttendance()
	if !matching.OpenConnectionsKnown || len(matching.OpenConnections) != 1 {
		t.Fatalf("%+v", matching)
	}
	account, mode := e.svc.cf.account, e.svc.cf.mode
	defer func() { e.svc.cf.account, e.svc.cf.mode = account, mode }()
	e.svc.cf.account = "other-account"
	otherAccount := e.mustAttendance()
	e.svc.cf.account, e.svc.cf.mode = account, p.ModeLive
	otherMode := e.mustAttendance()
	for name, a := range map[string]c.MeetingAttendance{"account": otherAccount, "mode": otherMode} {
		if a.OpenConnectionsKnown || len(a.OpenConnections) != 0 ||
			a.Revision == matching.Revision {
			t.Fatal(name, a.Revision, matching.Revision, a.OpenConnectionsKnown)
		}
	}
	// a closed room: the scope changes no observation but still the token
	e = newEnv(t)
	cleanFixture().store(e)
	closed := e.mustAttendance()
	e.svc.cf.account = "other-account"
	// (a change token only: the output is the same, the token is not)
	if a := e.mustAttendance(); a.Revision == closed.Revision || a.Final != closed.Final {
		t.Fatal(a.Revision, closed.Revision)
	}
}

// A blocking provider event moves Revision, also when the counters move with
// it (a sum would have netted to the same figure).
func TestAttendanceBlockedEventMovesRevision(t *testing.T) {
	read := func(blocked bool) int64 {
		e := newEnv(t)
		f := cleanFixture()
		if blocked {
			f.inbox = []inboxFixture{{"ev1", gateRoomName(1)}}
		}
		f.store(e)
		return e.mustAttendance().Revision
	}
	if read(true) == read(false) {
		t.Fatal("a blocking event does not move Revision")
	}
}

// A failed read of an admission while choosing among live credentials is
// returned as it is, not as an evidence fault.
func TestAttendanceLiveAdmissionReadFault(t *testing.T) {
	e := newEnv(t)
	kindFixture(viewerThenSpeaker(true)).store(e)
	e.db.fault = failNth("read", "/admissions/", 1)
	a, err := e.attendance(attendanceSubject)
	if err == nil || errors.Is(err, c.ErrAttendanceEvidence) || a.Entered {
		t.Fatalf("%+v %v", a, err)
	}
}

// A credential counts as revealed after the join only beyond the token skew:
// the order of an admission and a join received within it is ambiguous (not
// final, no interval, never a permanent fault), and only a credential created
// further after the receipt cannot have admitted the session.
func TestAttendanceCreatedAtBoundary(t *testing.T) {
	ms := time.Millisecond
	read := func(createdAfter time.Duration) (c.MeetingAttendance, error) {
		a1 := adm("a1", c.KindMember)
		a1.CreatedAt = tStart.Add(createdAfter) // the session's join was received at tStart
		e := newEnv(t)
		kindFixture(kindCase{creds: []CredentialEntry{cred("a1", 1, -time.Hour, 10*time.Hour)}, adms: []AdmissionRecord{a1},
			docs: []SessionFact{closedSession("s1", 1, tStart, 10*time.Minute)}}).store(e)
		return e.attendance(attendanceSubject)
	}
	for name, tc := range map[string]struct {
		after time.Duration
		kinds string
		final bool
		fault bool
	}{
		"before the receipt":    {-time.Second, "s1:member", true, false},
		"equal to the receipt":  {0, "s1:member", true, false},
		"just inside the skew":  {ms, "", false, false},
		"exactly the skew":      {p.TokenSkew, "", false, false},
		"just outside the skew": {p.TokenSkew + ms, "", false, true},
	} {
		a, err := read(tc.after)
		if tc.fault {
			mustFault(t, name, a, err)
			continue
		}
		if err != nil || a.Final != tc.final || intervalKinds(a) != tc.kinds {
			t.Fatal(name, intervalKinds(a), a.Final, err)
		}
	}
}

// The same rule in the real flow: an admission and a join received at the
// same instant (a frozen clock) is attributed and final; a join received just
// before its admission was created (clock skew between instances) is
// ambiguous, not a permanent fault.
func TestAttendanceCreatedAtRealFlow(t *testing.T) {
	run := func(receivedBefore time.Duration) c.MeetingAttendance {
		r := newProbeRoom(t) // both admitted at tStart-30s
		e := r.e
		admitted := tStart.Add(-30 * time.Second)
		e.clk.Set(admitted.Add(-receivedBefore))
		e.mustApply(r.in("cust1", "sC", 1, -30*time.Second-receivedBefore, 0, false))
		e.clk.Set(tStart.Add(time.Minute))
		e.mustApply(r.in("cust1", "sC", 1, -30*time.Second-receivedBefore, 20*time.Minute, true))
		e.clk.Set(tStart)
		e.mustApply(r.in("ment1", "sM", 1, 0, 0, false))
		e.clk.Set(tStart.Add(20 * time.Minute))
		e.mustApply(r.in("ment1", "sM", 1, 0, 20*time.Minute, true))
		closed := r.closeRoom()
		e.clk.Set(settled(*closed.ClosedAt))
		return e.mustAttendance()
	}
	if a := run(0); !a.Final || len(a.Intervals) != 2 {
		t.Fatalf("equal instants: %+v", a)
	}
	if a := run(3 * time.Second); a.Final || len(a.Intervals) != 1 || a.Intervals[0].SessionID != "sM" {
		t.Fatalf("inside the skew: %+v", a)
	}
}

// A gate's LiveSuperseded entry of an alias counts as a blocker, except when
// the alias holds a late session and the on-time sessions and readbacks alone
// do not contradict; an entry without a connections document stays a blocker
// (nothing to attribute it to).
func TestAttendanceLiveSupersededEntryAndLateSessions(t *testing.T) {
	cutoff := tStart.Add(50*time.Minute + AttendanceSettleMargin)
	lateSession := func() SessionFact {
		s := closedSession("sLate", 1, tStart.Add(10*time.Minute), 5*time.Minute)
		s.JoinReceivedAt = tp(cutoff.Add(time.Minute))
		return s
	}
	read := func(mut func(*attFixture)) c.MeetingAttendance {
		e := newEnv(t)
		f := cleanFixture()
		f.gates[0].LiveSuperseded = []string{"aliasM"}
		mut(f)
		f.store(e)
		return e.mustAttendance()
	}
	if a := read(func(*attFixture) {}); a.Final || a.LateEvidence {
		t.Fatalf("an entry without late sessions: %+v", a)
	}
	late := func(f *attFixture) { f.docs[1][1].Sessions = append(f.docs[1][1].Sessions, lateSession()) }
	if a := read(late); !a.Final || !a.LateEvidence || len(a.Intervals) != 2 {
		t.Fatalf("an entry raised by a late session: %+v", a)
	}
	if a := read(func(f *attFixture) {
		late(f)
		f.docs[1][1].Reappeared = []SlotTime{{Slot: 1, At: tStart.Add(40 * time.Minute)}}
	}); a.Final || !a.LateEvidence {
		t.Fatalf("an entry the on-time evidence also holds: %+v", a)
	}
	if a := read(func(f *attFixture) { f.docs[1] = f.docs[1][:1] }); a.Final {
		t.Fatalf("an entry without a document: %+v", a)
	}
}

// The revision is a hash of every input term: input sets whose sums are equal
// differ, equal inputs agree, and the token is never negative.
func TestAttendanceRevisionIsAHash(t *testing.T) {
	tokenOf := func(terms func(*revision)) int64 {
		r := newRevision()
		terms(r)
		return r.token()
	}
	// four blocked gates summed to the scope term; a swapped Joins and Leaves summed alike
	if tokenOf(func(r *revision) {
		for i := int64(1); i <= 4; i++ {
			r.term(revBlocked, i)
		}
	}) == tokenOf(func(r *revision) { r.term(revScope) }) {
		t.Fatal("blocked gates collide with the scope term")
	}
	if tokenOf(func(r *revision) { r.term(revSession, 1, 1, 2); r.text("a") }) ==
		tokenOf(func(r *revision) { r.term(revSession, 1, 2, 1); r.text("a") }) {
		t.Fatal("joins and leaves swapped collide")
	}
	if tokenOf(func(r *revision) { r.term(revSession, 1, 1, 1); r.text("ab"); r.text("c") }) ==
		tokenOf(func(r *revision) { r.term(revSession, 1, 1, 1); r.text("a"); r.text("bc") }) {
		t.Fatal("text boundaries collide")
	}
	same := func(r *revision) { r.term(revGate, 1, 9); r.term(revMargin, 1); r.text("alias") }
	first := tokenOf(same)
	if second := tokenOf(same); first != second || first < 0 {
		t.Fatal("equal inputs differ or the token is negative")
	}
	// the same through the port: swapping a session's Joins and Leaves, and its id, moves the token
	read := func(mut func(*SessionFact)) int64 {
		e := newEnv(t)
		f := cleanFixture()
		f.docs[1][0].Sessions[0].Joins, f.docs[1][0].Sessions[0].Leaves = 1, 2
		mut(&f.docs[1][0].Sessions[0])
		f.store(e)
		return e.mustAttendance().Revision
	}
	base := read(func(*SessionFact) {})
	if base != read(func(*SessionFact) {}) {
		t.Fatal("equal inputs differ")
	}
	if read(func(s *SessionFact) { s.Joins, s.Leaves = 2, 1 }) == base {
		t.Fatal("swapped counters do not move the revision")
	}
	if read(func(s *SessionFact) { s.SessionID = "sC1x" }) == base {
		t.Fatal("a session id does not move the revision")
	}
}

// A same-standing credential retired as not issued explains nothing and is no
// tie: the issued credential decides the kind.
func TestAttendanceNotIssuedCredentialOfSameStandingIsNoTie(t *testing.T) {
	a1, a2 := live(cred("a1", 1, -time.Hour, 10*time.Hour)), notIssued(live(cred("a2", 1, -time.Hour, 10*time.Hour)))
	e := newEnv(t)
	kindFixture(kindCase{creds: []CredentialEntry{a1, a2}, adms: []AdmissionRecord{adm("a1", c.KindMember), adm("a2", c.KindMentor)},
		docs: []SessionFact{closedSession("s1", 1, tStart, 10*time.Minute)}, live: true}).store(e)
	if a := e.mustAttendance(); !a.Final || intervalKinds(a) != "s1:member" {
		t.Fatal(intervalKinds(a), a.Final)
	}
}
