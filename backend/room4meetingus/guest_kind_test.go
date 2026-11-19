package room4meetingus

import (
	"context"
	"slices"
	"sync"
	"testing"
	"time"

	c "github.com/sneat-co/meetingus/backend/contract4meetingus"
	p "github.com/sneat-co/meetingus/backend/provider4meetingus"
)

// guestEnv is a show room admitting the show kinds and viewers. The host is
// u_host01; every other user is decided a guest. Token requests are recorded.
func guestEnv(t *testing.T) (*env, func() []p.TokenRequest) {
	t.Helper()
	e := newEnv(t, withRoomKind(RoomShow), withKinds(viewerKinds()...))
	var mu sync.Mutex
	var reqs []p.TokenRequest
	e.tr.tokenOverride = func(r p.TokenRequest) (p.Credential, error) {
		mu.Lock()
		reqs = append(reqs, r)
		mu.Unlock()
		return e.tr.Transport.IssueEntryToken(context.Background(), r)
	}
	e.auth.Decide(func(q c.EntryQuery) (c.EntryDecision, error) {
		d := allow(q.UserID, q.At)
		d.Kind, d.MaxDevices = c.KindGuest, 1
		if q.UserID == "u_host01" {
			d.Kind = c.KindHost
		}
		return d, nil
	})
	return e, func() []p.TokenRequest {
		mu.Lock()
		defer mu.Unlock()
		return slices.Clone(reqs)
	}
}

// A guest is admitted backstage from OpensAt, like a host: with no stage, no
// turn and no consent, they get a sending (not view-only) token whose
// lifetime is the product's decision, not a turn. A speaker in the same room
// state is refused turn_required (the speaker gate is unchanged).
func TestGuestAdmittedWithoutTurn(t *testing.T) {
	e, reqs := guestEnv(t)
	e.clk.Set(tStart.Add(-5 * time.Minute)) // OpensAt: the backstage check-in
	e.join(e.mustAdmit("u1", 1))
	r := reqs()
	if len(r) != 1 || r[0].ViewOnly {
		t.Fatalf("guest token: %+v", r)
	}
	g := e.gate(1)
	if pe, ok := g.participant("u1"); !ok || pe.Kind != string(c.KindGuest) || g.offAir("u1") {
		t.Fatalf("%+v", pe)
	}
	var adm AdmissionRecord
	if !e.get(AdmissionKey(loc, 1, AttemptID("u1", rid(1))), &adm) || adm.Kind != c.KindGuest ||
		!adm.DecisionValidUntil.Equal(e.clk.Now().Add(10*time.Minute)) {
		t.Fatalf("admission %+v", adm)
	}
	e.auth.Decide(oneDevice(c.KindSpeaker))
	e.refusedWith("u2", 2, c.ReasonTurnRequired)
}

// A guest is held to the schedule window like every other kind: before
// OpensAt they are refused opens_later and nothing is allocated.
func TestGuestBeforeOpensAt(t *testing.T) {
	e, _ := guestEnv(t)
	e.clk.Set(tStart.Add(-5*time.Minute - time.Second))
	res := e.enter("u1", 1)
	if res.Outcome != OutcomeRefused || res.Reason != c.ReasonOpensLater || !res.OpensAt.Equal(tStart.Add(-5*time.Minute)) {
		t.Fatalf("%+v", res)
	}
	e.assertNothingAllocated()
}

// A guest is on air only when the host lists them on the stage AND they gave
// an affirmative broadcast consent; the broadcast gate passes them as a
// sending participant.
func TestGuestOnAirNeedsStageAndConsent(t *testing.T) {
	e, _ := guestEnv(t)
	e.clk.Set(tStart)
	hostSession := e.join(e.mustAdmit("u_host01", 1))
	guestSession := e.join(e.mustAdmit("u2", 2))
	if _, err := e.svc.SetConsent(e.ctx, c.ConsentChange{Subject: stageSubject, UserID: "u_host01", Answer: c.ConsentYes, Wording: "broadcast-v1"}); err != nil {
		t.Fatal(err)
	}
	if err := e.broadcastGate("u2"); err != nil {
		t.Fatal("guest denied by the broadcast gate:", err)
	}
	x, _ := newStageStream(t, e)

	// backstage: admitted and connected, but not on the stage
	st := e.setStage(stageChange(0, "u_host01"))
	oa, err := x.Sync(e.ctx, stageSubject, mark)
	if err != nil || !slices.Equal(oa.Layout.OnAir, []string{hostSession}) || len(oa.Removed) != 0 {
		t.Fatal(oa, err)
	}

	// on the stage without consent: excluded from the broadcast
	st = e.setStage(stageChange(st.Rev, "u_host01", "u2"))
	if oa, err = x.Sync(e.ctx, stageSubject, mark); err != nil || !slices.Equal(oa.Layout.OnAir, []string{hostSession}) || !slices.Equal(oa.Removed, []string{"u2"}) {
		t.Fatal(oa, err)
	}

	// consent declined: still excluded
	e.consent("u2", c.ConsentDeclined, "broadcast-v1")
	if oa, err = x.Sync(e.ctx, stageSubject, mark); err != nil || !slices.Equal(oa.Removed, []string{"u2"}) {
		t.Fatal(oa, err)
	}

	// affirmative consent: on air, no turn needed
	e.consent("u2", c.ConsentYes, "broadcast-v1")
	if oa, err = x.Sync(e.ctx, stageSubject, mark); err != nil || !slices.Equal(oa.Layout.OnAir, []string{hostSession, guestSession}) || len(oa.Removed) != 0 {
		t.Fatal(oa, err)
	}

	// the host takes the guest off the stage: off air again
	e.setStage(stageChange(st.Rev, "u_host01"))
	if oa, err = x.Sync(e.ctx, stageSubject, mark); err != nil || !slices.Equal(oa.Layout.OnAir, []string{hostSession}) {
		t.Fatal(oa, err)
	}
}
