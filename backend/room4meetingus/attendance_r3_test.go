package room4meetingus

import (
	"errors"
	"testing"
	"time"

	c "github.com/sneat-co/meetingus/backend/contract4meetingus"
	p "github.com/sneat-co/meetingus/backend/provider4meetingus"
)

// A session first received after the close plus the margin never changes
// Final and never becomes an interval, but it always moves Revision (once a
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
		s     SessionFact
		delta int64
	}{"with a leave": {withLeave, 2}, "without a leave": {noLeave, 1}} {
		a := read(tc.s)
		if !a.Final || !a.LateEvidence || len(a.Intervals) != len(base.Intervals) || a.Revision != base.Revision+tc.delta {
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
	a2.CreatedAt = tStart.Add(3 * time.Second)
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
			a.Revision != matching.Revision+scopeRevision-openKnownRevision {
			t.Fatal(name, a.Revision-matching.Revision, a.OpenConnectionsKnown)
		}
	}
	// a closed room: the scope changes no observation but still the token
	e = newEnv(t)
	cleanFixture().store(e)
	closed := e.mustAttendance()
	e.svc.cf.account = "other-account"
	if a := e.mustAttendance(); a.Revision != closed.Revision+scopeRevision || a.Final != closed.Final {
		t.Fatal(a.Revision - closed.Revision)
	}
}

// blockedRevision is far above every counter: an event that appears while the
// counters rise by one never nets to no change.
func TestAttendanceBlockedRevisionExactValue(t *testing.T) {
	if blockedRevision != 1<<50 {
		t.Fatal(blockedRevision)
	}
	read := func(blocked bool) int64 {
		e := newEnv(t)
		f := cleanFixture()
		if blocked {
			f.inbox = []inboxFixture{{"ev1", gateRoomName(1)}}
		}
		f.store(e)
		return e.mustAttendance().Revision
	}
	if got := read(true) - read(false); got != 1<<50 {
		t.Fatal(got)
	}
	// the event is applied in the same step the counters rise: still a change
	if read(true) == read(false)+1 {
		t.Fatal("a blocking event nets to one counter")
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
