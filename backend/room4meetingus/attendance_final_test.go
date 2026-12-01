package room4meetingus

import (
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	c "github.com/sneat-co/meetingus/backend/contract4meetingus"
	p "github.com/sneat-co/meetingus/backend/provider4meetingus"
)

func mustFault(t *testing.T, name string, a c.MeetingAttendance, err error) {
	t.Helper()
	if !errors.Is(err, errStorage) || !errors.Is(err, c.ErrAttendanceEvidence) || a.Entered || a.Final || len(a.Intervals) != 0 {
		t.Fatalf("%s: %+v %v", name, a, err)
	}
}

func gateRoomName(epoch int) string { return fmt.Sprintf("grpt-%040d", epoch) }

// settled is the first instant a closed epoch can be Final.
func settled(closed time.Time) time.Time {
	return closed.Add(AttendanceSettleMargin + AttendanceIngestSlack)
}

func TestAttendanceSettleMarginAndSlack(t *testing.T) {
	e := newEnv(t)
	f := cleanFixture()
	f.keepClock = true
	f.store(e)
	closed := *f.gates[0].ClosedAt
	e.clk.Set(closed.Add(AttendanceSettleMargin - time.Second))
	inside := e.mustAttendance()
	if inside.Final || len(inside.Intervals) != 2 {
		t.Fatalf("final inside the margin: %+v", inside)
	}
	e.clk.Set(closed.Add(AttendanceSettleMargin))
	atMargin := e.mustAttendance()
	if atMargin.Final || atMargin.Revision == inside.Revision {
		t.Fatalf("final at the margin, before the slack, or revision unchanged: %+v", atMargin)
	}
	e.clk.Set(settled(closed).Add(-time.Second))
	if a := e.mustAttendance(); a.Final || a.Revision != atMargin.Revision {
		t.Fatalf("final inside the slack: %+v", a)
	}
	e.clk.Set(settled(closed))
	after := e.mustAttendance()
	if !after.Final || after.Revision == atMargin.Revision || len(after.Intervals) != 2 {
		t.Fatalf("not final after the slack, or revision unchanged: %+v", after)
	}
}

func TestAttendanceBlockingInboxEvent(t *testing.T) {
	for name, tc := range map[string]struct {
		room  string
		final bool
	}{
		"event of the room":       {gateRoomName(1), false},
		"event of another room":   {gateRoomName(2), true},
		"event of no room at all": {"", true},
	} {
		t.Run(name, func(t *testing.T) {
			e := newEnv(t)
			f := cleanFixture()
			f.inbox = []inboxFixture{{id: "ev1", room: tc.room}}
			f.store(e)
			if a := e.mustAttendance(); a.Final != tc.final || len(a.Intervals) != 2 {
				t.Fatalf("%+v", a)
			}
		})
	}
	for name, set := range map[string]func(*env){
		"query":  func(e *env) { e.db.roQueryErr = errors.New("injected query fault") },
		"reader": func(e *env) { e.db.roNextErr = errors.New("injected reader fault") },
	} {
		t.Run(name+" fault is transient", func(t *testing.T) {
			e := newEnv(t)
			cleanFixture().store(e)
			set(e)
			a, err := e.attendance(attendanceSubject)
			if err == nil || errors.Is(err, c.ErrAttendanceEvidence) || a.Entered {
				t.Fatalf("%+v %v", a, err)
			}
		})
	}
}

func TestAttendanceShownSessionNeedsItsLeave(t *testing.T) {
	for name, tc := range map[string]struct {
		shown ShownSlot
		final bool
	}{
		"leave recorded":                 {ShownSlot{Alias: "aliasC", Slot: 1, SessionID: "sC1"}, true},
		"session never reported":         {ShownSlot{Alias: "aliasC", Slot: 1, SessionID: "ghost"}, false},
		"alias without a document":       {ShownSlot{Alias: "aliasX", Slot: 1, SessionID: "sC1"}, false},
		"flag set without a stored fact": {ShownSlot{Alias: "aliasC", Slot: 1, SessionID: "ghost", Left: true}, false},
	} {
		t.Run(name, func(t *testing.T) {
			e := newEnv(t)
			f := cleanFixture()
			f.gates[0].Shown = []ShownSlot{tc.shown}
			f.store(e)
			if a := e.mustAttendance(); a.Final != tc.final || len(a.Intervals) != 2 {
				t.Fatalf("%+v", a)
			}
		})
	}
}

func TestAttendanceLateEvidence(t *testing.T) {
	cutoff := tStart.Add(50*time.Minute + AttendanceSettleMargin)
	late := func(id string, received time.Time, open bool) SessionFact {
		s := closedSession(id, 1, tStart.Add(10*time.Minute), 5*time.Minute)
		if open {
			s.LeaveAt, s.LeaveAtMin, s.LeaveReceivedAt, s.Leaves = nil, nil, nil, 0
		}
		s.JoinReceivedAt = tp(received)
		return s
	}
	for name, tc := range map[string]struct {
		session   SessionFact
		intervals int
		late      bool
	}{
		"first reported after the margin":      {late("sLate", cutoff.Add(time.Second), false), 2, true},
		"first reported exactly at the margin": {late("sEdge", cutoff, false), 3, false},
		// contract: an ordinary late session, open or not, does not change Final (see TestAttendanceLateSessionMovesRevisionNotFinal)
		"open session reported late stays final": {late("sOpen", cutoff.Add(time.Hour), true), 2, true},
	} {
		t.Run(name, func(t *testing.T) {
			e := newEnv(t)
			f := cleanFixture()
			f.docs[1][0].Sessions = append(f.docs[1][0].Sessions, tc.session)
			f.store(e)
			a := e.mustAttendance()
			if !a.Final || a.LateEvidence != tc.late || len(a.Intervals) != tc.intervals {
				t.Fatalf("%+v", a)
			}
		})
	}
	t.Run("an open epoch has no late evidence", func(t *testing.T) {
		e := newEnv(t)
		f := openedFixture()
		f.docs[1][0].Sessions = append(f.docs[1][0].Sessions, late("sFar", tStart.Add(30*time.Hour), false))
		f.store(e)
		if a := e.mustAttendance(); a.LateEvidence || len(a.Intervals) != 3 {
			t.Fatalf("%+v", a)
		}
	})
}

func TestAttendanceRejectsInvalidStoredRecords(t *testing.T) {
	sess := func(f *attFixture) *SessionFact { return &f.docs[1][0].Sessions[0] }
	for name, mut := range map[string]func(*attFixture){
		"session without an id": func(f *attFixture) { sess(f).SessionID = "" },
		"negative joins":        func(f *attFixture) { sess(f).Joins = -1; sess(f).Leaves = 3 },
		"negative leaves":       func(f *attFixture) { sess(f).Leaves = -1; sess(f).Joins = 3 },
		"no event counted":      func(f *attFixture) { sess(f).Joins, sess(f).Leaves = 0, 0 },
		"no event counted, no leave": func(f *attFixture) {
			*sess(f) = openSession("sC1", 1, tStart)
			sess(f).Joins = 0
		},
		"a participant without a user id": func(f *attFixture) { f.gates[0].Participants[0].UserID = "" },
		"negative overflow":               func(f *attFixture) { f.docs[1][0].OverflowEvents = -1 },
		"slot zero":                       func(f *attFixture) { sess(f).Slot, sess(f).SlotMax = 0, 0 },
		"max slot below slot":             func(f *attFixture) { sess(f).SlotMax = 0 },
		"zero join instant":               func(f *attFixture) { sess(f).JoinAt = tp(time.Time{}) },
		"leave without a count":           func(f *attFixture) { sess(f).Leaves = 0 },
		"leave without a minimum":         func(f *attFixture) { sess(f).LeaveAtMin = nil },
		"leave minimum after leave":       func(f *attFixture) { sess(f).LeaveAtMin = tp(sess(f).LeaveAt.Add(time.Second)) },
		"leave without a receipt":         func(f *attFixture) { sess(f).LeaveReceivedAt = nil },
		"zero leave receipt":              func(f *attFixture) { sess(f).LeaveReceivedAt = tp(time.Time{}) },
		"join without a maximum":          func(f *attFixture) { sess(f).JoinAtMax = nil },
		"join maximum before join":        func(f *attFixture) { sess(f).JoinAtMax = tp(sess(f).JoinAt.Add(-time.Second)) },
		"join without a receipt":          func(f *attFixture) { sess(f).JoinReceivedAt = nil },
		"zero join receipt":               func(f *attFixture) { sess(f).JoinReceivedAt = tp(time.Time{}) },
		"leave before join": func(f *attFixture) {
			sess(f).LeaveAt = tp(sess(f).JoinAt.Add(-time.Minute))
			sess(f).LeaveAtMin = sess(f).LeaveAt
		},
		"unknown gate state": func(f *attFixture) { f.gates[0].State = "weird" },
		"closed before closing": func(f *attFixture) {
			f.gates[0].ClosingAt = tp(f.gates[0].ClosedAt.Add(time.Second))
		},
		"settlement-ready partial record": func(f *attFixture) {
			// Astra's case: receipts, extrema and counters stripped, slots zeroed.
			s := sess(f)
			s.JoinReceivedAt, s.LeaveReceivedAt, s.JoinAtMax, s.LeaveAtMin = nil, nil, nil, nil
			s.Leaves, s.Slot, s.SlotMax = 0, 0, 0
		},
	} {
		t.Run(name, func(t *testing.T) {
			e := newEnv(t)
			f := cleanFixture()
			mut(f)
			f.store(e)
			a, err := e.attendance(attendanceSubject)
			mustFault(t, name, a, err)
		})
	}
}

// A closed-looking gate that is not consistently closed is never final.
func TestAttendanceInconsistentClosedLifecycleIsNotFinal(t *testing.T) {
	for name, mut := range map[string]func(*GateRecord){
		"state open with a close instant":    func(g *GateRecord) { g.State = GateOpen },
		"state closing with a close instant": func(g *GateRecord) { g.State = GateClosing },
		"state closed without an instant":    func(g *GateRecord) { g.ClosedAt = nil },
		"state closed with a zero instant":   func(g *GateRecord) { g.ClosedAt = tp(time.Time{}) },
	} {
		t.Run(name, func(t *testing.T) {
			e := newEnv(t)
			f := cleanFixture()
			mut(&f.gates[0])
			f.store(e)
			if a := e.mustAttendance(); a.Final || len(a.Intervals) != 2 {
				t.Fatalf("%+v", a)
			}
		})
	}
}

// A leave-only delivery (the leave arrived without a join report) is valid
// stored evidence: it keeps the room non-final but is no fault.
func TestAttendanceLeaveOnlyDeliveryStaysValid(t *testing.T) {
	e := newEnv(t)
	f := cleanFixture()
	s := closedSession("sLeave", 1, tStart, 10*time.Minute)
	s.JoinAt, s.JoinAtMax, s.JoinReceivedAt, s.Joins = nil, nil, nil, 0
	f.docs[1][0].Sessions = append(f.docs[1][0].Sessions, s)
	f.store(e)
	if a := e.mustAttendance(); a.Final || len(a.Intervals) != 2 {
		t.Fatalf("%+v", a)
	}
	// a leave event that carried the join instant has a join without a join delivery
	g := cleanFixture()
	s2 := closedSession("sBoth", 1, tStart.Add(time.Hour), 5*time.Minute)
	s2.Joins = 0
	g.docs[1][0].Sessions = append(g.docs[1][0].Sessions, s2)
	e2 := newEnv(t)
	g.store(e2)
	if a := e2.mustAttendance(); !a.Final || len(a.Intervals) != 3 {
		t.Fatalf("%+v", a)
	}
}

func TestAttendanceRejectsMismatchedIdentityFields(t *testing.T) {
	for name, mut := range map[string]func(*attFixture){
		"room product":   func(f *attFixture) { f.room.Product = "other" },
		"room space":     func(f *attFixture) { f.room.SpaceID = "other" },
		"room meeting":   func(f *attFixture) { f.room.MeetingID = "other" },
		"gate product":   func(f *attFixture) { f.gates[0].Product = "other" },
		"gate space":     func(f *attFixture) { f.gates[0].SpaceID = "other" },
		"gate meeting":   func(f *attFixture) { f.gates[0].MeetingID = "other" },
		"gate epoch":     func(f *attFixture) { f.gates[0].Epoch = 2 },
		"gate lifecycle": func(f *attFixture) { f.gates[0].State = "weird" },
	} {
		t.Run(name, func(t *testing.T) {
			e := newEnv(t)
			f := cleanFixture()
			mut(f)
			f.store(e)
			a, err := e.attendance(attendanceSubject)
			mustFault(t, name, a, err)
		})
	}
	for name, mut := range map[string]func(*LocatorRecord){
		"locator account": func(l *LocatorRecord) { l.Account = "other" },
		"locator mode":    func(l *LocatorRecord) { l.Mode = string(p.ModeLive) },
		"locator room":    func(l *LocatorRecord) { l.RoomName = "other" },
		"locator product": func(l *LocatorRecord) { l.Product = "other" },
		"locator space":   func(l *LocatorRecord) { l.SpaceID = "other" },
		"locator meeting": func(l *LocatorRecord) { l.MeetingID = "other" },
		"locator epoch":   func(l *LocatorRecord) { l.Epoch = 2 },
	} {
		t.Run(name, func(t *testing.T) {
			e := newEnv(t)
			f := cleanFixture()
			f.store(e)
			g := f.gates[0]
			l := LocatorRecord{Account: g.Account, Mode: g.Mode, RoomName: g.RoomName, Product: g.Product, SpaceID: g.SpaceID,
				MeetingID: g.MeetingID, Epoch: g.Epoch}
			mut(&l)
			e.put(LocatorKey(g.Account, g.Mode, g.RoomName), &l)
			a, err := e.attendance(attendanceSubject)
			mustFault(t, name, a, err)
		})
	}
}

func TestAttendanceEvidenceFaultIsDistinctFromReadFault(t *testing.T) {
	e := newEnv(t)
	cleanFixture().store(e)
	e.db.fault = failNth("read", "/connections/", 1)
	if _, err := e.attendance(attendanceSubject); err == nil || errors.Is(err, c.ErrAttendanceEvidence) {
		t.Fatal(err)
	}
	e.db.fault = nil
	g := e.gate(1)
	g.State = "weird"
	e.put(EpochKey(loc, 1), &g)
	if _, err := e.attendance(attendanceSubject); !errors.Is(err, c.ErrAttendanceEvidence) {
		t.Fatal(err)
	}
}

// ---- kind attribution ------------------------------------------------------

type kindCase struct {
	creds []CredentialEntry
	adms  []AdmissionRecord
	docs  []SessionFact
	pe    func(*ParticipantEntry)
	live  bool // credentials sit on the gate, not in the credential log
	// liveOnly: only these credentials sit on the gate, the rest in the log
	liveOnly map[string]bool
}

func cred(adm string, slot int, from, to time.Duration) CredentialEntry {
	return CredentialEntry{AdmissionID: adm, UserID: "cust1", Alias: "aliasC", Slot: slot, PlannedAt: tStart.Add(from),
		PlannedExpiry: tStart.Add(to), RetiredAt: tp(tStart.Add(11 * time.Hour)), RetiredBy: retiredLeave}
}

func adm(id string, kind c.ParticipantKind) AdmissionRecord {
	return AdmissionRecord{ID: id, UserID: "cust1", Epoch: 1, State: AdmissionJoined, Kind: kind}
}

// kindFixture: a closed epoch of one participant (aliasC, first admission
// member) with the given sessions, credentials and admissions.
func kindFixture(k kindCase) *attFixture {
	f := cleanFixture()
	f.manual = true
	f.docs[1] = []ConnectionsRecord{{Epoch: 1, Alias: "aliasC", Sessions: k.docs}}
	f.gates[0].Participants = f.gates[0].Participants[:1]
	if k.pe != nil {
		k.pe(&f.gates[0].Participants[0])
	}
	f.creds = map[int][]CredentialEntry{1: k.creds}
	f.adms = map[int][]AdmissionRecord{1: slices.Clone(k.adms)}
	for i, a := range f.adms[1] { // the writer stamps an admission with its alias and slot
		if j := slices.IndexFunc(k.creds, func(cr CredentialEntry) bool { return cr.AdmissionID == a.ID }); j >= 0 {
			f.adms[1][i].Alias, f.adms[1][i].Slot = k.creds[j].Alias, k.creds[j].Slot
		}
	}
	if k.live {
		f.gates[0].Credentials, f.creds = k.creds, nil
	}
	if k.liveOnly != nil {
		f.creds = map[int][]CredentialEntry{}
		for _, cr := range k.creds {
			if k.liveOnly[cr.AdmissionID] {
				f.gates[0].Credentials = append(f.gates[0].Credentials, cr)
			} else {
				f.creds[1] = append(f.creds[1], cr)
			}
		}
	}
	return f
}

func intervalKinds(a c.MeetingAttendance) string {
	var kinds []string
	for _, iv := range a.Intervals {
		kinds = append(kinds, iv.SessionID+":"+string(iv.Kind))
	}
	return strings.Join(kinds, ",")
}

func TestAttendanceKindComesFromEachSessionsOwnAdmission(t *testing.T) {
	min := time.Minute
	for name, tc := range map[string]struct {
		k    kindCase
		want string
	}{
		"member then mentor": {kindCase{
			creds: []CredentialEntry{cred("a1", 1, -time.Hour, 15*min), cred("a2", 2, 19*min, 10*time.Hour)},
			adms:  []AdmissionRecord{adm("a1", c.KindMember), adm("a2", c.KindMentor)},
			docs:  []SessionFact{closedSession("s1", 1, tStart, 10*min), closedSession("s2", 2, tStart.Add(20*min), 10*min)},
			pe:    func(pe *ParticipantEntry) { pe.CurrentKind = string(c.KindMentor) },
		}, "s1:member,s2:mentor"},
		"member, mentor, member again (the latest kind equals the first)": {kindCase{
			creds: []CredentialEntry{cred("a1", 1, -time.Hour, 15*min), cred("a2", 2, 19*min, 40*min), cred("a3", 3, 39*min, 10*time.Hour)},
			adms:  []AdmissionRecord{adm("a1", c.KindMember), adm("a2", c.KindMentor), adm("a3", c.KindMember)},
			docs: []SessionFact{closedSession("s1", 1, tStart, 10*min), closedSession("s2", 2, tStart.Add(20*min), 10*min),
				closedSession("s3", 3, tStart.Add(41*min), 3*min)},
		}, "s1:member,s2:mentor,s3:member"},
		// the writer takes the active credential of the gate over a superseded one
		"viewer then speaker on one slot, both live": {kindCase{
			creds: []CredentialEntry{withSuperseded(live(cred("a1", 1, -time.Hour, 10*time.Hour)), 20*min), live(cred("a2", 1, 19*min, 10*time.Hour))},
			adms:  []AdmissionRecord{adm("a1", c.KindViewer), adm("a2", c.KindSpeaker)},
			docs:  []SessionFact{closedSession("s1", 1, tStart, 10*min), closedSession("s2", 1, tStart.Add(25*min), 10*min)},
			live:  true,
		}, "s1:viewer,s2:speaker"},
		"viewer then speaker, retired, not overlapping": {kindCase{
			creds: []CredentialEntry{cred("a1", 1, -time.Hour, 15*min), cred("a2", 1, 19*min, 10*time.Hour)},
			adms:  []AdmissionRecord{adm("a1", c.KindViewer), adm("a2", c.KindSpeaker)},
			docs:  []SessionFact{closedSession("s1", 1, tStart, 10*min), closedSession("s2", 1, tStart.Add(25*min), 10*min)},
		}, "s1:viewer,s2:speaker"},
		"a live credential wins over a retired one of another kind": {kindCase{
			creds:    []CredentialEntry{cred("a1", 1, -time.Hour, 10*time.Hour), live(cred("a2", 1, -time.Hour, 10*time.Hour))},
			adms:     []AdmissionRecord{adm("a1", c.KindMember), adm("a2", c.KindMentor)},
			docs:     []SessionFact{closedSession("s1", 1, tStart, 10*min)},
			liveOnly: map[string]bool{"a2": true},
		}, "s1:mentor"},
		"credentials live on the gate": {kindCase{
			creds: []CredentialEntry{cred("a1", 1, -time.Hour, 10*time.Hour)},
			adms:  []AdmissionRecord{adm("a1", c.KindMentor)},
			docs:  []SessionFact{closedSession("s1", 1, tStart, 10*min)},
			live:  true,
		}, "s1:mentor"},
		"two credentials of one kind": {kindCase{
			creds: []CredentialEntry{cred("a1", 1, -time.Hour, 10*time.Hour), cred("a2", 1, -time.Hour, 10*time.Hour)},
			adms:  []AdmissionRecord{adm("a1", c.KindMentor), adm("a2", c.KindMentor)},
			docs:  []SessionFact{closedSession("s1", 1, tStart, 10*min)},
		}, "s1:mentor"},
		"a credential not issued explains nothing": {kindCase{
			creds: []CredentialEntry{notIssued(cred("a0", 1, -time.Hour, 10*time.Hour)), cred("a1", 1, -time.Hour, 10*time.Hour)},
			adms:  []AdmissionRecord{adm("a0", c.KindMentor), adm("a1", c.KindMember)},
			docs:  []SessionFact{closedSession("s1", 1, tStart, 10*min)},
		}, "s1:member"},
	} {
		t.Run(name, func(t *testing.T) {
			e := newEnv(t)
			kindFixture(tc.k).store(e)
			a := e.mustAttendance()
			if !a.Final || intervalKinds(a) != tc.want {
				t.Fatalf("%s %+v", intervalKinds(a), a)
			}
		})
	}
}

// live is a credential still on the gate: not retired.
func live(cr CredentialEntry) CredentialEntry {
	cr.RetiredAt, cr.RetiredBy = nil, ""
	return cr
}

func withSuperseded(cr CredentialEntry, at time.Duration) CredentialEntry {
	cr.SupersededAt = tp(tStart.Add(at))
	return cr
}

func notIssued(cr CredentialEntry) CredentialEntry {
	cr.RetiredBy = retiredNotIssued
	return cr
}

func TestAttendanceKindFailsClosed(t *testing.T) {
	min := time.Minute
	one := func(creds []CredentialEntry, adms []AdmissionRecord) kindCase {
		return kindCase{creds: creds, adms: adms, docs: []SessionFact{closedSession("s1", 1, tStart, 10*min)}}
	}
	for name, k := range map[string]kindCase{
		"no credential explains the session": one(nil, nil),
		"only a credential not issued": one([]CredentialEntry{notIssued(cred("a1", 1, -time.Hour, 10*time.Hour))},
			[]AdmissionRecord{adm("a1", c.KindMember)}),
		"credential of another slot":         one([]CredentialEntry{cred("a1", 2, -time.Hour, 10*time.Hour)}, []AdmissionRecord{adm("a1", c.KindMember)}),
		"credential expired before the join": one([]CredentialEntry{cred("a1", 1, -2*time.Hour, -time.Hour)}, []AdmissionRecord{adm("a1", c.KindMember)}),
		"credential not yet valid":           one([]CredentialEntry{cred("a1", 1, time.Hour, 2*time.Hour)}, []AdmissionRecord{adm("a1", c.KindMember)}),
		"admission of an unknown kind":       one([]CredentialEntry{cred("a1", 1, -time.Hour, 10*time.Hour)}, []AdmissionRecord{adm("a1", "wizard")}),
	} {
		t.Run(name, func(t *testing.T) {
			e := newEnv(t)
			kindFixture(k).store(e)
			a, err := e.attendance(attendanceSubject)
			mustFault(t, name, a, err)
		})
	}
}

// Several retired credentials of different kinds cover one join: the
// writer's choice among them is not stored, so the kind is not guessed and
// the room is not final (no permanent fault).
func TestAttendanceKindTieIsNotFinal(t *testing.T) {
	min := time.Minute
	tie := func(docs ...SessionFact) kindCase {
		return kindCase{creds: []CredentialEntry{cred("a1", 1, -time.Hour, 10*time.Hour), withSuperseded(cred("a2", 1, -time.Hour, 10*time.Hour), -time.Minute)},
			adms: []AdmissionRecord{adm("a1", c.KindMember), adm("a2", c.KindMentor)}, docs: docs}
	}
	e := newEnv(t)
	kindFixture(tie(closedSession("s1", 1, tStart, 10*min))).store(e)
	a := e.mustAttendance()
	if a.Final || len(a.Intervals) != 0 {
		t.Fatalf("%+v", a)
	}
	// the same tie leaves the open connections unknown
	e = newEnv(t)
	f := kindFixture(tie(openSession("s1", 1, tStart)))
	f.gates[0].State, f.gates[0].ClosedAt = GateOpen, nil
	f.store(e)
	if a := e.mustAttendance(); a.Final || a.OpenConnectionsKnown {
		t.Fatalf("%+v", a)
	}
}

// More credentials of one slot than one scan reads: the writer's choice may
// lie beyond it, so the room is incomplete (not final), never a false "no
// credential explains the session". A gate credential needs no scan.
func TestAttendanceCredentialHistoryBeyondOneScan(t *testing.T) {
	min := time.Minute
	for name, tc := range map[string]struct {
		n     int
		final bool
	}{"exactly one scan": {maxCredentialLogScan, true}, "one record more": {maxCredentialLogScan + 1, false}} {
		t.Run(name, func(t *testing.T) {
			k := kindCase{docs: []SessionFact{closedSession("s1", 1, tStart, 10*min)}}
			for i := 0; i < tc.n; i++ {
				id := fmt.Sprintf("a%03d", i)
				// all but one expired before the join
				from, to := -3*time.Hour, -2*time.Hour
				if i == tc.n/2 {
					from, to = -time.Hour, 10*time.Hour
				}
				k.creds = append(k.creds, cred(id, 1, from, to))
				k.adms = append(k.adms, adm(id, c.KindMember))
			}
			e := newEnv(t)
			kindFixture(k).store(e)
			a, err := e.attendance(attendanceSubject)
			if err != nil || a.Final != tc.final || len(a.Intervals) != map[bool]int{true: 1}[tc.final] {
				t.Fatalf("%+v %v", a, err)
			}
		})
	}
	t.Run("a live credential decides without the scan", func(t *testing.T) {
		k := kindCase{docs: []SessionFact{closedSession("s1", 1, tStart, 10*min)}, liveOnly: map[string]bool{"a1": true},
			creds: []CredentialEntry{live(cred("a1", 1, -time.Hour, 10*time.Hour))}, adms: []AdmissionRecord{adm("a1", c.KindMember)}}
		for i := 0; i <= maxCredentialLogScan; i++ {
			k.creds = append(k.creds, cred(fmt.Sprintf("old%03d", i), 1, -3*time.Hour, -2*time.Hour))
		}
		f := kindFixture(k)
		e := newEnv(t)
		f.store(e)
		if a := e.mustAttendance(); !a.Final || intervalKinds(a) != "s1:member" {
			t.Fatalf("%+v", a)
		}
	})
}

func TestAttendanceUnrevealedAdmissionIsNoInterval(t *testing.T) {
	min := time.Minute
	base := func(adms []AdmissionRecord) kindCase {
		return kindCase{creds: []CredentialEntry{cred("a1", 1, -time.Hour, 10*time.Hour)}, adms: adms,
			docs: []SessionFact{closedSession("s1", 1, tStart, 10*min)}}
	}
	pendingAdm := adm("a1", c.KindMember)
	pendingAdm.State = AdmissionPending
	for name, k := range map[string]kindCase{
		"admission never revealed": base([]AdmissionRecord{pendingAdm}),
		"admission missing":        base(nil),
		"pending participant": func() kindCase {
			k := base([]AdmissionRecord{adm("a1", c.KindMember)})
			k.pe = func(pe *ParticipantEntry) { pe.Pending = true }
			return k
		}(),
	} {
		t.Run(name, func(t *testing.T) {
			e := newEnv(t)
			kindFixture(k).store(e)
			if a := e.mustAttendance(); a.Final || len(a.Intervals) != 0 {
				t.Fatalf("%+v", a)
			}
		})
	}
	t.Run("open session of an unrevealed admission is unknown", func(t *testing.T) {
		e := newEnv(t)
		k := base([]AdmissionRecord{pendingAdm})
		k.docs = []SessionFact{openSession("s1", 1, tStart)}
		f := kindFixture(k)
		f.gates[0].State, f.gates[0].ClosedAt = GateOpen, nil
		f.store(e)
		if a := e.mustAttendance(); a.OpenConnectionsKnown || len(a.OpenConnections) != 0 {
			t.Fatalf("%+v", a)
		}
	})
	t.Run("open session of a pending participant is unknown", func(t *testing.T) {
		e := newEnv(t)
		k := base([]AdmissionRecord{adm("a1", c.KindMember)})
		k.docs = []SessionFact{openSession("s1", 1, tStart)}
		k.pe = func(pe *ParticipantEntry) { pe.Pending = true }
		f := kindFixture(k)
		f.gates[0].State, f.gates[0].ClosedAt = GateOpen, nil
		f.store(e)
		if a := e.mustAttendance(); a.OpenConnectionsKnown {
			t.Fatalf("%+v", a)
		}
	})
}

func TestAttendanceKindOfOpenConnectionIsItsOwn(t *testing.T) {
	min := time.Minute
	e := newEnv(t)
	f := kindFixture(kindCase{
		creds: []CredentialEntry{cred("a1", 1, -time.Hour, 15*min), cred("a2", 2, 19*min, 10*time.Hour)},
		adms:  []AdmissionRecord{adm("a1", c.KindMember), adm("a2", c.KindMentor)},
		docs:  []SessionFact{closedSession("s1", 1, tStart, 10*min), openSession("s2", 2, tStart.Add(20*min))},
		pe:    func(pe *ParticipantEntry) { pe.CurrentKind = string(c.KindMentor) },
	})
	f.gates[0].State, f.gates[0].ClosedAt = GateOpen, nil
	f.store(e)
	a := e.mustAttendance()
	if !a.OpenConnectionsKnown || len(a.OpenConnections) != 1 || a.OpenConnections[0].Kind != c.KindMentor ||
		intervalKinds(a) != "s1:member" {
		t.Fatalf("%+v", a)
	}
}

func TestAttendanceKindReadFaultsAreTransient(t *testing.T) {
	min := time.Minute
	k := kindCase{creds: []CredentialEntry{cred("a1", 1, -time.Hour, 10*time.Hour)}, adms: []AdmissionRecord{adm("a1", c.KindMember)},
		docs: []SessionFact{closedSession("s1", 1, tStart, 10*min)}}
	for name, arm := range map[string]func(*env){
		"credential query": func(e *env) {
			e.db.fault = func(op, key string) error {
				if strings.Contains(key, "/connections/") {
					e.db.mu.Lock()
					e.db.roQueryErr = errors.New("injected query fault")
					e.db.mu.Unlock()
				}
				return nil
			}
		},
		"credential reader": func(e *env) {
			e.db.fault = func(op, key string) error {
				if strings.Contains(key, "/connections/") {
					e.db.mu.Lock()
					e.db.roNextErr = errors.New("injected reader fault")
					e.db.mu.Unlock()
				}
				return nil
			}
		},
		"admission read": func(e *env) { e.db.fault = failNth("read", "/admissions/", 1) },
	} {
		t.Run(name, func(t *testing.T) {
			e := newEnv(t)
			kindFixture(k).store(e)
			arm(e)
			a, err := e.attendance(attendanceSubject)
			if err == nil || errors.Is(err, c.ErrAttendanceEvidence) || a.Entered {
				t.Fatalf("%+v %v", a, err)
			}
		})
	}
}

// ---- through the real room flow --------------------------------------------

// oneToOne admits a customer and a mentor of a 1:1 call and returns the
// provider user id of an admission's slot by user and request.
type probeRoom struct {
	e     *env
	alias map[string]string
	g     GateRecord
}

func newProbeRoom(t *testing.T) *probeRoom {
	e := newEnv(t)
	sched := baseSchedule()
	sched.Kind, sched.EndsAt, sched.RosterContactIDs = c.SessionOneToOne, tStart.Add(50*time.Minute), []string{"c-cust1"}
	e.sched.Set(sched, nil)
	e.auth.Decide(func(q c.EntryQuery) (c.EntryDecision, error) {
		d := allow(q.UserID, q.At)
		if q.UserID == "ment1" {
			d.Kind = c.KindMentor
		}
		return d, nil
	})
	e.clk.Set(tStart.Add(-30 * time.Second))
	e.mustAdmit("cust1", 1)
	e.mustAdmit("ment1", 2)
	r := &probeRoom{e: e, alias: map[string]string{}, g: e.gate(1)}
	for _, pe := range r.g.Participants {
		r.alias[pe.UserID] = pe.Alias
	}
	return r
}

func (r *probeRoom) in(user, session string, slot int, from, to time.Duration, left bool) ConnectionInput {
	x := ConnectionInput{Account: "acct1", Mode: string(p.ModeTest), RoomName: r.g.RoomName,
		ProviderUserID: fmt.Sprintf("%s-%d", r.alias[user], slot), SessionID: session, JoinedAt: tStart.Add(from), ReceivedAt: r.e.clk.Now()}
	if left {
		x.Left, x.LeftAt, x.DurationKnown = true, tStart.Add(to), true
	}
	return x
}

// closeRoom runs Tick from 51 minutes until the gate is closed.
func (r *probeRoom) closeRoom() GateRecord {
	r.e.t.Helper()
	for i := 0; i < 40; i++ {
		r.e.clk.Set(tStart.Add(51*time.Minute + time.Duration(i)*time.Minute))
		r.e.tick()
		if g := r.e.gate(1); g.State == GateClosed {
			return g
		}
	}
	r.e.t.Fatal("the epoch did not close")
	return GateRecord{}
}

// Fable's probe: a mentor session whose webhooks are delayed past the close
// must not be missing from a Final attendance, and nothing that arrives
// later changes the figures a product settled on.
func TestAttendanceFinalityRealCloseWithLateWebhooks(t *testing.T) {
	r := newProbeRoom(t)
	e := r.e
	e.clk.Set(tStart)
	e.mustApply(r.in("cust1", "sessCust", 1, 0, 0, false))
	e.mustApply(r.in("ment1", "sessMentA", 1, 0, 0, false))
	e.clk.Set(tStart.Add(20 * time.Minute))
	e.mustApply(r.in("ment1", "sessMentA", 1, 0, 20*time.Minute, true))
	e.clk.Set(tStart.Add(21 * time.Minute))
	e.enter("ment1", 3) // re-admitted: a second credential, slot 2
	e.clk.Set(tStart.Add(45 * time.Minute))
	e.mustApply(r.in("cust1", "sessCust", 1, 0, 45*time.Minute, true))
	closed := r.closeRoom()
	// the close is real, and the evidence is not yet final: sessMentB's
	// webhooks (21:10 to 45:00) have not been received
	before := e.mustAttendance()
	if before.Final || len(before.Intervals) != 2 {
		t.Fatalf("final at the close: %+v", before)
	}
	e.clk.Set(settled(*closed.ClosedAt))
	settled := e.mustAttendance()
	if !settled.Final || len(settled.Intervals) != 2 || settled.LateEvidence {
		t.Fatalf("not final after the margin: %+v", settled)
	}
	// the delayed webhooks arrive long after the margin
	e.clk.Set(tStart.Add(3 * time.Hour))
	e.mustApply(r.in("ment1", "sessMentB", 2, 21*time.Minute+10*time.Second, 0, false))
	mid := e.mustAttendance()
	e.mustApply(r.in("ment1", "sessMentB", 2, 21*time.Minute+10*time.Second, 45*time.Minute, true))
	after := e.mustAttendance()
	// The late session contradicts the confirmed absence of its slot in the
	// gate, but an ordinary late session does not change Final and never adds an
	// interval: only LateEvidence and Revision move, at once.
	if !mid.Final || !mid.LateEvidence || !slices.EqualFunc(mid.Intervals, settled.Intervals, sameInterval) ||
		mid.Revision == settled.Revision {
		t.Fatalf("late join: %+v", mid)
	}
	if !after.Final || !after.LateEvidence || !slices.EqualFunc(after.Intervals, settled.Intervals, sameInterval) ||
		after.Revision == mid.Revision || after.Revision == settled.Revision {
		t.Fatalf("late evidence changed the settled figures: %+v", after)
	}
}

// A person admitted as a member and re-admitted as a mentor in one epoch
// has sessions of both kinds, each attributed to its own admission.
func TestAttendanceKindChangeWithinOneEpoch(t *testing.T) {
	e := newEnv(t)
	sched := baseSchedule()
	sched.Kind, sched.EndsAt, sched.RosterContactIDs = c.SessionOneToOne, tStart.Add(50*time.Minute), []string{"c-cust1"}
	e.sched.Set(sched, nil)
	kind := c.KindMember
	e.auth.Decide(func(q c.EntryQuery) (c.EntryDecision, error) {
		d := allow(q.UserID, q.At)
		d.Kind = kind
		return d, nil
	})
	e.clk.Set(tStart.Add(-30 * time.Second))
	e.mustAdmit("cust1", 1)
	g := e.gate(1)
	alias := g.Participants[0].Alias
	in := func(session string, slot int, from, to time.Duration, left bool) ConnectionInput {
		x := ConnectionInput{Account: "acct1", Mode: string(p.ModeTest), RoomName: g.RoomName, ProviderUserID: fmt.Sprintf("%s-%d", alias, slot),
			SessionID: session, JoinedAt: tStart.Add(from), ReceivedAt: e.clk.Now()}
		if left {
			x.Left, x.LeftAt, x.DurationKnown = true, tStart.Add(to), true
		}
		return x
	}
	e.clk.Set(tStart)
	e.mustApply(in("sessMember", 1, 0, 0, false))
	e.clk.Set(tStart.Add(10 * time.Minute))
	e.mustApply(in("sessMember", 1, 0, 10*time.Minute, true))
	kind = c.KindMentor
	e.clk.Set(tStart.Add(11 * time.Minute))
	e.enter("cust1", 2)
	g = e.gate(1)
	slot := g.Credentials[len(g.Credentials)-1].Slot
	e.clk.Set(tStart.Add(12 * time.Minute))
	e.mustApply(in("sessMentor", slot, 12*time.Minute, 0, false))
	e.clk.Set(tStart.Add(30 * time.Minute))
	e.mustApply(in("sessMentor", slot, 12*time.Minute, 30*time.Minute, true))
	closed := (&probeRoom{e: e}).closeRoom()
	e.clk.Set(settled(*closed.ClosedAt))
	a := e.mustAttendance()
	if !a.Final || intervalKinds(a) != "sessMember:member,sessMentor:mentor" {
		t.Fatalf("%s %+v", intervalKinds(a), a)
	}
}

func TestAttendanceAppliesEventsAfterTickClose(t *testing.T) {
	r := newProbeRoom(t)
	e := r.e
	e.clk.Set(tStart)
	e.mustApply(r.in("cust1", "sC", 1, 0, 0, false))
	e.mustApply(r.in("ment1", "sM", 1, 0, 0, false))
	closed := r.closeRoom()
	e.clk.Set(closed.ClosedAt.Add(time.Minute))
	e.mustApply(r.in("cust1", "sC", 1, 0, 40*time.Minute, true)) // leave after the close, inside the margin
	e.mustApply(r.in("ment1", "sM", 1, 0, 40*time.Minute, true))
	if a := e.mustAttendance(); a.Final || len(a.Intervals) != 2 {
		t.Fatalf("inside the margin: %+v", a)
	}
	e.clk.Set(settled(*closed.ClosedAt))
	if a := e.mustAttendance(); !a.Final || len(a.Intervals) != 2 || a.LateEvidence {
		t.Fatalf("%+v", a)
	}
}
