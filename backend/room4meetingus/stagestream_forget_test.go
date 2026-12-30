package room4meetingus

import (
	"errors"
	"slices"
	"testing"
	"time"

	c "github.com/sneat-co/meetingus/backend/contract4meetingus"
	p "github.com/sneat-co/meetingus/backend/provider4meetingus"
)

// A stream without memory: the process that starts it forgets it at once, and from
// then on every process, the first one too, sends pictures and stops the portrait
// in the same way. Nothing ends the stream but RecoverKnownLocation.
func TestStreamWithoutMemory(t *testing.T) {
	e, sessions, _ := twoConnected(t, withRoomKind(RoomShow))
	for _, uid := range []string{"u1", "u2"} {
		e.consent(uid, c.ConsentYes, "words")
	}
	e.setStage(stageChange(0, "u2", "u1"))
	a, f := newStageStream(t, e)
	b, _ := newStageStream(t, e)
	b.out = f
	start := func(x *StageStream, plan StreamPlan) string {
		t.Helper()
		f.resetCmds()
		oa, err := x.StartPlan(e.ctx, stageSubject, plan)
		if err := errors.Join(err, x.ForgetMeeting(stageSubject)); err != nil || x.memory() != emptyMemory {
			t.Fatal(err, x.memory())
		}
		return oa.Room
	}
	room := start(a, verticalPlan())
	if !slices.Equal(f.cmds(), []string{"start", "start-portrait"}) {
		t.Fatal(f.cmds())
	}

	// Somebody withdraws; either process takes them out of both feeds.
	e.consent("u1", c.ConsentWithdrawn, "words")
	for _, x := range []*StageStream{a, b} {
		f.resetCmds()
		got, err := x.SendPicture(e.ctx, stageSubject, questionPlan(), "Why?")
		if err != nil || !slices.Equal(got.Shown, []string{"u2"}) || !slices.Equal(f.cmds(), []string{"update", "update-portrait"}) {
			t.Fatal(err, got, f.cmds())
		}
		if last := f.sent()[len(f.sent())-1]; last.Room != room || !slices.Equal(last.Layout.OnAir, []string{sessions[1]}) {
			t.Fatalf("%+v", last)
		}
		// Neither a lost picture nor Stop ends it.
		f.err = p.NewError(p.KindUnknownOutcome, "update", 0)
		if _, err := x.SendPicture(e.ctx, stageSubject, verticalPlan(), ""); !errors.Is(err, ErrFeedNotSent) {
			t.Fatal(err)
		}
		f.err = nil
		if err := x.Stop(e.ctx, stageSubject); err != nil || len(f.stopped()) != 0 || !f.active[room] {
			t.Fatal(err, f.stopped())
		}
	}

	// A start does not know of the earlier stream: it ends nothing of it, not even
	// a portrait that the new one does not have.
	landscapeOnly := verticalPlan()
	landscapeOnly.Portrait = nil
	start(a, landscapeOnly)
	if !slices.Equal(f.cmds(), []string{"start"}) {
		t.Fatal(f.cmds())
	}
	f.resetCmds()
	if err := b.StopPortrait(e.ctx, stageSubject); err != nil || !slices.Equal(f.cmds(), []string{"stop-portrait"}) {
		t.Fatal(err, f.cmds())
	}
	// RecoverKnownLocation ends all of it, from any process.
	if _, err := b.RecoverKnownLocation(e.ctx, stageSubject); err != nil || !slices.Equal(f.stopped(), []string{room}) || f.active[room] {
		t.Fatal(err, f.stopped())
	}
	start(b, verticalPlan())
}

// A process still had to stop its stream when another one started a later stream
// in the same room. It forgets that stop, says so, and the later stream goes on.
func TestForgetMeetingLeavesALaterStreamAlone(t *testing.T) {
	e, a, f, _, room := vertical(t)
	f.stopErr = map[string]error{room: p.NewError(p.KindUnavailable, "stop", 503)}
	if err := a.Stop(e.ctx, stageSubject); err == nil {
		t.Fatal("stopped")
	}
	f.stopErr = nil
	b, _ := newStageStream(t, e)
	b.out = f
	if _, err := b.StartPlan(e.ctx, stageSubject, verticalPlan()); err != nil {
		t.Fatal(err)
	}
	stops := len(f.stopped())
	if err := a.ForgetMeeting(stageSubject); !errors.Is(err, ErrStopOwed) {
		t.Fatal(err)
	}
	if err := a.Stop(e.ctx, stageSubject); err != nil || len(f.stopped()) != stops || !f.active[room] {
		t.Fatal(err, f.stopped())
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
			e, _, _, _, _ := vertical(t)
			x, f := newStageStream(t, e)
			f.portraitStopErr = refused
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
		})
	}
}

// Only that meeting is forgotten.
func TestForgetMeetingKeepsOtherMeetings(t *testing.T) {
	e, x, f, _, _ := vertical(t)
	other := loc
	other.MeetingID = "m2"
	x.looks[other], x.live[other] = newLook(verticalPlan()), []string{"other-room"}
	x.pending = map[Location]map[string]error{other: {"other-room": nil}}
	x.recovery = map[Location]error{other: ErrStreamNotCleared}
	unbound := stageSubject
	unbound.Product = "other"
	if err := x.ForgetMeeting(unbound); !errors.Is(err, ErrInvalidRequest) || len(x.looks) != 2 || len(x.live) != 2 {
		t.Fatal(err)
	}
	b := e.svc.cf.products[product]
	private := b
	private.Room = RoomPrivateConversation
	e.svc.cf.products[product] = private
	if err := x.ForgetMeeting(stageSubject); !errors.Is(err, ErrInvalidRequest) || len(x.looks) != 2 || len(x.live) != 2 {
		t.Fatal("a private conversation", err)
	}
	e.svc.cf.products[product] = b
	f.resetCmds()
	if err := x.ForgetMeeting(stageSubject); err != nil || len(f.cmds()) != 0 {
		t.Fatal(err, f.cmds())
	}
	if len(x.looks) != 1 || len(x.live) != 1 || len(x.pending) != 1 || len(x.recovery) != 1 ||
		x.looks[other] == nil || len(x.live[other]) != 1 || len(x.pending[other]) != 1 || x.recovery[other] == nil {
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
