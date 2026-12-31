package room4meetingus

import (
	"context"
	"errors"
	"maps"
	"slices"
	"strings"
	"testing"

	"github.com/dal-go/dalgo/dal"

	c "github.com/sneat-co/meetingus/backend/contract4meetingus"
	"github.com/sneat-co/meetingus/backend/internal/dailyfake"
	p "github.com/sneat-co/meetingus/backend/provider4meetingus"
)

// failOn fails every op on exactly the given keys.
func failOn(op string, keys ...string) func(string, string) error {
	return func(o, key string) error {
		if o == op && slices.Contains(keys, key) {
			return errors.New("injected " + op + " fault")
		}
		return nil
	}
}

// anyFault fails when any of fs does.
func anyFault(fs ...func(string, string) error) func(string, string) error {
	return func(o, key string) error {
		for _, f := range fs {
			if err := f(o, key); err != nil {
				return err
			}
		}
		return nil
	}
}

// narrowShow is a show with the host and a guest on stage, both consenting,
// and a viewer receiving both. It returns the host, guest and viewer
// sessions and the stage.
func narrowShow(t *testing.T, fakeOpts ...dailyfake.Option) (e *env, h, g, v string, st c.Stage) {
	t.Helper()
	e = newViewerEnv(t, fakeOpts...)
	h = e.admitAs(hostID, c.KindHost, 1)
	g = e.admitAs(guestID, c.KindGuest, 2)
	v = e.admitAs(viewerID, c.KindViewer, 3)
	st = e.setStage(stageChange(0, hostID, guestID))
	e.yes(hostID)
	e.yes(guestID)
	e.syncReceive()
	wantReceives(t, e.receives(v, hostID, guestID), true, true)
	if !e.fake.Sends(h) || !e.fake.Sends(g) || e.fake.Sends(v) {
		t.Fatal("send rights before narrowing")
	}
	return e, h, g, v, st
}

func (e *env) narrow(exclude ...string) Narrowing {
	e.t.Helper()
	res, err := e.svc.NarrowNow(e.ctx, stageSubject, exclude)
	if err != nil {
		e.t.Fatal(err)
	}
	return res
}

func withdraw(uid string) c.ConsentChange {
	return c.ConsentChange{Subject: stageSubject, UserID: uid, Answer: c.ConsentWithdrawn, Wording: "broadcast-v1"}
}

// wantCalls checks the provider permission calls made since the n-th.
func (e *env) wantCalls(n int, want ...dailyfake.PermissionCall) {
	e.t.Helper()
	got := e.fake.PermissionCalls()[n:]
	if len(got) != len(want) {
		e.t.Fatalf("calls %+v, want %+v", got, want)
	}
	for i := range got {
		a, b := got[i], want[i]
		same := a.Room == b.Room && a.RevokeSend == b.RevokeSend && slices.Equal(a.Sessions, b.Sessions) && len(a.ByUserID) == len(b.ByUserID)
		for k, m := range b.ByUserID {
			same = same && maps.Equal(a.ByUserID[k], m)
		}
		if !same {
			e.t.Fatalf("call %d: %+v, want %+v", i, a, b)
		}
	}
}

// Reads work, writes fail: a guest's consent withdrawal cannot be stored,
// yet the narrowing stops the guest sending and every viewer receiving
// them, while storage still says on stage and consented. Nothing is
// written. It is idempotent. A later sync from the stale state re-widens
// the viewer (accepted gap (i)) until the write lands.
func TestNarrowNowWithdrawWhileWritesFail(t *testing.T) {
	for name, mode := range map[string]dailyfake.PermissionUpdates{"merge": dailyfake.PermissionsMerge, "replace": dailyfake.PermissionsReplace} {
		t.Run(name, func(t *testing.T) {
			e, h, g, v, _ := narrowShow(t, dailyfake.WithPermissionUpdates(mode))
			e.db.fault = failOn("write", AttendeeKey(loc, guestID).String())
			if _, err := e.svc.SetConsent(e.ctx, withdraw(guestID)); err == nil {
				t.Fatal("the withdrawal was stored")
			}
			written := e.db.writtenJSON()
			n := len(e.fake.PermissionCalls())
			room := e.gate(1).RoomName
			wantFrom := p.ReceiveFrom{e.providerUser(hostID): true, e.providerUser(guestID): false}

			res := e.narrow(guestID)
			if res.Idle || res.FailClosed || res.Room != room || res.Epoch != 1 || !slices.Equal(res.Revoked, []string{g}) ||
				!slices.Equal(res.Viewers, []string{v}) || !maps.Equal(res.From, wantFrom) {
				t.Fatalf("%+v", res)
			}
			e.wantCalls(n,
				dailyfake.PermissionCall{Room: room, Sessions: []string{g}, RevokeSend: true},
				dailyfake.PermissionCall{Room: room, Sessions: []string{v}, ByUserID: map[string]map[string]bool{v: wantFrom}})
			wantReceives(t, e.receives(v, hostID, guestID), true, false)
			if !e.fake.Sends(h) || e.fake.Sends(g) || e.fake.Live(room) != 3 {
				t.Fatal("only the guest stops sending, nobody reconnects")
			}
			if e.db.writtenJSON() != written {
				t.Fatal("NarrowNow wrote storage")
			}
			if a := e.attendee(guestID); a == nil || a.Consents == nil || a.Consents.Broadcast == nil || a.Consents.Broadcast.Answer != c.ConsentYes {
				t.Fatal("storage should still say consented", a)
			}

			// idempotent: the same calls again, the same outcome
			if again := e.narrow(guestID); !slices.Equal(again.Revoked, res.Revoked) || !maps.Equal(again.From, res.From) {
				t.Fatalf("%+v", again)
			}
			e.wantCalls(n,
				dailyfake.PermissionCall{Room: room, Sessions: []string{g}, RevokeSend: true},
				dailyfake.PermissionCall{Room: room, Sessions: []string{v}, ByUserID: map[string]map[string]bool{v: wantFrom}},
				dailyfake.PermissionCall{Room: room, Sessions: []string{g}, RevokeSend: true},
				dailyfake.PermissionCall{Room: room, Sessions: []string{v}, ByUserID: map[string]map[string]bool{v: wantFrom}})
			wantReceives(t, e.receives(v, hostID, guestID), true, false)

			// accepted gap (i): a sync from the stale state re-widens viewers
			e.syncReceive()
			wantReceives(t, e.receives(v, hostID, guestID), true, true)
			if e.fake.Sends(g) {
				t.Fatal("a sync never restores the guest's send")
			}

			// the write lands: the backstop narrows for good
			e.db.fault = nil
			if _, err := e.svc.SetConsent(e.ctx, withdraw(guestID)); err != nil {
				t.Fatal(err)
			}
			e.syncReceive()
			wantReceives(t, e.receives(v, hostID, guestID), true, false)
		})
	}
}

// The host takes the guest off stage and the stage write fails: the same
// narrowing, the host still sending and received.
func TestNarrowNowOffStageWhileWritesFail(t *testing.T) {
	e, h, g, v, st := narrowShow(t)
	e.db.fault = failOn("write", RoomKey(loc).String())
	if _, err := e.svc.SetStage(e.ctx, stageChange(st.Rev, hostID)); err == nil {
		t.Fatal("the stage change was stored")
	}
	res := e.narrow(guestID)
	if !slices.Equal(res.Revoked, []string{g}) || res.FailClosed {
		t.Fatalf("%+v", res)
	}
	wantReceives(t, e.receives(v, hostID, guestID), true, false)
	if !e.fake.Sends(h) || e.fake.Sends(g) {
		t.Fatal("send rights")
	}
	if s := e.room().Stage; s == nil || !slices.Equal(s.OnAir, []string{hostID, guestID}) {
		t.Fatal("storage should still have the guest on stage", s)
	}
}

// Rejoin while the write still fails (accepted gap (i)): the guest's
// revocation lasts for the session only, and a re-entry is issued a sending
// token from the stale state, so the new session sends and a sync lets the
// viewer receive it again. Narrowing again (the product's retry) revokes the
// new session too.
func TestNarrowNowRejoinFromStaleState(t *testing.T) {
	e, h, g, v, _ := narrowShow(t, dailyfake.WithPresenceLag(0))
	e.db.fault = failOn("write", AttendeeKey(loc, guestID).String())
	if _, err := e.svc.SetConsent(e.ctx, withdraw(guestID)); err == nil {
		t.Fatal("the withdrawal was stored")
	}
	e.narrow(guestID)
	e.leave(g)
	e.clk.Add(reuseAfter)
	g2 := e.admitAs(guestID, c.KindGuest, 4)
	if !e.fake.Sends(g2) {
		t.Fatal("the re-entered guest's token should be a sender's (stale state)")
	}
	e.syncReceive()
	wantReceives(t, e.receives(v, hostID, guestID), true, true)

	res := e.narrow(guestID)
	if !slices.Equal(res.Revoked, []string{g2}) {
		t.Fatalf("%+v", res)
	}
	wantReceives(t, e.receives(v, hostID, guestID), true, false)
	if !e.fake.Sends(h) || e.fake.Sends(g2) {
		t.Fatal("send rights after narrowing again")
	}
}

// A stage read that fails falls back to receiving nobody (fail closed),
// still revoking only the excluded guest; so does an entitled person on a
// slot other than 1.
func TestNarrowNowFailsClosed(t *testing.T) {
	t.Run("stage read fails", func(t *testing.T) {
		e, h, g, v, _ := narrowShow(t)
		e.db.fault = failNth("read", "revocations/"+guestID, 1)
		res := e.narrow(guestID)
		want := p.ReceiveFrom{e.providerUser(hostID): false, e.providerUser(guestID): false}
		if !res.FailClosed || !maps.Equal(res.From, want) || !slices.Equal(res.Revoked, []string{g}) {
			t.Fatalf("%+v", res)
		}
		wantReceives(t, e.receives(v, hostID, guestID), false, false)
		if !e.fake.Sends(h) || e.fake.Sends(g) {
			t.Fatal("send rights")
		}
	})
	t.Run("slot 2", func(t *testing.T) {
		e, _, _, v, _ := narrowShow(t)
		gate := e.gate(1)
		gate.Credentials[0].Slot = 2 // the host's
		e.put(EpochKey(loc, 1), &gate)
		if res := e.narrow(guestID); !res.FailClosed {
			t.Fatalf("%+v", res)
		}
		wantReceives(t, e.receives(v, hostID, guestID), false, false)
	})
	t.Run("room unreadable", func(t *testing.T) {
		e, _, _, _, _ := narrowShow(t)
		presences := e.tr.presences.Load()
		e.db.fault = failOn("read", RoomKey(loc).String())
		if _, err := e.svc.NarrowNow(e.ctx, stageSubject, []string{guestID}); err == nil || !strings.Contains(err.Error(), "injected") {
			t.Fatal(err)
		}
		if e.tr.revokes.Load() != 0 || e.tr.presences.Load() != presences {
			t.Fatal("provider called without a room")
		}
	})
	t.Run("stage read fails, then the gate", func(t *testing.T) {
		e, _, _, _, _ := narrowShow(t)
		e.db.fault = anyFault(failNth("read", "revocations/"+guestID, 1), failNth("read", EpochKey(loc, 1).String(), 2))
		if _, err := e.svc.NarrowNow(e.ctx, stageSubject, []string{guestID}); err == nil || e.tr.revokes.Load() != 0 {
			t.Fatal(err)
		}
	})
}

// readRoomGate: a missing room is ErrNoRoom, a missing gate ErrRoomIncomplete, a failed
// gate read is its error.
func TestReadRoomGate(t *testing.T) {
	e, _, _, _, _ := narrowShow(t)
	read := func(l Location) error {
		return e.svc.ro(e.ctx, func(ctx context.Context, tx dal.ReadTransaction) error {
			_, err := e.svc.readRoomGate(ctx, tx, l)
			return err
		})
	}
	if err := read(loc); err != nil {
		t.Fatal(err)
	}
	other := loc
	other.MeetingID = "m_other1"
	if err := read(other); !noRoomRecord(err) {
		t.Fatal(err)
	}
	r := e.room()
	r.CurrentEpoch = 9
	e.put(RoomKey(loc), &r)
	if err := read(loc); !errors.Is(err, ErrRoomIncomplete) || !errors.Is(err, c.ErrNoRoom) {
		t.Fatal(err)
	}
	e.db.fault = failOn("read", EpochKey(loc, 9).String())
	if err := read(loc); err == nil || errors.Is(err, c.ErrNoRoom) {
		t.Fatal(err)
	}
}

// Only the excluded lose anything: excluding the host revokes the host and
// leaves the guest received; viewers are never revoked or ejected.
func TestNarrowNowOnlyTheExcluded(t *testing.T) {
	e, h, g, v, _ := narrowShow(t)
	ejects := e.tr.ejects.Load()
	res := e.narrow(hostID)
	if !slices.Equal(res.Revoked, []string{h}) {
		t.Fatalf("%+v", res)
	}
	wantReceives(t, e.receives(v, hostID, guestID), false, true)
	if e.fake.Sends(h) || !e.fake.Sends(g) || e.tr.ejects.Load() != ejects {
		t.Fatal("send rights or an eject")
	}
	// excluding someone not in the room touches no sender
	res = e.narrow("u_nobody")
	if len(res.Revoked) != 0 || !e.fake.Sends(g) {
		t.Fatalf("%+v", res)
	}
}

// Provider failures are returned (both calls still attempted); a session
// that is no longer live or a room with no call is nothing to narrow.
func TestNarrowNowProviderFailures(t *testing.T) {
	unavailable := p.NewError(p.KindUnknownOutcome, "revoke_send", 500)
	t.Run("revoke fails", func(t *testing.T) {
		e, _, g, v, _ := narrowShow(t)
		e.tr.revokeErr.Store(unavailable)
		res, err := e.svc.NarrowNow(e.ctx, stageSubject, []string{guestID})
		if !errors.Is(err, p.ErrUnknownOutcome) || !slices.Equal(res.Revoked, []string{g}) {
			t.Fatal(res, err)
		}
		wantReceives(t, e.receives(v, hostID, guestID), true, false) // viewers still narrowed
	})
	t.Run("receive fails", func(t *testing.T) {
		e, _, g, _, _ := narrowShow(t)
		e.tr.receiveErr.Store(p.NewError(p.KindUnavailable, "update_receive", 503))
		if _, err := e.svc.NarrowNow(e.ctx, stageSubject, []string{guestID}); !errors.Is(err, p.ErrUnavailable) || e.fake.Sends(g) {
			t.Fatal(err)
		}
	})
	t.Run("not live, no call", func(t *testing.T) {
		e, _, _, _, _ := narrowShow(t)
		e.tr.revokeErr.Store(p.NewError(p.KindNotLive, "revoke_send", 200))
		e.tr.receiveErr.Store(p.NewError(p.KindNotFound, "update_receive", 404))
		if _, err := e.svc.NarrowNow(e.ctx, stageSubject, []string{guestID}); err != nil {
			t.Fatal(err)
		}
	})
	t.Run("presence fails", func(t *testing.T) {
		e, _, _, _, _ := narrowShow(t)
		e.tr.presenceErr.Store(p.NewError(p.KindUnavailable, "presence", 503))
		res, err := e.svc.NarrowNow(e.ctx, stageSubject, []string{guestID})
		if !errors.Is(err, p.ErrUnavailable) || e.tr.revokes.Load() != 0 || res.Room == "" {
			t.Fatal(res, err)
		}
	})
	t.Run("presence truncated", func(t *testing.T) {
		e, _, _, _, _ := narrowShow(t)
		e.tr.presenceErr.Store(p.NewError(p.KindTruncated, "presence", 0))
		res, err := e.svc.NarrowNow(e.ctx, stageSubject, []string{guestID})
		if !errors.Is(err, p.ErrTruncated) || res.From == nil {
			t.Fatal(res, err)
		}
	})
}

// Bad input, an unbound product and a transport that cannot revoke send
// are refused before any read; a room nobody entered or a gate that is not
// open is Idle; another account's gate is refused.
func TestNarrowNowRefusalsAndIdle(t *testing.T) {
	e := newViewerEnv(t)
	if res, err := e.svc.NarrowNow(e.ctx, stageSubject, []string{guestID}); err != nil || !res.Idle {
		t.Fatal("no room", res, err)
	}
	many := make([]string, p.MaxShowConnections+1)
	for i := range many {
		many[i] = "u_" + strings.Repeat("x", i+1)
	}
	for name, tc := range map[string]struct {
		sub     c.Subject
		exclude []string
	}{
		"none":     {stageSubject, nil},
		"too many": {stageSubject, many},
		"bad id":   {stageSubject, []string{"a/b"}},
		"unbound":  {c.Subject{Product: "nope", SpaceID: space, MeetingID: meetingID}, []string{guestID}},
	} {
		if _, err := e.svc.NarrowNow(e.ctx, tc.sub, tc.exclude); !errors.Is(err, ErrInvalidRequest) {
			t.Error(name, err)
		}
	}
	tr := e.svc.cf.transport
	e.svc.cf.transport = struct{ p.Transport }{tr}
	if _, err := e.svc.NarrowNow(e.ctx, stageSubject, []string{guestID}); !errors.Is(err, ErrInvalidRequest) {
		t.Fatal("no SendRevoker", err)
	}
	e.svc.cf.transport = tr

	e.admitAs(hostID, c.KindHost, 1)
	g := e.gate(1)
	g.Account = "acct2"
	e.put(EpochKey(loc, 1), &g)
	if _, err := e.svc.NarrowNow(e.ctx, stageSubject, []string{guestID}); !errors.Is(err, errProvider) {
		t.Fatal("other account", err)
	}
	g.Account = "acct1"
	e.put(EpochKey(loc, 1), &g)
	e.clk.Set(g.ClosesAt)
	if res, err := e.svc.NarrowNow(e.ctx, stageSubject, []string{guestID}); err != nil || !res.Idle || e.tr.revokes.Load() != 0 {
		t.Fatal("closing", res, err)
	}
}

// Idle says which case it is: a closing room and one with a record missing leave a doubt,
// because people may still be connected and nobody was narrowed.
func TestNarrowNowSaysWhyItIsIdle(t *testing.T) {
	e := newViewerEnv(t)
	idle := func(want NarrowIdle) {
		t.Helper()
		calls := e.tr.providerCalls()
		if res := e.narrow(guestID); !res.Idle || res.IdleWhy != want || e.tr.providerCalls() != calls {
			t.Fatalf("%+v, want %q", res, want)
		}
	}
	idle(NarrowNoRoom)
	e, _, g, _, _ := narrowShow(t)
	if res := e.narrow(guestID); res.Idle || res.IdleWhy != "" || !slices.Equal(res.Revoked, []string{g}) {
		t.Fatalf("%+v", res)
	}
	closes := e.gate(1).ClosesAt
	e.editGate(func(g *GateRecord) { g.ClosesAt = e.clk.Now() }) // over, and not swept yet
	idle(NarrowClosing)
	e.editGate(func(g *GateRecord) { g.ClosesAt, g.State = closes, GateClosing })
	idle(NarrowClosing)
	e.editGate(func(g *GateRecord) { g.State = GateClosed })
	idle(NarrowClosed)
	e.editGate(func(g *GateRecord) { g.ClosesAt = e.clk.Now() }) // as after every room that ran its time
	idle(NarrowClosed)
	e.deleteDoc(EpochKey(loc, 1))
	idle(NarrowIncomplete)
}

// A binding that admits no viewers only revokes the excluded people's send.
func TestNarrowNowGroupRoomRevokesOnly(t *testing.T) {
	e := newEnv(t)
	e.clk.Set(tStart)
	a := e.join(e.mustAdmit("u1", 1))
	b := e.join(e.mustAdmit("u2", 2))
	res, err := e.svc.NarrowNow(e.ctx, subject, []string{"u2"})
	if err != nil || !slices.Equal(res.Revoked, []string{b}) || res.Viewers != nil || res.From != nil {
		t.Fatal(res, err)
	}
	if !e.fake.Sends(a) || e.fake.Sends(b) || e.tr.receives.Load() != 0 {
		t.Fatal("send rights or a receive update")
	}
}
