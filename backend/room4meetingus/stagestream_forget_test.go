package room4meetingus

import (
	"errors"
	"fmt"
	"slices"
	"testing"
	"time"

	c "github.com/sneat-co/meetingus/backend/contract4meetingus"
	p "github.com/sneat-co/meetingus/backend/provider4meetingus"
)

// superseded is a show that process a started and process b started again, both
// at one provider: b's broadcast is on air, and a still thinks it is its own.
func superseded(t *testing.T) (e *env, a, b *StageStream, f *fakeStreamer, sessions [2]string, room string) {
	t.Helper()
	e, sessions, _ = twoConnected(t, withRoomKind(RoomShow))
	for _, uid := range []string{"u1", "u2"} {
		e.consent(uid, c.ConsentYes, "words")
	}
	e.setStage(stageChange(0, "u2", "u1"))
	a, f = newStageStream(t, e)
	b, _ = newStageStream(t, e)
	b.out = f
	for _, x := range []*StageStream{a, b} {
		oa, err := x.StartPlan(e.ctx, stageSubject, verticalPlan())
		if err != nil {
			t.Fatal(err)
		}
		room = oa.Room
	}
	f.resetCmds()
	return e, a, b, f, sessions, room
}

// A later broadcast runs in the same room. The process that started the earlier
// one lets go of it without sending anything, looks after the later one like any
// other process, and can no longer end it.
func TestForgetMeetingLeavesALaterBroadcastAlone(t *testing.T) {
	e, a, b, f, sessions, room := superseded(t)
	if _, err := a.SendPicture(e.ctx, stageSubject, verticalPlan(), ""); !errors.Is(err, ErrStreamDriven) {
		t.Fatal(err)
	}
	of := b.memory()
	if err := a.ForgetMeeting(stageSubject); err != nil || len(f.cmds()) != 0 || a.memory() != emptyMemory || b.memory() != of {
		t.Fatal(err, f.cmds(), a.memory())
	}

	// Somebody withdraws, and the request reaches a.
	e.consent("u1", c.ConsentWithdrawn, "words")
	got, err := a.SendPicture(e.ctx, stageSubject, verticalPlan(), "")
	if err != nil || !slices.Equal(got.Shown, []string{"u2"}) || !slices.Equal(got.Removed, []string{"u1"}) ||
		got.Landscape.State != StreamFeedSent || got.Portrait.State != StreamFeedSent {
		t.Fatalf("%+v %v", got, err)
	}
	for _, u := range f.sent() {
		if u.Room != room || !slices.Equal(u.Layout.OnAir, []string{sessions[1]}) {
			t.Fatalf("%+v", u)
		}
	}

	// a is asked to stop, as when it is shut down; also after its pictures failed.
	f.resetCmds()
	f.err = p.NewError(p.KindUnknownOutcome, "update", 0)
	if _, err := a.SendPicture(e.ctx, stageSubject, verticalPlan(), ""); !errors.Is(err, ErrFeedNotSent) {
		t.Fatal(err)
	}
	f.err = nil
	if err := a.Stop(e.ctx, stageSubject); err != nil || len(f.stopped()) != 0 || len(f.portraitStops) != 0 || !f.active[room] {
		t.Fatal(err, f.stopped(), f.portraitStops)
	}

	// The portrait can be stopped from a, and b goes on.
	if err := a.StopPortrait(e.ctx, stageSubject); err != nil || !slices.Equal(f.portraitStops, []string{room + "/portrait"}) {
		t.Fatal(err, f.portraitStops)
	}
	if err := b.DropPortrait(stageSubject); err != nil {
		t.Fatal(err)
	}
	if oa, err := b.Sync(e.ctx, stageSubject, ""); err != nil || !slices.Equal(oa.Layout.OnAir, []string{sessions[1]}) || !f.active[room] {
		t.Fatal(err, oa)
	}
}

// Sync is NOT for a process that forgot the meeting, as for one that never drove
// it: it does exactly what it does for a stream it does not know. That stops a
// portrait, sends an empty look, and ends the broadcast when an update is lost.
func TestSyncAfterForgetMeetingIsThatOfAnUnknownStream(t *testing.T) {
	for _, tc := range []struct {
		name  string
		err   error
		cmds  []string
		onAir bool
	}{
		{"accepted", nil, []string{"stop-portrait", "update"}, true},
		{"refused", p.NewError(p.KindRateLimited, "update", 429), []string{"stop-portrait", "update"}, true},
		{"lost", p.NewError(p.KindUnknownOutcome, "update", 0), []string{"stop-portrait", "update", "stop"}, false},
	} {
		run := func(forgot bool) string {
			e, a, _, f, _, room := superseded(t)
			if forgot {
				if err := a.ForgetMeeting(stageSubject); err != nil {
					t.Fatal(err)
				}
			} else {
				a, _ = newStageStream(t, e)
				a.out = f
			}
			f.err = tc.err
			oa, err := a.Sync(e.ctx, stageSubject, "")
			if !slices.Equal(f.cmds(), tc.cmds) || f.active[room] != tc.onAir || oa.Layout.Mark != "" {
				t.Fatal(tc.name, forgot, f.cmds(), f.active, oa.Layout)
			}
			return fmt.Sprint(err, f.cmds(), len(a.live[loc]), len(a.pending[loc]))
		}
		if forgot, unknown := run(true), run(false); forgot != unknown {
			t.Fatalf("%s: %s, an unknown stream: %s", tc.name, forgot, unknown)
		}
	}
}

// What this process still had to stop is forgotten too, and never silently: the
// caller is told once.
func TestForgetMeetingSaysWhatWasOwed(t *testing.T) {
	refused := p.NewError(p.KindUnavailable, "stop", 503)
	for name, owe := range map[string]func(t *testing.T) (*env, *StageStream, *fakeStreamer){
		"a stop": func(t *testing.T) (*env, *StageStream, *fakeStreamer) {
			e, x, f, _, room := vertical(t)
			f.stopErr = map[string]error{room: refused}
			if err := x.Stop(e.ctx, stageSubject); !errors.Is(err, refused) {
				t.Fatal(err)
			}
			return e, x, f
		},
		"a recovery": func(t *testing.T) (*env, *StageStream, *fakeStreamer) {
			e, x, f, names := recoveryEpochs(t, 2)
			e.setStage(stageChange(0, "u1"))
			f.stopErr = map[string]error{names[0]: refused}
			if _, err := x.RecoverKnownLocation(e.ctx, stageSubject); !errors.Is(err, refused) {
				t.Fatal(err)
			}
			return e, x, f
		},
		"a recovery that could not read its rooms": func(t *testing.T) (*env, *StageStream, *fakeStreamer) {
			e, x, f, _ := recoveryEpochs(t, 1)
			e.db.fault = failNth("read", "rooms", 1)
			if _, err := x.RecoverKnownLocation(e.ctx, stageSubject); err == nil {
				t.Fatal("recovered")
			}
			e.db.fault = nil
			return e, x, f
		},
		"a portrait that may come up late": func(t *testing.T) (*env, *StageStream, *fakeStreamer) {
			e, x, f, _ := startFailedPortrait(t, p.NewError(p.KindUnknownOutcome, "start", 0))
			return e, x, f
		},
		"a portrait from before a restart": func(t *testing.T) (*env, *StageStream, *fakeStreamer) {
			e, x, f, _, _ := vertical(t)
			f.portraitStopErr = refused
			if err := x.DropPortrait(stageSubject); err != nil {
				t.Fatal(err)
			}
			if oa, err := x.Sync(e.ctx, stageSubject, ""); err != nil || !oa.PortraitUnconfirmed {
				t.Fatal(err)
			}
			return e, x, f
		},
	} {
		t.Run(name, func(t *testing.T) {
			e, x, f := owe(t)
			f.resetCmds()
			if err := x.ForgetMeeting(stageSubject); !errors.Is(err, ErrStopOwed) || p.KindOf(err) != "" || x.memory() != emptyMemory {
				t.Fatal(err, x.memory())
			}
			if err := x.ForgetMeeting(stageSubject); err != nil { // nothing is left to tell
				t.Fatal(err)
			}
			if err := x.Stop(e.ctx, stageSubject); err != nil || len(f.cmds()) != 0 {
				t.Fatal(err, f.cmds())
			}
			if err := x.StopPortrait(e.ctx, stageSubject); errors.Is(err, ErrStreamDriven) {
				t.Fatal(err)
			}
		})
	}
}

// Only that meeting is forgotten.
func TestForgetMeetingKeepsOtherMeetings(t *testing.T) {
	_, x, f, _, _ := vertical(t)
	other := loc
	other.MeetingID = "m2"
	x.looks[other], x.live[other] = newLook(verticalPlan()), []string{"other-room"}
	x.pending = map[Location]map[string]error{other: {"other-room": nil}}
	x.recovery = map[Location]error{other: ErrStreamNotCleared}
	x.setDriven(other, ErrStreamDriven)
	unbound := stageSubject
	unbound.Product = "other"
	if err := x.ForgetMeeting(unbound); !errors.Is(err, ErrInvalidRequest) || len(x.looks) != 2 || len(x.live) != 2 || len(x.driven) != 2 {
		t.Fatal(err)
	}
	f.resetCmds()
	if err := x.ForgetMeeting(stageSubject); err != nil || len(f.cmds()) != 0 {
		t.Fatal(err, f.cmds())
	}
	if len(x.looks) != 1 || len(x.live) != 1 || len(x.pending) != 1 || len(x.recovery) != 1 || len(x.driven) != 1 ||
		x.looks[other] == nil || len(x.live[other]) != 1 || len(x.pending[other]) != 1 || x.recovery[other] == nil || x.driven[other] == nil {
		t.Fatal(x.memory())
	}
}

// A start on its way is waited for: it neither sends nor is remembered after
// ForgetMeeting has answered.
func TestForgetMeetingWaitsForACallOnItsWay(t *testing.T) {
	e := connectedEnv(t)
	x, f := newStageStream(t, e)
	e.setStage(stageChange(0, "u1"))
	started, goOn, startDone, forgot := make(chan struct{}), make(chan struct{}), make(chan error, 1), make(chan error, 1)
	f.onStart = func() { f.onStart = nil; close(started); <-goOn }
	go func() {
		_, err := x.StartPlan(e.ctx, stageSubject, verticalPlan())
		startDone <- err
	}()
	<-started
	go func() { forgot <- x.ForgetMeeting(stageSubject) }()
	select {
	case err := <-forgot:
		t.Error("did not wait", err)
		forgot <- nil
	case <-time.After(50 * time.Millisecond):
	}
	close(goOn)
	if err := errors.Join(<-startDone, <-forgot); err != nil || !slices.Equal(f.cmds(), []string{"start", "start-portrait"}) || x.memory() != emptyMemory {
		t.Fatal(err, f.cmds(), x.memory())
	}
}
