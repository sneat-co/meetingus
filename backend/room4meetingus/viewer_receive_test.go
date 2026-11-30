package room4meetingus

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	c "github.com/sneat-co/meetingus/backend/contract4meetingus"
	"github.com/sneat-co/meetingus/backend/internal/dailyfake"
	p "github.com/sneat-co/meetingus/backend/provider4meetingus"
)

const (
	hostID   = "u_host01"
	guestID  = "u_guest1"
	viewerID = "u_view01"
)

// newViewerEnv is a show room admitting viewers, at the start.
func newViewerEnv(t *testing.T, fakeOpts ...dailyfake.Option) *env {
	t.Helper()
	e := newEnvWith(t, fakeOpts, withRoomKind(RoomShow), withKinds(viewerKinds()...))
	e.clk.Set(tStart)
	return e
}

// admitAs admits and joins uid with one device of kind; it returns the session.
func (e *env) admitAs(uid string, kind c.ParticipantKind, n int) string {
	e.t.Helper()
	e.auth.Decide(oneDevice(kind))
	return e.join(e.mustAdmit(uid, n))
}

// providerUser is uid's provider user id (slot 1) in the current epoch.
func (e *env) providerUser(uid string) string {
	e.t.Helper()
	g := e.gate(e.currentEpoch())
	pe, ok := g.participant(uid)
	if !ok {
		e.t.Fatal("no participant", uid)
	}
	return pe.Alias + "-1"
}

func (e *env) yes(uid string) {
	e.t.Helper()
	if _, err := e.svc.SetConsent(e.ctx, c.ConsentChange{Subject: stageSubject, UserID: uid, Answer: c.ConsentYes, Wording: "broadcast-v1"}); err != nil {
		e.t.Fatal(err)
	}
}

func (e *env) syncReceive() ViewerReceive {
	e.t.Helper()
	res, err := e.svc.SyncViewerReceive(e.ctx, stageSubject)
	if err != nil {
		e.t.Fatal(err)
	}
	return res
}

// receives reports which of uids the viewer session receives, in order.
func (e *env) receives(viewer string, uids ...string) []bool {
	e.t.Helper()
	out := make([]bool, len(uids))
	for i, uid := range uids {
		out[i] = e.fake.Receives(viewer, e.providerUser(uid))
	}
	return out
}

func wantReceives(t *testing.T, got []bool, want ...bool) {
	t.Helper()
	if !slices.Equal(got, want) {
		t.Fatalf("receives %v, want %v", got, want)
	}
}

// The acceptance test (founder ruling 2026-11-19): a viewer receives only the
// people on stage and entitled, and follows the stage live with no
// reconnect, whether the provider replaces or merges an update.
func TestViewerReceivesOnlyOnStage(t *testing.T) {
	for name, mode := range map[string]dailyfake.PermissionUpdates{"merge": dailyfake.PermissionsMerge, "replace": dailyfake.PermissionsReplace} {
		t.Run(name, func(t *testing.T) {
			e := newViewerEnv(t, dailyfake.WithPermissionUpdates(mode))
			e.admitAs(hostID, c.KindHost, 1)
			e.admitAs(guestID, c.KindGuest, 2)
			v := e.admitAs(viewerID, c.KindViewer, 3)
			wantReceives(t, e.receives(v, hostID, guestID), false, false) // backstage, both of them

			st := e.setStage(stageChange(0, hostID))
			wantReceives(t, e.receives(v, hostID, guestID), false, false) // not yet synced
			e.syncReceive()
			wantReceives(t, e.receives(v, hostID, guestID), false, false) // on stage, but no broadcast consent
			e.yes(hostID)
			if res := e.syncReceive(); res.Sent != 1 || !slices.Equal(res.Viewers, []string{v}) {
				t.Fatalf("%+v", res)
			}
			wantReceives(t, e.receives(v, hostID, guestID), true, false)

			st = e.setStage(stageChange(st.Rev, hostID, guestID))
			e.yes(guestID)
			e.syncReceive()
			wantReceives(t, e.receives(v, hostID, guestID), true, true)

			e.setStage(stageChange(st.Rev, hostID))
			res := e.syncReceive()
			wantReceives(t, e.receives(v, hostID, guestID), true, false)
			if e.fake.Live(e.gate(1).RoomName) != 3 || !slices.Equal(res.Viewers, []string{v}) {
				t.Fatal("the viewer reconnected", res)
			}
		})
	}
}

// A viewer who joins mid-show gets a token that already carries the stage:
// the host is received, the guest backstage is not, before any sync.
func TestViewerTokenCarriesCurrentStage(t *testing.T) {
	e := newViewerEnv(t)
	e.admitAs(hostID, c.KindHost, 1)
	e.admitAs(guestID, c.KindGuest, 2)
	e.setStage(stageChange(0, hostID))
	e.yes(hostID)
	var mu sync.Mutex
	var reqs []p.TokenRequest
	e.tr.tokenOverride = func(r p.TokenRequest) (p.Credential, error) {
		mu.Lock()
		reqs = append(reqs, r)
		mu.Unlock()
		return e.tr.Transport.IssueEntryToken(context.Background(), r)
	}
	v := e.admitAs(viewerID, c.KindViewer, 3)
	wantReceives(t, e.receives(v, hostID, guestID), true, false)
	want := p.ReceiveFrom{e.providerUser(hostID): true, e.providerUser(guestID): false}
	if len(reqs) != 1 || !maps.Equal(reqs[0].ReceiveFrom, want) || e.tr.receives.Load() != 0 {
		t.Fatalf("%+v", reqs)
	}
	// a sending admission carries no list
	reqs = nil
	e.admitAs("u_host02", c.KindHost, 4)
	if len(reqs) != 1 || reqs[0].ReceiveFrom != nil {
		t.Fatalf("%+v", reqs)
	}
}

// A viewer entry whose stage read fails is abandoned (fail closed), and so
// is one whose on-air person holds a slot other than 1.
func TestViewerEntryFailsClosed(t *testing.T) {
	t.Run("read fails", func(t *testing.T) {
		e := newViewerEnv(t)
		e.admitAs(hostID, c.KindHost, 1)
		e.setStage(stageChange(0, hostID))
		tokens := e.tr.tokens.Load()
		e.db.fault = failNth("read", "revocations/"+hostID, 1)
		e.auth.Decide(oneDevice(c.KindViewer))
		if r := e.enter(viewerID, 2); r.Reason != c.ReasonProviderUnavailable || e.tr.tokens.Load() != tokens {
			t.Fatalf("%+v", r)
		}
	})
	t.Run("slot 2", func(t *testing.T) {
		e := newViewerEnv(t)
		e.admitAs(hostID, c.KindHost, 1)
		e.setStage(stageChange(0, hostID))
		e.yes(hostID)
		g := e.gate(1)
		g.Credentials[0].Slot = 2
		e.put(EpochKey(loc, 1), &g)
		e.auth.Decide(oneDevice(c.KindViewer))
		if r := e.enter(viewerID, 2); r.Reason != c.ReasonProviderUnavailable {
			t.Fatalf("%+v", r)
		}
	})
	t.Run("epoch moved", func(t *testing.T) {
		e := newViewerEnv(t)
		e.admitAs(hostID, c.KindHost, 1)
		e.svc.hooks.afterProvider = func() {
			g, r := e.gate(1), e.room()
			g.Epoch, r.CurrentEpoch = 2, 2
			e.put(EpochKey(loc, 2), &g)
			e.put(RoomKey(loc), &r)
		}
		e.auth.Decide(oneDevice(c.KindViewer))
		if r := e.enter(viewerID, 2); r.Outcome != OutcomeRefused {
			t.Fatalf("%+v", r)
		}
	})
}

// The stage moving between the presence read and the send starts the sync
// over; one that never settles is ErrStageMoving with nothing sent.
func TestViewerReceiveStageMovesDuringPresence(t *testing.T) {
	e := newViewerEnv(t)
	e.admitAs(hostID, c.KindHost, 1)
	v := e.admitAs(viewerID, c.KindViewer, 2)
	e.yes(hostID)
	rev := 0
	moved := false
	e.tr.presenceHook = func() {
		if !moved {
			moved = true
			rev = e.setStage(stageChange(rev, hostID)).Rev
		}
	}
	if res := e.syncReceive(); res.Sent != 1 || res.Rev != rev || !res.From[e.providerUser(hostID)] {
		t.Fatalf("%+v", res)
	}
	wantReceives(t, e.receives(v, hostID), true)

	e.tr.presenceHook = func() { rev = e.setStage(stageChange(rev)).Rev }
	sent := e.tr.receives.Load()
	if _, err := e.svc.SyncViewerReceive(e.ctx, stageSubject); !errors.Is(err, ErrStageMoving) || e.tr.receives.Load() != sent {
		t.Fatal(err)
	}
	wantReceives(t, e.receives(v, hostID), true)
}

// A change after the send is caught by the verifying read and sent again;
// one that keeps changing stops after maxReceiveRounds sends.
func TestViewerReceiveVerifiesAfterSend(t *testing.T) {
	e := newViewerEnv(t)
	e.admitAs(hostID, c.KindHost, 1)
	v := e.admitAs(viewerID, c.KindViewer, 2)
	e.yes(hostID)
	st := e.setStage(stageChange(0, hostID))
	once := false
	e.tr.receiveHook = func() {
		if !once {
			once = true
			st = e.setStage(stageChange(st.Rev))
		}
	}
	if res := e.syncReceive(); res.Sent != 2 || res.Rev != st.Rev || res.From[e.providerUser(hostID)] {
		t.Fatalf("%+v", res)
	}
	wantReceives(t, e.receives(v, hostID), false)

	on := false
	e.tr.receiveHook = func() {
		on = !on
		if on {
			st = e.setStage(stageChange(st.Rev, hostID))
		} else {
			st = e.setStage(stageChange(st.Rev))
		}
	}
	res, err := e.svc.SyncViewerReceive(e.ctx, stageSubject)
	if !errors.Is(err, ErrStageMoving) || res.Sent != maxReceiveRounds {
		t.Fatal(res, err)
	}
	// a stage revision that moves without changing the list needs no resend
	e.tr.receiveHook = func() { st := e.room().Stage; e.setStage(stageChange(st.Rev, st.OnAir...)) }
	if res := e.syncReceive(); res.Sent != 1 {
		t.Fatalf("%+v", res)
	}
}

// No viewers: no provider call; the list is still built.
func TestViewerReceiveNoViewersNoCall(t *testing.T) {
	e := newViewerEnv(t)
	e.admitAs(hostID, c.KindHost, 1)
	e.yes(hostID)
	e.setStage(stageChange(0, hostID))
	res := e.syncReceive()
	if res.Sent != 0 || len(res.Viewers) != 0 || e.tr.receives.Load() != 0 || !res.From[e.providerUser(hostID)] || res.Idle {
		t.Fatalf("%+v", res)
	}
}

// No room, and a closing or closed gate, are no-ops.
func TestViewerReceiveIdle(t *testing.T) {
	e := newViewerEnv(t)
	if res := e.syncReceive(); !res.Idle || e.tr.providerCalls() != 0 {
		t.Fatalf("no room: %+v", res)
	}
	e.admitAs(hostID, c.KindHost, 1)
	e.admitAs(viewerID, c.KindViewer, 2)
	calls := e.tr.providerCalls()
	e.clk.Set(e.gate(1).ClosesAt)
	if res := e.syncReceive(); !res.Idle || e.tr.providerCalls() != calls || e.tr.receives.Load() != 0 {
		t.Fatalf("past ClosesAt: %+v", res)
	}
	e.clk.Set(tStart)
	g := e.gate(1)
	g.State = GateClosing
	e.put(EpochKey(loc, 1), &g)
	if res := e.syncReceive(); !res.Idle || e.tr.receives.Load() != 0 {
		t.Fatalf("closing: %+v", res)
	}
}

// The gate closing during a sync ends it as a no-op, at either later read.
func TestViewerReceiveClosesDuringSync(t *testing.T) {
	closeGate := func(e *env) func() {
		return func() {
			g := e.gate(1)
			g.State = GateClosed
			e.put(EpochKey(loc, 1), &g)
		}
	}
	e := newViewerEnv(t)
	e.admitAs(hostID, c.KindHost, 1)
	e.admitAs(viewerID, c.KindViewer, 2)
	e.tr.presenceHook = closeGate(e)
	if res := e.syncReceive(); !res.Idle || e.tr.receives.Load() != 0 {
		t.Fatalf("%+v", res)
	}
	e = newViewerEnv(t)
	e.admitAs(hostID, c.KindHost, 1)
	e.admitAs(viewerID, c.KindViewer, 2)
	e.tr.receiveHook = closeGate(e)
	if res := e.syncReceive(); !res.Idle || res.Sent != 1 {
		t.Fatalf("%+v", res)
	}
}

// Failures are returned with what is known so far.
func TestViewerReceiveFailures(t *testing.T) {
	t.Run("not a viewer binding", func(t *testing.T) {
		e := newEnv(t)
		if _, err := e.svc.SyncViewerReceive(e.ctx, stageSubject); !errors.Is(err, ErrInvalidRequest) {
			t.Fatal(err)
		}
		if _, err := e.svc.SyncViewerReceive(e.ctx, c.Subject{Product: "other", SpaceID: space, MeetingID: meetingID}); !errors.Is(err, ErrInvalidRequest) {
			t.Fatal(err)
		}
	})
	setup := func(t *testing.T) (*env, string) {
		e := newViewerEnv(t)
		e.admitAs(hostID, c.KindHost, 1)
		v := e.admitAs(viewerID, c.KindViewer, 2)
		e.yes(hostID)
		e.setStage(stageChange(0, hostID))
		return e, v
	}
	t.Run("storage", func(t *testing.T) {
		e, _ := setup(t)
		e.db.fault = failNth("read", "revocations/"+hostID, 1)
		if _, err := e.svc.SyncViewerReceive(e.ctx, stageSubject); err == nil {
			t.Fatal("no error")
		}
		e.db.fault = failNth("read", "revocations/"+hostID, 2)
		if _, err := e.svc.SyncViewerReceive(e.ctx, stageSubject); err == nil {
			t.Fatal("no error at the second read")
		}
		e.db.fault = failNth("read", "revocations/"+hostID, 3)
		res, err := e.svc.SyncViewerReceive(e.ctx, stageSubject)
		if err == nil || res.Sent != 1 {
			t.Fatal("verifying read", res, err)
		}
	})
	t.Run("presence", func(t *testing.T) {
		e, _ := setup(t)
		e.tr.presenceErr.Store(p.NewError(p.KindTruncated, "presence", 0))
		res, err := e.svc.SyncViewerReceive(e.ctx, stageSubject)
		if !errors.Is(err, p.ErrTruncated) || res.Room == "" || res.From != nil {
			t.Fatal(res, err)
		}
	})
	t.Run("update", func(t *testing.T) {
		e, v := setup(t)
		e.tr.receiveErr.Store(p.NewError(p.KindUnknownOutcome, "update_receive", 0))
		res, err := e.svc.SyncViewerReceive(e.ctx, stageSubject)
		if !errors.Is(err, p.ErrUnknownOutcome) || res.Sent != 0 || !slices.Equal(res.Viewers, []string{v}) || res.From == nil {
			t.Fatal(res, err)
		}
	})
	t.Run("another account", func(t *testing.T) {
		e, _ := setup(t)
		g := e.gate(1)
		g.Account = "acct2"
		e.put(EpochKey(loc, 1), &g)
		if _, err := e.svc.SyncViewerReceive(e.ctx, stageSubject); !errors.Is(err, errProvider) {
			t.Fatal(err)
		}
	})
	slot2 := func(e *env) {
		g := e.gate(1)
		g.Credentials[0].Slot = 2
		e.put(EpochKey(loc, 1), &g)
	}
	t.Run("slot 2", func(t *testing.T) {
		e, _ := setup(t)
		slot2(e)
		if _, err := e.svc.SyncViewerReceive(e.ctx, stageSubject); !errors.Is(err, errReceiveSlots) || e.tr.receives.Load() != 0 {
			t.Fatal(err)
		}
	})
	t.Run("slot 2 after the send", func(t *testing.T) {
		e, _ := setup(t)
		e.tr.receiveHook = func() { slot2(e) }
		if res, err := e.svc.SyncViewerReceive(e.ctx, stageSubject); !errors.Is(err, errReceiveSlots) || res.Sent != 1 {
			t.Fatal(res, err)
		}
	})
	t.Run("new epoch after the send", func(t *testing.T) {
		e, _ := setup(t)
		e.tr.receiveHook = func() {
			g, r := e.gate(1), e.room()
			g.Epoch, g.RoomName, r.CurrentEpoch = 2, "as-grpt-"+strings.Repeat("z", 40), 2
			e.put(EpochKey(loc, 2), &g)
			e.put(RoomKey(loc), &r)
		}
		// the next round reads the new epoch, whose room the provider has not
		res, err := e.svc.SyncViewerReceive(e.ctx, stageSubject)
		if err == nil || res.Epoch != 2 || res.Sent != 0 {
			t.Fatal(res, err)
		}
	})
}

// receiveFrom: entitled people true, every other sender an explicit false
// (present ones first), viewers never listed, the cap respected.
func TestReceiveFromList(t *testing.T) {
	alias := func(i int) string { return strings.Repeat("a", 30) + string(rune('A'+i/26)) + string(rune('a'+i%26)) }
	g := &GateRecord{}
	var present []p.PresentParticipant
	for i := range 40 {
		uid := "u" + alias(i)[30:]
		kind := c.KindGuest
		if i == 5 {
			kind = c.KindViewer
		}
		g.Participants = append(g.Participants, ParticipantEntry{UserID: uid, Alias: alias(i), Kind: string(kind)})
		g.Credentials = append(g.Credentials, CredentialEntry{UserID: uid, Alias: alias(i), Slot: 1, ViewOnly: kind.ViewOnly()})
	}
	g.Participants = append(g.Participants, ParticipantEntry{UserID: "u_bad", Alias: "short", Kind: string(c.KindHost)})
	for _, i := range []int{39, 5} {
		a, _ := p.ParseAlias(alias(i))
		present = append(present, p.PresentParticipant{SessionID: "s" + alias(i)[30:], UserID: p.UserID(a, 1), Alias: a, Slot: 1})
	}
	stranger, _ := p.ParseAlias(strings.Repeat("s", 32))
	present = append(present, p.PresentParticipant{SessionID: "s-stranger", UserID: p.UserID(stranger, 1), Alias: stranger, Slot: 1})
	v := stageView{room: &RoomRecord{Stage: &c.Stage{OnAir: []string{"u" + alias(0)[30:], "u" + alias(38)[30:], "u_absent", "u_bad"}}}, gate: g}
	from, err := receiveFrom(v, []string{"u" + alias(0)[30:], "u_absent", "u_bad"}, present)
	if err != nil {
		t.Fatal(err)
	}
	if len(from) != p.MaxShowConnections || !from[alias(0)+"-1"] || from[alias(39)+"-1"] {
		t.Fatal(len(from), from)
	}
	for id, want := range map[string]bool{alias(39) + "-1": false, stranger.String() + "-1": false, alias(38) + "-1": false} {
		if got, set := from[id]; !set || got != want {
			t.Errorf("%s: %v %v", id, got, set)
		}
	}
	if _, set := from[alias(5)+"-1"]; set {
		t.Fatal("a viewer listed")
	}
	if got := viewerSessions(g, present); !slices.Equal(got, []string{"s" + alias(5)[30:]}) {
		t.Fatal(got)
	}
	// a stage over MaxOnAir lists none of it
	v.room.Stage.OnAir = make([]string, c.MaxOnAir+1)
	if _, err := receiveFrom(v, nil, nil); err != nil {
		t.Fatal(err)
	}
	if e, r := v.split(tStart); e != nil || r != nil {
		t.Fatal(e, r)
	}
}

// ---- worker -----------------------------------------------------------------

func newWorker(t *testing.T, e *env, l ViewerReceiveLimits) *ViewerReceiveWorker {
	t.Helper()
	w, err := NewViewerReceiveWorker(e.svc, l)
	if err != nil {
		t.Fatal(err)
	}
	w.jitter = func(d time.Duration) time.Duration { return d }
	return w
}

// runDue starts the syncs due now, waits for them and returns the next due
// instant (what one turn of Start does, synchronously).
func (w *ViewerReceiveWorker) runDue(ctx context.Context) time.Time {
	var wg sync.WaitGroup
	w.dispatch(ctx, &wg)
	wg.Wait()
	return w.next()
}

func (w *ViewerReceiveWorker) roomOf(sub c.Subject) receiveRoom {
	w.mu.Lock()
	defer w.mu.Unlock()
	if r := w.rooms[sub]; r != nil {
		return *r
	}
	return receiveRoom{}
}

// The race "token minted at stage N, stage N+1, then the viewer joins" is
// closed by the settle ticks after the stage change.
func TestViewerReceiveSettleTickFixesLateJoin(t *testing.T) {
	e := newViewerEnv(t)
	e.admitAs(hostID, c.KindHost, 1)
	e.yes(hostID)
	st := e.setStage(stageChange(0, hostID))
	e.auth.Decide(oneDevice(c.KindViewer))
	minted := e.mustAdmit(viewerID, 2) // stage N: the host is received
	e.setStage(stageChange(st.Rev))    // stage N+1: nobody on air
	w := newWorker(t, e, ViewerReceiveLimits{})
	w.Hint(e.ctx, stageSubject)
	w.runDue(e.ctx) // nobody connected yet: no call
	if e.tr.receives.Load() != 0 {
		t.Fatal("sent without viewers")
	}
	v := e.join(minted) // the old token joins
	wantReceives(t, e.receives(v, hostID), true)
	e.clk.Add(3 * time.Second)
	w.runDue(e.ctx)
	wantReceives(t, e.receives(v, hostID), false)
	if r := w.roomOf(stageSubject); !r.due.Equal(e.clk.Now().Add(3 * time.Second)) {
		t.Fatal(r.due)
	}
	// after the settle window: every 15 s
	e.clk.Add(p.MaxTokenLifetime + p.TokenSkew)
	w.runDue(e.ctx)
	if r := w.roomOf(stageSubject); !r.due.Equal(e.clk.Now().Add(15 * time.Second)) {
		t.Fatal(r.due)
	}
}

// Hints coalesce: many hints, one sync; a not-yet-due room is not synced.
func TestViewerReceiveWorkerCoalesces(t *testing.T) {
	e := newViewerEnv(t)
	e.admitAs(hostID, c.KindHost, 1)
	e.admitAs(viewerID, c.KindViewer, 2)
	w := newWorker(t, e, ViewerReceiveLimits{})
	for range 5 {
		w.Hint(e.ctx, stageSubject)
	}
	presences := e.tr.presences.Load()
	next := w.runDue(e.ctx)
	if e.tr.presences.Load() != presences+1 || e.tr.receives.Load() != 1 || !next.Equal(e.clk.Now().Add(3*time.Second)) {
		t.Fatal(e.tr.presences.Load()-presences, e.tr.receives.Load(), next)
	}
	w.runDue(e.ctx) // not due
	if e.tr.receives.Load() != 1 {
		t.Fatal("synced before due")
	}
	// a room that becomes idle is dropped; nothing tracked: no next
	e.clk.Set(e.gate(1).ClosesAt)
	w.Hint(e.ctx, stageSubject)
	if next := w.runDue(e.ctx); !next.IsZero() || len(w.rooms) != 0 {
		t.Fatal(next, w.rooms)
	}
}

// RecheckAt: a running turn's end is a sync instant of its own.
func TestViewerReceiveRecheckAtTurnEnd(t *testing.T) {
	e := newViewerEnv(t)
	e.admitAs(hostID, c.KindHost, 1)
	e.acceptTurn("u_call01")
	ends := e.room().Stage.Turn.EndsAt
	res := e.syncReceive()
	if !res.RecheckAt.Equal(ends) {
		t.Fatalf("%+v", res)
	}
	w := newWorker(t, e, ViewerReceiveLimits{SettleEvery: time.Hour, Reconcile: time.Hour})
	w.Hint(e.ctx, stageSubject)
	if next := w.runDue(e.ctx); !next.Equal(ends) {
		t.Fatal(next, ends)
	}
}

// Failures back off 1, 2, 4, 5, 5 s.
func TestViewerReceiveWorkerBacksOff(t *testing.T) {
	e := newViewerEnv(t)
	e.admitAs(viewerID, c.KindViewer, 1)
	e.tr.receiveErr.Store(p.NewError(p.KindUnknownOutcome, "update_receive", 0))
	w := newWorker(t, e, ViewerReceiveLimits{EjectAfter: time.Hour})
	w.Hint(e.ctx, stageSubject)
	for _, want := range []time.Duration{1, 2, 4, 5, 5} {
		next := w.runDue(e.ctx)
		if d := next.Sub(e.clk.Now()); d != want*time.Second {
			t.Fatal(d, want)
		}
		e.clk.Set(next)
	}
	clearErr(&e.tr.receiveErr)
	w.runDue(e.ctx)
	if r := w.roomOf(stageSubject); r.backoff != 0 || !r.failingSince.IsZero() {
		t.Fatalf("%+v", r)
	}
}

// Fail closed: a narrowing update that keeps failing for 10 s ejects the
// viewers; a widening one never does.
func TestViewerReceiveWorkerEjectsOnlyOnNarrowing(t *testing.T) {
	setup := func(t *testing.T) (*env, *ViewerReceiveWorker, string) {
		e := newViewerEnv(t)
		e.admitAs(hostID, c.KindHost, 1)
		v := e.admitAs(viewerID, c.KindViewer, 2)
		e.yes(hostID)
		w := newWorker(t, e, ViewerReceiveLimits{Settle: time.Second})
		return e, w, v
	}
	fail := func(e *env) { e.tr.receiveErr.Store(p.NewError(p.KindUnknownOutcome, "update_receive", 0)) }
	// runFor runs the worker at every due instant up to d from now.
	runFor := func(e *env, w *ViewerReceiveWorker, d time.Duration) {
		end := e.clk.Now().Add(d)
		for {
			next := w.runDue(e.ctx)
			if next.IsZero() || next.After(end) {
				return
			}
			e.clk.Set(next)
		}
	}
	t.Run("widening", func(t *testing.T) {
		e, w, v := setup(t)
		w.Hint(e.ctx, stageSubject)
		w.runDue(e.ctx) // confirms "nobody"
		e.clk.Add(2 * time.Second)
		e.setStage(stageChange(0, hostID)) // the host goes on: widening
		fail(e)
		runFor(e, w, 30*time.Second)
		if e.tr.ejects.Load() != 0 || e.fake.Live(e.gate(1).RoomName) != 2 {
			t.Fatal("ejected on a widening failure")
		}
		_ = v
	})
	t.Run("narrowing", func(t *testing.T) {
		e, w, v := setup(t)
		st := e.setStage(stageChange(0, hostID))
		w.Hint(e.ctx, stageSubject)
		w.runDue(e.ctx)
		wantReceives(t, e.receives(v, hostID), true)
		e.clk.Add(2 * time.Second)
		e.setStage(stageChange(st.Rev)) // the host goes off: narrowing
		fail(e)
		runFor(e, w, 9*time.Second)
		if e.tr.ejects.Load() != 0 {
			t.Fatal("ejected too early")
		}
		runFor(e, w, 6*time.Second)
		if e.tr.ejects.Load() != 1 || e.fake.Live(e.gate(1).RoomName) != 1 || !strings.Contains(logs.all(), "viewers ejected (fail closed)") {
			t.Fatal("not ejected", e.tr.ejects.Load())
		}
		if r := w.roomOf(stageSubject); r.viewers != nil || !r.failingSince.IsZero() {
			t.Fatalf("%+v", r)
		}
	})
	t.Run("after a restart any failure narrows", func(t *testing.T) {
		e, w, _ := setup(t)
		e.setStage(stageChange(0, hostID))
		e.clk.Add(2 * time.Second)
		fail(e)
		w.Hint(e.ctx, stageSubject)
		w.mu.Lock()
		w.rooms[stageSubject].settleUntil = time.Time{} // outside the settle window
		w.mu.Unlock()
		runFor(e, w, 13*time.Second)
		if e.tr.ejects.Load() != 1 {
			t.Fatal("not ejected")
		}
	})
	t.Run("eject fails, then a gone viewer counts as ejected", func(t *testing.T) {
		e, w, _ := setup(t)
		fail(e)
		e.tr.ejectErr.Store(p.NewError(p.KindUnavailable, "eject", 0))
		w.Hint(e.ctx, stageSubject)
		runFor(e, w, 13*time.Second)
		if e.tr.ejects.Load() == 0 || w.roomOf(stageSubject).viewers == nil {
			t.Fatal("eject not attempted, or viewers forgotten")
		}
		e.tr.ejectErr.Store(p.NewError(p.KindNotLive, "eject", 0))
		runFor(e, w, 6*time.Second)
		if w.roomOf(stageSubject).viewers != nil {
			t.Fatal("not-live eject not taken as done")
		}
	})
	t.Run("presence failing: nothing known to eject", func(t *testing.T) {
		e, w, _ := setup(t)
		e.tr.presenceErr.Store(p.NewError(p.KindUnavailable, "presence", 0))
		w.Hint(e.ctx, stageSubject)
		runFor(e, w, 20*time.Second)
		if e.tr.ejects.Load() != 0 {
			t.Fatal("ejected without known viewers")
		}
		if n := strings.Count(logs.all(), "no viewer session is known to eject (retried)"); n != 1 {
			t.Fatal("blind failure not logged once", n)
		}
	})
}

// Start runs until its context ends, woken by hints and by its timer.
func TestViewerReceiveWorkerStart(t *testing.T) {
	e := newViewerEnv(t)
	e.admitAs(viewerID, c.KindViewer, 1)
	w := newWorker(t, e, ViewerReceiveLimits{Settle: time.Millisecond, SettleEvery: time.Millisecond, Reconcile: time.Millisecond, Refresh: time.Millisecond,
		MinBackoff: time.Millisecond, MaxBackoff: time.Millisecond})
	ctx, cancel := context.WithCancel(e.ctx)
	done := make(chan error, 1)
	go func() { done <- w.Start(ctx) }()
	w.Hint(ctx, stageSubject)
	waitFor(t, func() bool { return e.tr.receives.Load() >= 1 })
	for e.tr.receives.Load() < 3 { // the timer keeps it reconciling
		e.clk.Add(time.Millisecond)
		time.Sleep(time.Millisecond)
	}
	cancel()
	if err := <-done; !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	// nothing tracked: it waits for a hint or the end only
	ctx, cancel = context.WithCancel(e.ctx)
	cancel()
	if err := newWorker(t, e, ViewerReceiveLimits{}).Start(ctx); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
}

func waitFor(t *testing.T, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for !cond() {
		if time.Now().After(deadline) {
			t.Fatal("timed out")
		}
		time.Sleep(time.Millisecond)
	}
}

func TestViewerReceiveWorkerConfig(t *testing.T) {
	e := newViewerEnv(t)
	for name, l := range map[string]ViewerReceiveLimits{
		"negative":         {Settle: -1},
		"negative rooms":   {MaxRooms: -1},
		"backoff inverted": {MinBackoff: 2 * time.Second, MaxBackoff: time.Second},
	} {
		if _, err := NewViewerReceiveWorker(e.svc, l); !errors.Is(err, ErrInvalidConfig) {
			t.Error(name, err)
		}
	}
	if _, err := NewViewerReceiveWorker(nil, ViewerReceiveLimits{}); !errors.Is(err, ErrInvalidConfig) {
		t.Fatal(err)
	}
	plain, err := New(append(validOpts()[:0:0], replaceTransport(validOpts(), plainTransport{})...)...)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := NewViewerReceiveWorker(plain, ViewerReceiveLimits{}); !errors.Is(err, ErrInvalidConfig) {
		t.Fatal(err)
	}
	// hints beyond MaxRooms are dropped
	w := newWorker(t, e, ViewerReceiveLimits{MaxRooms: 1})
	w.Hint(e.ctx, stageSubject)
	w.Hint(e.ctx, c.Subject{Product: product, SpaceID: space, MeetingID: "sess2"})
	if len(w.rooms) != 1 || !strings.Contains(logs.all(), "hint dropped") {
		t.Fatal(w.rooms)
	}
}

// plainTransport is a Transport without the ReceiveUpdater capability.
type plainTransport struct{ p.Transport }

func replaceTransport(opts []Option, t p.Transport) []Option {
	return append(opts, WithTransport("acct1", p.ModeTest, t))
}

// A binding admitting viewers needs a transport that can update what they
// receive; one without viewers does not.
func TestConfigViewerBindingNeedsReceiveUpdater(t *testing.T) {
	if _, err := New(append(replaceTransport(validOpts(), plainTransport{}), withRoomKind(RoomShow), withKinds(viewerKinds()...))...); !errors.Is(err, ErrInvalidConfig) {
		t.Fatal(err)
	}
	if _, err := New(append(replaceTransport(validOpts(), plainTransport{}), withRoomKind(RoomShow), withKinds(c.ShowKinds()...))...); err != nil {
		t.Fatal(err)
	}
}

func TestNarrows(t *testing.T) {
	for _, tc := range []struct {
		from, to p.ReceiveFrom
		want     bool
	}{
		{p.ReceiveFrom{"a": true}, p.ReceiveFrom{"a": true, "b": true}, false},
		{p.ReceiveFrom{"a": true}, p.ReceiveFrom{"a": false}, true},
		{p.ReceiveFrom{"a": true}, p.ReceiveFrom{}, true},
		{p.ReceiveFrom{"a": false}, p.ReceiveFrom{}, false},
	} {
		if got := narrows(tc.from, tc.to); got != tc.want {
			t.Errorf("%v -> %v: %v", tc.from, tc.to, got)
		}
	}
}

// AskStage review requirement: the receive list is OnAir ∩ broadcast-
// entitled, the OnAirLayout filter. (a) A guest the host put on stage
// without broadcast consent is NOT received, neither by a token minted then
// nor after a sync. (b) A guest on stage who withdraws consent stops being
// received after the next sync, on the same connection (no reconnect).
func TestViewerReceiveGuestConsent(t *testing.T) {
	e := newViewerEnv(t)
	e.admitAs(hostID, c.KindHost, 1)
	e.admitAs(guestID, c.KindGuest, 2)
	e.yes(hostID)
	st := e.setStage(stageChange(0, hostID, guestID)) // the guest has not answered
	v := e.admitAs(viewerID, c.KindViewer, 3)
	wantReceives(t, e.receives(v, hostID, guestID), true, false) // (a) at mint
	if res := e.syncReceive(); res.From[e.providerUser(guestID)] {
		t.Fatalf("%+v", res)
	}
	wantReceives(t, e.receives(v, hostID, guestID), true, false) // (a) after a sync

	e.yes(guestID)
	e.syncReceive()
	wantReceives(t, e.receives(v, hostID, guestID), true, true)
	if _, err := e.svc.SetConsent(e.ctx, c.ConsentChange{Subject: stageSubject, UserID: guestID, Answer: c.ConsentWithdrawn, Wording: "broadcast-v1"}); err != nil {
		t.Fatal(err)
	}
	if e.room().Stage.Rev != st.Rev {
		t.Fatal("the stage moved: the test must show a consent change alone")
	}
	res := e.syncReceive()
	wantReceives(t, e.receives(v, hostID, guestID), true, false) // (b)
	if res.Sent != 1 || !slices.Equal(res.Viewers, []string{v}) || e.fake.Live(e.gate(1).RoomName) != 3 {
		t.Fatalf("reconnected or not sent: %+v", res)
	}
}

// Review round 1 (meetingus#41): another product's rooms are never tracked;
// a subject that cannot sync is dropped, not retried forever.
func TestViewerReceiveWorkerIgnoresOtherProducts(t *testing.T) {
	e := newViewerEnv(t)
	w := newWorker(t, e, ViewerReceiveLimits{})
	w.Hint(e.ctx, c.Subject{Product: "other", SpaceID: space, MeetingID: meetingID})
	w.HintPresence(e.ctx, c.Subject{Product: "other", SpaceID: space, MeetingID: meetingID})
	if len(w.rooms) != 0 {
		t.Fatal(w.rooms)
	}
	other := c.Subject{Product: "other", SpaceID: space, MeetingID: meetingID}
	w.rooms[other] = &receiveRoom{} // e.g. a binding removed since the hint
	if next := w.runDue(e.ctx); !next.IsZero() || len(w.rooms) != 0 {
		t.Fatal(next, w.rooms)
	}
}

// A presence hint syncs at once but does not open the settle window.
func TestViewerReceiveHintPresence(t *testing.T) {
	e := newViewerEnv(t)
	e.admitAs(viewerID, c.KindViewer, 1)
	w := newWorker(t, e, ViewerReceiveLimits{})
	w.HintPresence(e.ctx, stageSubject)
	next := w.runDue(e.ctx)
	if e.tr.receives.Load() != 1 || !next.Equal(e.clk.Now().Add(15*time.Second)) || !w.roomOf(stageSubject).settleUntil.IsZero() {
		t.Fatal(e.tr.receives.Load(), next)
	}
}

// Unchanged list and viewers: no send, until Refresh; a new viewer always
// gets one.
func TestViewerReceiveSkipsUnchanged(t *testing.T) {
	e := newViewerEnv(t)
	e.admitAs(hostID, c.KindHost, 1)
	e.yes(hostID)
	e.setStage(stageChange(0, hostID))
	e.admitAs(viewerID, c.KindViewer, 2)
	w := newWorker(t, e, ViewerReceiveLimits{Refresh: 20 * time.Second})
	w.Hint(e.ctx, stageSubject)
	w.runDue(e.ctx)
	if e.tr.receives.Load() != 1 {
		t.Fatal(e.tr.receives.Load())
	}
	e.clk.Add(3 * time.Second)
	w.runDue(e.ctx)
	if e.tr.receives.Load() != 1 {
		t.Fatal("resent an unchanged list")
	}
	e.admitAs("u_viewer2", c.KindViewer, 3) // a new viewer session
	e.clk.Add(3 * time.Second)
	w.runDue(e.ctx)
	if e.tr.receives.Load() != 2 {
		t.Fatal("new viewer not sent", e.tr.receives.Load())
	}
	e.clk.Add(21 * time.Second) // Refresh
	w.runDue(e.ctx)
	if e.tr.receives.Load() != 3 {
		t.Fatal("not refreshed", e.tr.receives.Load())
	}
	k := &receiveKnown{room: "r", applied: p.ReceiveFrom{"a": true}}
	if k.unchanged("other", p.ReceiveFrom{"a": true}, nil) || !k.unchanged("r", p.ReceiveFrom{"a": true}, nil) {
		t.Fatal("room not compared")
	}
}

// Rate limited during settle, with nothing known to narrow: retried, never
// ejected (no eject storm under provider pressure); known narrowing still
// ejects.
func TestViewerReceiveRateLimitedDoesNotEject(t *testing.T) {
	e := newViewerEnv(t)
	e.admitAs(hostID, c.KindHost, 1)
	e.admitAs(viewerID, c.KindViewer, 2)
	e.tr.receiveErr.Store(p.NewError(p.KindRateLimited, "update_receive", 0))
	w := newWorker(t, e, ViewerReceiveLimits{})
	w.Hint(e.ctx, stageSubject)
	end := e.clk.Now().Add(30 * time.Second)
	for {
		next := w.runDue(e.ctx)
		if next.After(end) {
			break
		}
		e.clk.Set(next)
	}
	if e.tr.ejects.Load() != 0 {
		t.Fatal("ejected on rate limits")
	}
}

// A hint during a sync re-runs it at once, even when the sync saw the room
// idle; a stopped worker leaves the room for the next start.
func TestViewerReceiveHintDuringSync(t *testing.T) {
	e := newViewerEnv(t)
	e.admitAs(viewerID, c.KindViewer, 1)
	w := newWorker(t, e, ViewerReceiveLimits{})
	w.Hint(e.ctx, stageSubject)
	e.tr.presenceHook = func() { w.HintPresence(e.ctx, stageSubject) }
	if next := w.runDue(e.ctx); !next.Equal(e.clk.Now()) {
		t.Fatal(next)
	}
	e.tr.presenceHook = func() {
		g := e.gate(1)
		g.State = GateClosed
		e.put(EpochKey(loc, 1), &g)
		w.HintPresence(e.ctx, stageSubject)
	}
	if next := w.runDue(e.ctx); !next.Equal(e.clk.Now()) || len(w.rooms) != 1 {
		t.Fatal(next, w.rooms)
	}
	e.tr.presenceHook = nil
	ctx, cancel := context.WithCancel(e.ctx)
	cancel()
	w.runDue(ctx)
	if r := w.roomOf(stageSubject); r.running || len(w.rooms) != 1 {
		t.Fatalf("%+v", r)
	}
}

// Concurrency bounds the syncs in flight; a room left waiting stays due.
func TestViewerReceiveConcurrency(t *testing.T) {
	e := newViewerEnv(t)
	e.admitAs(viewerID, c.KindViewer, 1)
	w := newWorker(t, e, ViewerReceiveLimits{Concurrency: 1})
	w.Hint(e.ctx, stageSubject)
	w.Hint(e.ctx, c.Subject{Product: product, SpaceID: space, MeetingID: "sess2"})
	if next := w.runDue(e.ctx); !next.Equal(e.clk.Now()) || len(w.rooms) != 2 && len(w.rooms) != 1 {
		t.Fatal(next, len(w.rooms))
	}
	w.runDue(e.ctx)
	if len(w.rooms) != 1 {
		t.Fatal(len(w.rooms))
	}
	if _, err := NewViewerReceiveWorker(e.svc, ViewerReceiveLimits{Concurrency: -1}); !errors.Is(err, ErrInvalidConfig) {
		t.Fatal(err)
	}
	if d := addJitter(10 * time.Second); d < 10*time.Second || d > 12*time.Second {
		t.Fatal(d)
	}
}

// A worker starts once.
func TestViewerReceiveWorkerStartsOnce(t *testing.T) {
	e := newViewerEnv(t)
	w := newWorker(t, e, ViewerReceiveLimits{})
	ctx, cancel := context.WithCancel(e.ctx)
	done := make(chan error, 1)
	go func() { done <- w.Start(ctx) }()
	waitFor(t, w.started.Load)
	if err := w.Start(ctx); !errors.Is(err, ErrInvalidRequest) {
		t.Fatal(err)
	}
	cancel()
	if err := <-done; !errors.Is(err, context.Canceled) {
		t.Fatalf("Start returned %v, want context.Canceled", err)
	}
}

// Review round 2 (meetingus#41): a failed send leaves nothing to skip on.
// A widening send that failed (and may have landed), then a narrowing back
// to the confirmed list, must still send.
func TestViewerReceiveFailedWideningThenNarrowingSends(t *testing.T) {
	e := newViewerEnv(t)
	e.admitAs(hostID, c.KindHost, 1)
	v := e.admitAs(viewerID, c.KindViewer, 2)
	e.yes(hostID)
	w := newWorker(t, e, ViewerReceiveLimits{Settle: time.Second})
	w.Hint(e.ctx, stageSubject)
	w.runDue(e.ctx) // confirms "nobody"
	e.clk.Add(2 * time.Second)
	st := e.setStage(stageChange(0, hostID))
	e.tr.receiveErr.Store(p.NewError(p.KindUnknownOutcome, "update_receive", 0))
	e.tr.receiveHook = func() { // the provider applied it all the same
		_ = e.tr.Transport.(p.ReceiveUpdater).UpdateReceive(e.ctx, e.gate(1).RoomName, []string{v}, p.ReceiveFrom{e.providerUser(hostID): true})
	}
	w.HintPresence(e.ctx, stageSubject)
	w.runDue(e.ctx)
	if r := w.roomOf(stageSubject); r.confirmed != nil || !r.applied[e.providerUser(hostID)] {
		t.Fatalf("%+v", r)
	}
	e.tr.receiveHook = nil
	clearErr(&e.tr.receiveErr)
	e.setStage(stageChange(st.Rev)) // back to the confirmed "nobody"
	sent := e.tr.receives.Load()
	e.clk.Add(5 * time.Second)
	w.runDue(e.ctx)
	if e.tr.receives.Load() != sent+1 {
		t.Fatal("skipped after a failed send")
	}
	wantReceives(t, e.receives(v, hostID), false)
}

// A send to a new viewer session that failed is sent again, though the
// list is unchanged.
func TestViewerReceiveFailedSendToNewViewerResent(t *testing.T) {
	e := newViewerEnv(t)
	e.admitAs(viewerID, c.KindViewer, 1)
	w := newWorker(t, e, ViewerReceiveLimits{Settle: time.Second})
	w.Hint(e.ctx, stageSubject)
	w.runDue(e.ctx)
	e.admitAs("u_viewer2", c.KindViewer, 2)
	e.tr.receiveErr.Store(p.NewError(p.KindUnknownOutcome, "update_receive", 0))
	e.clk.Add(2 * time.Second)
	w.HintPresence(e.ctx, stageSubject)
	w.runDue(e.ctx)
	clearErr(&e.tr.receiveErr)
	sent := e.tr.receives.Load()
	e.clk.Add(5 * time.Second)
	w.runDue(e.ctx)
	if e.tr.receives.Load() != sent+1 {
		t.Fatal("new viewer's failed send not retried")
	}
	if got := widest(p.ReceiveFrom{"a": true, "b": false}, p.ReceiveFrom{"b": true, "c": false}); !got["a"] || !got["b"] || got["c"] {
		t.Fatal(got)
	}
}

// Without CPU between requests (Cloud Run CPU throttling): the hinting call
// itself applies the narrowing, and RunDue on a Tick applies a failed one
// and the fail-closed eject, with Start never running.
func TestViewerReceiveSyncOnHint(t *testing.T) {
	e := newViewerEnv(t)
	e.admitAs(hostID, c.KindHost, 1)
	v := e.admitAs(viewerID, c.KindViewer, 2)
	e.yes(hostID)
	st := e.setStage(stageChange(0, hostID))
	w := newWorker(t, e, ViewerReceiveLimits{SyncOnHint: true})
	w.Hint(e.ctx, stageSubject) // inline: confirms the host
	wantReceives(t, e.receives(v, hostID), true)
	e.setStage(stageChange(st.Rev)) // the host goes off
	w.HintPresence(e.ctx, stageSubject)
	wantReceives(t, e.receives(v, hostID), false)
	if r := w.roomOf(stageSubject); r.running || r.confirmed == nil {
		t.Fatalf("%+v", r)
	}
	// a hint while a sync is in flight does not run a second one inline
	w.mu.Lock()
	w.rooms[stageSubject].running = true
	w.mu.Unlock()
	sent := e.tr.receives.Load()
	w.Hint(e.ctx, stageSubject)
	if e.tr.receives.Load() != sent {
		t.Fatal("a second sync ran inline")
	}
	w.mu.Lock()
	w.rooms[stageSubject].running = false
	w.mu.Unlock()
	// narrowing keeps failing: each Tick's RunDue retries; past EjectAfter it ejects
	st = e.setStage(stageChange(e.room().Stage.Rev, hostID))
	w.Hint(e.ctx, stageSubject)
	e.tr.receiveErr.Store(p.NewError(p.KindUnknownOutcome, "update_receive", 0))
	e.setStage(stageChange(st.Rev))
	w.Hint(e.ctx, stageSubject) // inline, fails
	if e.tr.ejects.Load() != 0 {
		t.Fatal("ejected at once")
	}
	e.clk.Add(time.Minute) // the next Tick
	w.RunDue(e.ctx)
	if e.tr.ejects.Load() != 1 {
		t.Fatal("not ejected at the next Tick", e.tr.ejects.Load())
	}
}

// Review round 3 (meetingus#43), MAJOR 1: a hint that lands while an inline
// sync runs is applied before the hinting call returns, never stranded.
func TestViewerReceiveInlineReRunsForHintDuringSync(t *testing.T) {
	e := newViewerEnv(t)
	e.admitAs(hostID, c.KindHost, 1)
	v := e.admitAs(viewerID, c.KindViewer, 2)
	e.yes(hostID)
	st := e.setStage(stageChange(0, hostID))
	w := newWorker(t, e, ViewerReceiveLimits{SyncOnHint: true})
	once := true
	e.tr.presenceHook = func() {
		if once { // request B narrows while request A's inline sync runs
			once = false
			e.setStage(stageChange(st.Rev))
			w.Hint(e.ctx, stageSubject) // sees the sync in flight
		}
	}
	w.Hint(e.ctx, stageSubject) // request A
	e.tr.presenceHook = nil
	wantReceives(t, e.receives(v, hostID), false)
	// a hint that keeps arriving re-runs at most maxInlineRuns times, then
	// leaves the room due for Start or the next Tick
	runs := 0
	e.tr.presenceHook = func() { runs++; w.HintPresence(e.ctx, stageSubject) }
	w.HintPresence(e.ctx, stageSubject)
	e.tr.presenceHook = nil
	if runs != maxInlineRuns || !w.roomOf(stageSubject).due.Equal(e.clk.Now()) {
		t.Fatal(runs, w.roomOf(stageSubject).due)
	}
}

// MAJOR 2: RunDue runs beside Start (and itself) without sharing a
// WaitGroup; run with -race.
func TestViewerReceiveRunDueBesideStart(t *testing.T) {
	e := newViewerEnv(t)
	e.admitAs(viewerID, c.KindViewer, 1)
	w := newWorker(t, e, ViewerReceiveLimits{Settle: time.Millisecond, SettleEvery: time.Millisecond, Reconcile: time.Millisecond,
		Refresh: time.Millisecond, MinBackoff: time.Millisecond, MaxBackoff: time.Millisecond})
	ctx, cancel := context.WithCancel(e.ctx)
	done := make(chan error, 1)
	go func() { done <- w.Start(ctx) }()
	var wg sync.WaitGroup
	for range 4 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for range 20 {
				w.Hint(ctx, stageSubject)
				w.RunDue(ctx)
			}
		}()
	}
	wg.Wait()
	cancel()
	if err := <-done; !errors.Is(err, context.Canceled) {
		t.Fatalf("Start returned %v, want context.Canceled", err)
	}
}

// MAJOR 3: a Tick on an instance that saw nothing finds the open room in
// storage, syncs it, and ejects a narrowing that keeps failing within the
// same RunDue.
func TestViewerReceiveRunDueFindsRoomsAndFailsClosed(t *testing.T) {
	e := newViewerEnv(t)
	e.admitAs(hostID, c.KindHost, 1)
	v := e.admitAs(viewerID, c.KindViewer, 2)
	e.yes(hostID)
	e.setStage(stageChange(0, hostID))
	w := newWorker(t, e, ViewerReceiveLimits{})
	w.RunDue(e.ctx) // nothing hinted on this instance
	wantReceives(t, e.receives(v, hostID), true)
	other := newWorker(t, e, ViewerReceiveLimits{}) // another instance
	other.sleep = func(_ context.Context, d time.Duration) { e.clk.Add(d) }
	e.setStage(stageChange(e.room().Stage.Rev)) // narrowed on the first instance; its update failed
	e.tr.receiveErr.Store(p.NewError(p.KindUnknownOutcome, "update_receive", 0))
	other.RunDue(e.ctx)
	if e.tr.ejects.Load() != 1 || !strings.Contains(logs.all(), "viewers ejected (fail closed)") {
		t.Fatal("not ejected within the Tick", e.tr.ejects.Load())
	}
	// a widening failure is not retried within the Tick
	clearErr(&e.tr.receiveErr)
	third := newWorker(t, e, ViewerReceiveLimits{})
	third.sleep = func(context.Context, time.Duration) { t.Fatal("slept without a failing narrowing") }
	third.RunDue(e.ctx)
}

// RunDue without a database, or with the room index unreadable, still syncs
// what it tracks; a cancelled sleep returns at once.
func TestViewerReceiveRunDueFaults(t *testing.T) {
	e := newViewerEnv(t)
	w := newWorker(t, e, ViewerReceiveLimits{})
	w.RunDue(noDB())
	if !strings.Contains(logs.all(), "no database to list open rooms") {
		t.Fatal(logs.all())
	}
	e.db.queryErr = func(int) error { return errors.New("query fault") }
	w.RunDue(e.ctx)
	e.db.queryErr = nil
	if !strings.Contains(logs.all(), "open rooms not listed") {
		t.Fatal(logs.all())
	}
	ctx, cancel := context.WithCancel(e.ctx)
	cancel()
	sleepFor(ctx, time.Hour)
	sleepFor(e.ctx, time.Millisecond)
}

// RunDue skips products without viewers and stops at its deadline even when
// a narrowing is still failing (the next Tick continues).
func TestViewerReceiveRunDueBounds(t *testing.T) {
	e := newViewerEnv(t)
	e.admitAs(hostID, c.KindHost, 1)
	e.admitAs(viewerID, c.KindViewer, 2)
	e.yes(hostID)
	e.setStage(stageChange(0, hostID))
	e.svc.cf.products["other"] = ProductBinding{Product: "other"} // no viewers
	t.Cleanup(func() { delete(e.svc.cf.products, "other") })
	w := newWorker(t, e, ViewerReceiveLimits{EjectAfter: time.Hour})
	w.RunDue(e.ctx) // confirms the host
	e.setStage(stageChange(e.room().Stage.Rev))
	e.tr.receiveErr.Store(p.NewError(p.KindUnknownOutcome, "update_receive", 0))
	slept := 0
	w.sleep = func(_ context.Context, d time.Duration) { slept++; e.clk.Add(2 * time.Hour) }
	w.Hint(e.ctx, stageSubject)
	w.RunDue(e.ctx)
	if slept != 1 || e.tr.ejects.Load() != 0 {
		t.Fatal(slept, e.tr.ejects.Load())
	}
}

// RunDue keeps dispatching while more rooms are due than Concurrency allows.
func TestViewerReceiveRunDueBeyondConcurrency(t *testing.T) {
	e := newViewerEnv(t)
	e.admitAs(viewerID, c.KindViewer, 1)
	w := newWorker(t, e, ViewerReceiveLimits{Concurrency: 1})
	w.Hint(e.ctx, stageSubject)
	w.Hint(e.ctx, c.Subject{Product: product, SpaceID: space, MeetingID: "sess2"}) // no room: dropped on its sync
	w.RunDue(e.ctx)
	if len(w.rooms) != 1 || w.roomOf(stageSubject).due.Equal(e.clk.Now()) {
		t.Fatal("not every due room was synced", len(w.rooms))
	}
}

// Review rounds 4 and 5 (meetingus#43): RunDue waits for a watched room
// whose sync another goroutine holds, or that found no free slot; a failing
// room is looked at when due; a settled room, a dropped one and a failing
// one with nobody to eject are no longer waited for.
func TestViewerReceiveRunDueWatchNext(t *testing.T) {
	e := newViewerEnv(t)
	w := newWorker(t, e, ViewerReceiveLimits{})
	at := e.clk.Now()
	poll := at.Add(w.l.MinBackoff / 4)
	sub2 := c.Subject{Product: product, SpaceID: space, MeetingID: "sess2"}
	gone := c.Subject{Product: product, SpaceID: space, MeetingID: "gone"}
	callStart := uint64(7)
	watch := map[c.Subject]bool{stageSubject: true, sub2: true, gone: true}
	w.rooms[stageSubject] = &receiveRoom{due: at.Add(time.Hour), failingSince: at, running: true, viewers: []string{"v"}}
	w.rooms[sub2] = &receiveRoom{due: at} // due, no slot
	if next := w.watchNext(watch, at, callStart); !next.Equal(poll) || watch[gone] {
		t.Fatal(next, watch)
	}
	w.rooms[stageSubject].running = false
	w.rooms[sub2].due, w.rooms[sub2].syncedSeq = at, callStart+1 // synced in this call; a hint left it due
	if next := w.watchNext(watch, at, callStart); !next.Equal(at.Add(time.Hour)) || watch[sub2] {
		t.Fatal(next, watch)
	}
	w.rooms[stageSubject].viewers = nil // failing, no viewer known yet: still watched
	if next := w.watchNext(watch, at, callStart); !next.Equal(at.Add(time.Hour)) {
		t.Fatal(next, watch)
	}
	w.rooms[stageSubject].blindSince = at // blind for EjectAfter: nobody to eject
	if next := w.watchNext(watch, at, callStart); !next.IsZero() || len(watch) != 0 {
		t.Fatal(next, watch)
	}
}

// Under slot pressure a failing room is dispatched before healthy ones.
func TestViewerReceiveDispatchFailingFirst(t *testing.T) {
	e := newViewerEnv(t)
	e.admitAs(viewerID, c.KindViewer, 1)
	w := newWorker(t, e, ViewerReceiveLimits{Concurrency: 1})
	at := e.clk.Now()
	for i := range 5 {
		w.rooms[c.Subject{Product: product, SpaceID: space, MeetingID: fmt.Sprint("healthy", i)}] = &receiveRoom{due: at}
	}
	w.rooms[stageSubject] = &receiveRoom{due: at, failingSince: at}
	presences := e.tr.presences.Load()
	var wg sync.WaitGroup
	if w.dispatch(e.ctx, &wg) != 1 {
		t.Fatal("dispatched beyond Concurrency")
	}
	wg.Wait()
	// only the real room reads presence (the healthy ones have no room: idle)
	if e.tr.presences.Load() != presences+1 {
		t.Fatal("the failing room was not dispatched first")
	}
}

// Round 5 MAJOR: Start holds every slot when the Tick's RunDue begins; RunDue
// waits for a slot and still ejects the failing narrowing before returning.
func TestViewerReceiveRunDueWaitsForSlots(t *testing.T) {
	e := newViewerEnv(t)
	e.admitAs(hostID, c.KindHost, 1)
	e.admitAs(viewerID, c.KindViewer, 2)
	e.yes(hostID)
	st := e.setStage(stageChange(0, hostID))
	w := newWorker(t, e, ViewerReceiveLimits{Concurrency: 1})
	w.Hint(e.ctx, stageSubject)
	w.RunDue(e.ctx) // confirms the host
	e.setStage(stageChange(st.Rev))
	e.tr.receiveErr.Store(p.NewError(p.KindUnknownOutcome, "update_receive", 0))
	w.Hint(e.ctx, stageSubject)
	w.slots <- struct{}{} // every slot held elsewhere
	sleeps := 0
	w.sleep = func(_ context.Context, d time.Duration) {
		if d <= 0 {
			t.Fatal("a zero wait would spin")
		}
		sleeps++
		if sleeps == 3 {
			<-w.slots // the other sync ends
		}
		e.clk.Add(d)
	}
	w.RunDue(e.ctx)
	if e.tr.ejects.Load() != 1 || sleeps < 3 {
		t.Fatal("not ejected within the Tick", e.tr.ejects.Load(), sleeps)
	}
}

// Start beside RunDue, a narrowing that always fails: the viewers are
// ejected before RunDue returns, whichever goroutine runs the failing sync.
func TestViewerReceiveRunDueBesideStartFailsClosed(t *testing.T) {
	for i := range 5 {
		t.Run(fmt.Sprint(i), func(t *testing.T) {
			e := newViewerEnv(t)
			e.admitAs(hostID, c.KindHost, 1)
			e.admitAs(viewerID, c.KindViewer, 2)
			e.yes(hostID)
			st := e.setStage(stageChange(0, hostID))
			w := newWorker(t, e, ViewerReceiveLimits{EjectAfter: 40 * time.Millisecond, SyncTimeout: 20 * time.Millisecond,
				MinBackoff: 2 * time.Millisecond, MaxBackoff: 4 * time.Millisecond, Reconcile: time.Hour, Settle: time.Millisecond, SettleEvery: time.Hour})
			w.sleep = func(ctx context.Context, d time.Duration) { e.clk.Add(d); sleepFor(ctx, d) }
			w.Hint(e.ctx, stageSubject)
			w.RunDue(e.ctx) // confirms the host
			ctx, cancel := context.WithCancel(e.ctx)
			done := make(chan error, 1)
			go func() { done <- w.Start(ctx) }()
			e.setStage(stageChange(st.Rev))
			e.tr.receiveErr.Store(p.NewError(p.KindUnknownOutcome, "update_receive", 0))
			w.Hint(e.ctx, stageSubject)
			w.RunDue(e.ctx)
			ejected := e.tr.ejects.Load()
			cancel()
			if err := <-done; !errors.Is(err, context.Canceled) {
				t.Fatalf("Start returned %v, want context.Canceled", err)
			}
			if ejected == 0 {
				t.Fatal("RunDue returned before the failing narrowing was ejected", w.roomOf(stageSubject).failingSince, e.clk.Now(), logs.all())
			}
		})
	}
}

// Rooms beyond MaxRooms in the room index are skipped with an error log.
func TestViewerReceiveTrackRowsCap(t *testing.T) {
	e := newViewerEnv(t)
	w := newWorker(t, e, ViewerReceiveLimits{MaxRooms: 1})
	row := func(id string) sweepRow {
		return sweepRow{SweepRecord: SweepRecord{Product: string(product), SpaceID: string(space), MeetingID: id}}
	}
	w.trackRows(e.ctx, []sweepRow{row("m1"), row("m1"), row("m2")})
	if len(w.rooms) != 1 || !strings.Contains(logs.all(), "beyond MaxRooms") {
		t.Fatal(len(w.rooms), logs.all())
	}
}

// Delta review of r6: a successful sync during which a hint arrived (so the
// hint did not sync inline, and the sync may have read the stage before that
// change) does not settle the room for RunDue; one without a hint does.
func TestViewerReceiveHintedSyncDoesNotSettle(t *testing.T) {
	e := newViewerEnv(t)
	e.admitAs(viewerID, c.KindViewer, 1)
	w := newWorker(t, e, ViewerReceiveLimits{})
	w.Hint(e.ctx, stageSubject)
	w.mu.Lock()
	w.rooms[stageSubject].running = true
	w.mu.Unlock()
	e.tr.presenceHook = func() { w.Hint(e.ctx, stageSubject) } // arrives during the sync
	w.sync(e.ctx, stageSubject)
	e.tr.presenceHook = nil
	if r := w.roomOf(stageSubject); r.syncedSeq != 0 || !r.due.Equal(e.clk.Now()) {
		t.Fatalf("a hinted sync settled the room: %+v", r)
	}
	w.mu.Lock()
	w.rooms[stageSubject].running = true
	w.mu.Unlock()
	w.sync(e.ctx, stageSubject)
	if r := w.roomOf(stageSubject); r.syncedSeq != 1 {
		t.Fatalf("an unhinted sync did not settle the room: %+v", r)
	}
}
