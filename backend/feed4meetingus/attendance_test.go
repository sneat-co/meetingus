package feed4meetingus

import (
	"context"
	"testing"
	"time"

	"github.com/dal-go/dalgo/dal"

	c "github.com/sneat-co/meetingus/backend/contract4meetingus"
	"github.com/sneat-co/meetingus/backend/room4meetingus"
)

func (e *env) attendance() c.MeetingAttendance {
	e.t.Helper()
	var out c.MeetingAttendance
	err := e.db.RunReadonlyTransaction(e.ctx, func(ctx context.Context, tx dal.ReadTransaction) error {
		var err error
		out, err = e.svc.Attendance(ctx, tx, c.Subject{Product: product, SpaceID: space, MeetingID: meetingID})
		return err
	})
	if err != nil {
		e.t.Fatal(err)
	}
	return out
}

// storePending stores a verified event without processing it, as when the
// processing is delayed or its retry has not run yet.
func (e *env) storePending(body []byte) string {
	e.t.Helper()
	ev := e.feed.cf.Parser.ParseEvent(body)
	canonical := canonicalBody(body)
	id := inboxID(account, ev.ID, canonical)
	if _, err := e.feed.store(e.ctx, id, newInboxRecord(id, account, ev, canonical, e.clk.Now())); err != nil {
		e.t.Fatal(err)
	}
	return id
}

// closeRoom ticks past the end of the meeting until the epoch is closed and
// the settle margin and the ingest slack have passed.
func (e *env) closeRoom() {
	e.t.Helper()
	e.clk.Add(40 * time.Minute)
	for i := 0; i < 10 && e.gate().State != room4meetingus.GateClosed; i++ {
		if _, err := e.svc.Tick(e.ctx); err != nil {
			e.t.Fatal(err)
		}
		e.clk.Add(time.Minute)
	}
	if e.gate().State != room4meetingus.GateClosed {
		e.t.Fatal("the epoch did not close")
	}
	e.clk.Add(room4meetingus.AttendanceSettleMargin + room4meetingus.AttendanceIngestSlack)
}

// Provider events stored for the room but not applied (delayed processing)
// or never applicable (malformed) keep the attendance non-final, however
// long ago the epoch closed; applying the delayed ones completes it.
func TestAttendanceWaitsForProviderInbox(t *testing.T) {
	e := newEnv(t)
	e.admitted("u1", 1)
	room, user := e.roomName(), e.userID("u1", 1)
	// the credential is valid for a minute from the admission: join at once
	at := e.clk.Now()
	e.deliver(e.signed(join("j1", room, user, "s1", at).body()))
	e.deliver(e.signed(leave("l1", room, user, "s1", at, 10*time.Minute).body()))
	// a second connection of the person, whose processing is delayed
	j2 := e.storePending(join("j2", room, user, "s2", at.Add(20*time.Second)).body())
	l2 := e.storePending(leave("l2", room, user, "s2", at.Add(20*time.Second), 3*time.Minute).body())
	e.closeRoom()

	delayed := e.attendance()
	if delayed.Final || len(delayed.Intervals) != 1 {
		t.Fatalf("final with stored but unapplied events: %+v", delayed)
	}
	for _, id := range []string{j2, l2} {
		if st, err := e.feed.Process(e.ctx, id); err != nil || st != StateProcessed {
			t.Fatal(st, err)
		}
	}
	done := e.attendance()
	if !done.Final || len(done.Intervals) != 2 || done.LateEvidence || done.Revision == delayed.Revision {
		t.Fatalf("not final once the delayed events are applied: %+v", done)
	}

	// a connection event that can never be applied blocks for good
	bad := e.deliver(e.signed(join("j-bad", room, user, "", at).body())) // no session id
	if bad.State != StateMalformed {
		t.Fatalf("%+v", bad)
	}
	if a := e.attendance(); a.Final || len(a.Intervals) != 2 {
		t.Fatalf("final despite a malformed connection event: %+v", a)
	}
	if st, err := e.feed.Process(e.ctx, bad.EventID); err != nil || st != StateMalformed {
		t.Fatal(st, err)
	}
	if a := e.attendance(); a.Final {
		t.Fatalf("final after processing a malformed event: %+v", a)
	}
}
