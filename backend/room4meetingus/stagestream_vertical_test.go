package room4meetingus

import (
	"errors"
	"slices"
	"testing"
	"time"

	p "github.com/sneat-co/meetingus/backend/provider4meetingus"
)

const shortMark = "AskStage.tv @probe"

var (
	landBG = &p.StreamBackground{URL: "https://askstage.tv/assets/stream-backgrounds/sunrise-soft-landscape.png"}
	portBG = &p.StreamBackground{URL: "https://media.sneat.co/m/abc/stream-portrait", Color: "#FFEEDD"}
)

func connectedEnv(t *testing.T) *env {
	t.Helper()
	e, _, _ := twoConnected(t)
	return e
}

func verticalPlan() StreamPlan {
	return StreamPlan{
		Landscape: StreamTarget{MaxDuration: time.Hour, Background: landBG, VideoBitrate: 6000},
		Portrait: &StreamTarget{MaxDuration: time.Hour, Background: portBG, Width: 720, Height: 1280,
			Destinations: []p.StreamDestination{p.NewStreamDestination("rtmps://v.example.test/live", "vertical-key")}},
		Mark:       shortMark,
		FooterBand: true,
	}
}

func (f *fakeStreamer) cmds() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.commands...)
}

func (f *fakeStreamer) resetCmds() {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.commands = nil
}

// noStopper is a LiveStreamer without the optional p.OrientationStopper.
type noStopper struct{ p.LiveStreamer }

// vertical: a StageStream running landscape and portrait with stage [u2, u1].
func vertical(t *testing.T) (*env, *StageStream, *fakeStreamer, [2]string, string) {
	t.Helper()
	e, sessions, _ := twoConnected(t)
	x, f := newStageStream(t, e)
	e.setStage(stageChange(0, "u2", "u1"))
	oa, err := x.StartPlan(e.ctx, stageSubject, verticalPlan())
	if err != nil || oa.VerticalStopped {
		t.Fatal(err, oa.VerticalCause)
	}
	return e, x, f, sessions, oa.Room
}

// startFailedPortrait: StartPlan whose portrait start fails with err.
func startFailedPortrait(t *testing.T, err error) (*env, *StageStream, *fakeStreamer, OnAir) {
	t.Helper()
	e := connectedEnv(t)
	x, f := newStageStream(t, e)
	f.portraitStartErr = err
	e.setStage(stageChange(0, "u1"))
	oa, got := x.StartPlan(e.ctx, stageSubject, verticalPlan())
	if got != nil || !oa.VerticalStopped || !errors.Is(oa.VerticalCause, ErrVerticalStopped) || !errors.Is(oa.VerticalCause, err) {
		t.Fatalf("%v %+v", got, oa)
	}
	return e, x, f, oa
}

// StartPlan starts landscape then portrait with ONE on-air list in stage
// order; each gets its own background and size, both the mark and the band.
func TestStartPlanStartsBothOrientations(t *testing.T) {
	e, x, f, sessions, room := vertical(t)
	want := []string{sessions[1], sessions[0]}
	s := f.started()
	if len(s) != 2 || !slices.Equal(f.cmds(), []string{"start", "start-portrait"}) {
		t.Fatalf("%v", f.cmds())
	}
	l, pt := s[0], s[1]
	if l.Room != room || pt.Room != room || !slices.Equal(l.Layout.OnAir, want) || !slices.Equal(pt.Layout.OnAir, want) {
		t.Fatalf("%+v", s)
	}
	if l.Layout.Orientation != p.StreamLandscape || l.Layout.Background != landBG || l.VideoBitrate != 6000 || l.Width != 0 ||
		pt.Layout.Orientation != p.StreamPortrait || pt.Layout.Background != portBG || pt.Width != 720 || pt.Height != 1280 || len(pt.Destinations) != 1 {
		t.Fatalf("%+v", s)
	}
	for _, st := range s {
		if st.Layout.Mark != shortMark || !st.Layout.FooterBand || st.MaxDuration != time.Hour || st.Layout.Overlay != "" {
			t.Fatalf("%+v", st)
		}
	}
	// Sync: the same list to both, each with its own background.
	e.setStage(stageChange(1, "u1"))
	oa, err := x.Sync(e.ctx, stageSubject, "")
	if err != nil || oa.VerticalStopped {
		t.Fatal(err)
	}
	u := f.sent()
	if len(u) != 2 || u[0].Layout.Orientation != p.StreamLandscape || u[1].Layout.Orientation != p.StreamPortrait ||
		!slices.Equal(u[0].Layout.OnAir, []string{sessions[0]}) || !slices.Equal(u[1].Layout.OnAir, u[0].Layout.OnAir) ||
		u[0].Layout.Background != landBG || u[1].Layout.Background != portBG || u[1].Layout.Mark != shortMark {
		t.Fatalf("%+v", u)
	}
	if oa.Layout.Orientation != p.StreamLandscape || oa.Layout.Mark != shortMark || slices.Contains(f.cmds(), "stop-portrait") {
		t.Fatalf("%+v %v", oa.Layout, f.cmds())
	}
}

// The whole plan is validated before anything starts.
func TestStartPlanValidatesPortraitFirst(t *testing.T) {
	e := connectedEnv(t)
	x, f := newStageStream(t, e)
	e.setStage(stageChange(0, "u1"))
	plan := verticalPlan()
	plan.Portrait.Width, plan.Portrait.Height = 1920, 1080 // landscape size for a portrait stream
	if _, err := x.StartPlan(e.ctx, stageSubject, plan); !errors.Is(err, p.ErrInvalidRequest) {
		t.Fatal(err)
	}
	if len(f.cmds()) != 0 {
		t.Fatal(f.cmds())
	}
}

// Start (landscape only) still sends exactly the legacy layout, landscape.
func TestStartWithoutPlanIsLandscapeOnly(t *testing.T) {
	_, f, _ := started(t, connectedEnv(t))
	s := f.started()
	if len(s) != 1 || s[0].Layout.Orientation != p.StreamLandscape || s[0].Layout.Mark != "" || s[0].Layout.Overlay != mark || s[0].Layout.Background != nil {
		t.Fatalf("%+v", s)
	}
}

// A Sync with no Start in this process (state lost to a restart) stops a
// portrait that may run, once: the first confirmed stop ends it.
func TestSyncWithoutStartStopsPossiblePortraitOnce(t *testing.T) {
	e := connectedEnv(t)
	x, f := newStageStream(t, e)
	e.setStage(stageChange(0, "u1"))
	for range 2 {
		if _, err := x.Sync(e.ctx, stageSubject, mark); err != nil {
			t.Fatal(err)
		}
	}
	if !slices.Equal(f.cmds(), []string{"stop-portrait", "update", "update"}) {
		t.Fatal(f.cmds())
	}
	if u := f.sent(); len(u) != 2 || u[0].Layout.Orientation != p.StreamLandscape || u[0].Layout.Overlay != mark || u[0].Layout.Mark != "" {
		t.Fatalf("%+v", u)
	}
	if err := x.Stop(e.ctx, stageSubject); err != nil || x.looks[loc] != nil {
		t.Fatal(err, x.looks[loc])
	}
}

// After a restart a failed precautionary portrait stop keeps landscape
// running and is retried on the next Sync until one is confirmed.
func TestRestartPortraitStopFailureKeepsLandscape(t *testing.T) {
	e := connectedEnv(t)
	x, f := newStageStream(t, e)
	e.setStage(stageChange(0, "u1"))
	f.portraitStopErr = p.NewError(p.KindRateLimited, "stop_stream", 429)
	for range 2 {
		oa, err := x.Sync(e.ctx, stageSubject, "")
		if err != nil || oa.VerticalStopped || !oa.PortraitUnconfirmed || !errors.Is(oa.VerticalCause, ErrPortraitUnconfirmed) || !errors.Is(oa.VerticalCause, p.ErrRateLimited) {
			t.Fatal(err, oa)
		}
	}
	f.portraitStopErr = nil
	for range 2 {
		if oa, err := x.Sync(e.ctx, stageSubject, ""); err != nil || oa.PortraitUnconfirmed || oa.VerticalCause != nil {
			t.Fatal(err)
		}
	}
	want := []string{"stop-portrait", "update", "stop-portrait", "update", "stop-portrait", "update", "update"}
	if !slices.Equal(f.cmds(), want) || len(f.stopped()) != 0 {
		t.Fatal(f.cmds())
	}
}

// Resume without a portrait: the next Sync keeps the mark, band and
// background and stops a possible portrait once.
func TestResumeKeepsPictureAndStopsPossiblePortrait(t *testing.T) {
	e := connectedEnv(t)
	x, f := newStageStream(t, e)
	e.setStage(stageChange(0, "u1"))
	plan := verticalPlan()
	plan.Portrait = nil
	if err := x.Resume(e.ctx, stageSubject, plan); err != nil || len(f.cmds()) != 0 {
		t.Fatal(err, f.cmds())
	}
	for range 2 {
		if _, err := x.Sync(e.ctx, stageSubject, ""); err != nil {
			t.Fatal(err)
		}
	}
	u := f.sent()
	if !slices.Equal(f.cmds(), []string{"stop-portrait", "update", "update"}) || u[0].Layout.Mark != shortMark ||
		!u[0].Layout.FooterBand || u[0].Layout.Background != landBG {
		t.Fatal(f.cmds(), u)
	}
}

// Resume with a portrait adopts the running vertical feed: the next Sync
// sends it the same picture.
func TestResumeAdoptsPortrait(t *testing.T) {
	e := connectedEnv(t)
	x, f := newStageStream(t, e)
	e.setStage(stageChange(0, "u1"))
	if err := x.Resume(e.ctx, stageSubject, verticalPlan()); err != nil {
		t.Fatal(err)
	}
	if _, err := x.Sync(e.ctx, stageSubject, ""); err != nil {
		t.Fatal(err)
	}
	u := f.sent()
	if !slices.Equal(f.cmds(), []string{"update", "update-portrait"}) || u[1].Layout.Background != portBG || u[1].Layout.Mark != shortMark {
		t.Fatal(f.cmds(), u)
	}
}

// Resume on a meeting this process already runs changes the picture.
func TestResumeWithStateUpdatesPicture(t *testing.T) {
	e, x, f, _, _ := vertical(t)
	plan := verticalPlan()
	plan.Mark = "AskStage.tv @other"
	plan.Portrait.Background = nil
	if err := x.Resume(e.ctx, stageSubject, plan); err != nil {
		t.Fatal(err)
	}
	f.resetCmds()
	if _, err := x.Sync(e.ctx, stageSubject, ""); err != nil {
		t.Fatal(err)
	}
	u := f.sent()
	if !slices.Equal(f.cmds(), []string{"update", "update-portrait"}) || u[0].Layout.Mark != "AskStage.tv @other" || u[1].Layout.Background != nil {
		t.Fatal(f.cmds(), u)
	}
}

// A Resume plan without a portrait stops the running portrait: the next
// Syncs stop it and send it nothing.
func TestResumeWithoutPortraitStopsRunningPortrait(t *testing.T) {
	e, x, f, _, _ := vertical(t)
	plan := verticalPlan()
	plan.Portrait = nil
	if err := x.Resume(e.ctx, stageSubject, plan); err != nil || len(f.cmds()) != 2 {
		t.Fatal(err, f.cmds())
	}
	f.resetCmds()
	for range 2 {
		if _, err := x.Sync(e.ctx, stageSubject, ""); err != nil {
			t.Fatal(err)
		}
	}
	if !slices.Equal(f.cmds(), []string{"stop-portrait", "update", "stop-portrait", "update"}) {
		t.Fatal(f.cmds())
	}
}

// An invalid Resume plan is refused and changes nothing.
func TestResumeValidatesPlan(t *testing.T) {
	e, x, f, _, _ := vertical(t)
	for _, mut := range []func(*StreamPlan){
		func(pl *StreamPlan) { pl.Mark = "two\nlines" },
		func(pl *StreamPlan) { pl.Landscape.Background = &p.StreamBackground{URL: "http://insecure.test/x.png"} },
		func(pl *StreamPlan) {
			pl.Portrait.Background = &p.StreamBackground{URL: "https://h.test/x.png", Color: "red"}
		},
	} {
		plan := verticalPlan()
		mut(&plan)
		if err := x.Resume(e.ctx, stageSubject, plan); !errors.Is(err, p.ErrInvalidRequest) {
			t.Fatal(err)
		}
	}
	if lk := x.looks[loc]; lk.mark != shortMark || lk.portraitRoom == "" {
		t.Fatalf("%+v", lk)
	}
	f.resetCmds()
	if _, err := x.Sync(e.ctx, stageSubject, ""); err != nil || !slices.Equal(f.cmds(), []string{"update", "update-portrait"}) {
		t.Fatal(err, f.cmds())
	}
}

// A Start after Resume stops the possible portrait first; without a stopper
// it starts anyway (only StopStream could stop it).
func TestStartAfterResume(t *testing.T) {
	e := connectedEnv(t)
	x, f := newStageStream(t, e)
	e.setStage(stageChange(0, "u1"))
	if err := x.Resume(e.ctx, stageSubject, verticalPlan()); err != nil {
		t.Fatal(err)
	}
	if _, err := x.StartPlan(e.ctx, stageSubject, verticalPlan()); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(f.cmds(), []string{"stop-portrait", "start", "start-portrait"}) {
		t.Fatal(f.cmds())
	}
	e2 := connectedEnv(t)
	f2 := &fakeStreamer{}
	x2, _ := NewStageStream(e2.svc, noStopper{f2})
	e2.setStage(stageChange(0, "u1"))
	if err := x2.Resume(e2.ctx, stageSubject, verticalPlan()); err != nil {
		t.Fatal(err)
	}
	if _, err := x2.StartPlan(e2.ctx, stageSubject, verticalPlan()); err != nil || !slices.Equal(f2.cmds(), []string{"start", "start-portrait"}) {
		t.Fatal(err, f2.cmds())
	}
}

func TestResumeRefusesUnboundAndPrivate(t *testing.T) {
	e := connectedEnv(t)
	x, _ := newStageStream(t, e)
	bad := stageSubject
	bad.Product = "unknown"
	if err := x.Resume(e.ctx, bad, verticalPlan()); err == nil {
		t.Fatal("unbound")
	}
	binding := e.svc.cf.products[loc.Product]
	binding.Room, binding.Meetings = RoomPrivateConversation, nil
	e.svc.cf.products[loc.Product] = binding
	if err := x.Resume(e.ctx, stageSubject, verticalPlan()); !errors.Is(err, ErrInvalidRequest) {
		t.Fatal(err)
	}
}

// A failed start outranks a restart doubt: its stop failure fails closed.
func TestFailedStartOutranksRestartDoubt(t *testing.T) {
	e := connectedEnv(t)
	x, f := newStageStream(t, e)
	e.setStage(stageChange(0, "u1"))
	f.portraitStopErr = p.NewError(p.KindRateLimited, "stop_stream", 429)
	if _, err := x.Sync(e.ctx, stageSubject, ""); err != nil {
		t.Fatal(err)
	}
	lk := x.looks[loc]
	room := e.gate(e.currentEpoch()).RoomName
	lk.doubt(room, doubtFailedStart)
	lk.doubt(room, doubtRestart)
	if lk.doubts[room] != doubtFailedStart {
		t.Fatal(lk.doubts)
	}
	if _, err := x.Sync(e.ctx, stageSubject, ""); !stoppedClosed(err, p.ErrRateLimited) {
		t.Fatal(err)
	}
}

// Without an OrientationStopper, a Sync with no state sends the update only.
func TestSyncWithoutStartNoStopper(t *testing.T) {
	e := connectedEnv(t)
	f := &fakeStreamer{}
	x, err := NewStageStream(e.svc, noStopper{f})
	if err != nil {
		t.Fatal(err)
	}
	e.setStage(stageChange(0, "u1"))
	if _, err := x.Sync(e.ctx, stageSubject, mark); err != nil || !slices.Equal(f.cmds(), []string{"update"}) {
		t.Fatal(err, f.cmds())
	}
}

// The stop after a lost portrait start must not be trusted: a stop that
// reached Daily before the stream came up answers "not active" (success),
// so every Sync stops the portrait again; nothing is sent to it.
func TestPortraitLostStartIsStoppedOnEverySync(t *testing.T) {
	e, x, f, oa := startFailedPortrait(t, p.NewError(p.KindUnknownOutcome, "start_stream", 500))
	if !slices.Equal(f.portraitStops, []string{oa.Room + "/portrait"}) || len(f.stopped()) != 0 || !slices.Equal(x.live[loc], []string{oa.Room}) {
		t.Fatalf("%v %v", f.portraitStops, f.stopped())
	}
	f.resetCmds()
	for range 2 {
		got, err := x.Sync(e.ctx, stageSubject, "")
		if err != nil || got.VerticalStopped {
			t.Fatal(err, got.VerticalCause)
		}
	}
	if !slices.Equal(f.cmds(), []string{"stop-portrait", "update", "stop-portrait", "update"}) {
		t.Fatal(f.cmds())
	}
}

// A refused portrait start is stopped too (a refusal such as "already
// streaming" may leave one running); landscape goes on, error nil.
func TestStartPlanPortraitRefusedKeepsLandscape(t *testing.T) {
	_, x, f, oa := startFailedPortrait(t, p.NewError(p.KindInvalidRequest, "start_stream", 400))
	if !slices.Equal(f.portraitStops, []string{oa.Room + "/portrait"}) || len(f.stopped()) != 0 || !slices.Equal(x.live[loc], []string{oa.Room}) {
		t.Fatalf("%v %v", f.portraitStops, f.stopped())
	}
}

// When the portrait stop fails, every stream is stopped (fail closed); the
// vertical warning stays out of the error.
func TestStartPlanPortraitStopFailureFailsClosed(t *testing.T) {
	e := connectedEnv(t)
	x, f := newStageStream(t, e)
	f.portraitStartErr = p.NewError(p.KindUnknownOutcome, "start_stream", 500)
	f.portraitStopErr = p.NewError(p.KindUnknownOutcome, "stop_stream", 500)
	e.setStage(stageChange(0, "u1"))
	oa, err := x.StartPlan(e.ctx, stageSubject, verticalPlan())
	if !stoppedClosed(err, p.ErrUnknownOutcome) || errors.Is(err, ErrVerticalStopped) || !oa.VerticalStopped {
		t.Fatal(err)
	}
	if !slices.Equal(f.stopped(), []string{oa.Room}) || len(x.live) != 0 || x.looks[loc] != nil {
		t.Fatalf("%v %v", f.stopped(), x.live)
	}
}

// Without an OrientationStopper a portrait failure can only be cleared by
// StopStream: the whole stream fails closed.
func TestPortraitFailureWithoutStopperFailsClosed(t *testing.T) {
	e := connectedEnv(t)
	f := &fakeStreamer{portraitStartErr: p.NewError(p.KindUnknownOutcome, "start_stream", 500)}
	x, err := NewStageStream(e.svc, noStopper{f})
	if err != nil {
		t.Fatal(err)
	}
	e.setStage(stageChange(0, "u1"))
	oa, err := x.StartPlan(e.ctx, stageSubject, verticalPlan())
	if !errors.Is(err, errNoOrientationStopper) || !errors.Is(err, ErrStreamStopped) || !oa.VerticalStopped {
		t.Fatal(err)
	}
	if !slices.Equal(f.cmds(), []string{"start", "start-portrait", "stop"}) {
		t.Fatal(f.cmds())
	}
}

// A landscape start failure fails closed before any portrait start.
func TestStartPlanLandscapeFailureStartsNoPortrait(t *testing.T) {
	e := connectedEnv(t)
	x, f := newStageStream(t, e)
	f.startErr = p.NewError(p.KindUnknownOutcome, "start_stream", 500)
	e.setStage(stageChange(0, "u1"))
	oa, err := x.StartPlan(e.ctx, stageSubject, verticalPlan())
	if !stoppedClosed(err, p.ErrUnknownOutcome) || oa.VerticalStopped {
		t.Fatal(err)
	}
	if !slices.Equal(f.cmds(), []string{"start", "stop"}) {
		t.Fatal(f.cmds())
	}
}

// A failed portrait update stops portrait only and reports it once.
func TestSyncPortraitFailureStopsPortraitOnly(t *testing.T) {
	e, x, f, sessions, room := vertical(t)
	f.portraitErr = p.NewError(p.KindRateLimited, "update_stream", 429)
	e.setStage(stageChange(1, "u1"))
	oa, err := x.Sync(e.ctx, stageSubject, "")
	if err != nil || !oa.VerticalStopped || !errors.Is(oa.VerticalCause, p.ErrRateLimited) {
		t.Fatal(err, oa.VerticalCause)
	}
	if !slices.Equal(oa.Layout.OnAir, []string{sessions[0]}) || !slices.Equal(f.portraitStops, []string{room + "/portrait"}) || len(f.stopped()) != 0 {
		t.Fatalf("%+v %v", oa, f.portraitStops)
	}
	f.portraitErr = nil
	f.resetCmds()
	oa, err = x.Sync(e.ctx, stageSubject, "")
	if err != nil || oa.VerticalStopped || !slices.Equal(f.cmds(), []string{"stop-portrait", "update"}) {
		t.Fatal(err, f.cmds())
	}
}

// A failed re-stop of a portrait that may run fails closed.
func TestSyncPossiblePortraitStopFailureFailsClosed(t *testing.T) {
	e, x, f, _ := startFailedPortrait(t, p.NewError(p.KindUnknownOutcome, "start_stream", 500))
	f.portraitStopErr = p.NewError(p.KindUnknownOutcome, "stop_stream", 500)
	if _, err := x.Sync(e.ctx, stageSubject, ""); !stoppedClosed(err, p.ErrUnknownOutcome) || len(x.live) != 0 {
		t.Fatal(err)
	}
}

// A failed portrait update whose stop fails stops everything.
func TestSyncPortraitStopFailureFailsClosed(t *testing.T) {
	e, x, f, _, room := vertical(t)
	f.portraitErr = p.NewError(p.KindUnknownOutcome, "update_stream", 500)
	f.portraitStopErr = p.NewError(p.KindUnknownOutcome, "stop_stream", 500)
	e.setStage(stageChange(1, "u1"))
	oa, err := x.Sync(e.ctx, stageSubject, "")
	if !stoppedClosed(err, p.ErrUnknownOutcome) || errors.Is(err, ErrVerticalStopped) || !oa.VerticalStopped {
		t.Fatal(err)
	}
	if !slices.Equal(f.stopped(), []string{room}) || len(x.live) != 0 {
		t.Fatalf("%v %v", f.stopped(), x.live)
	}
}

// A landscape failure keeps today's fail-closed behaviour: StopStream (both
// instances) and no portrait update.
func TestSyncLandscapeFailureStopsBoth(t *testing.T) {
	e, x, f, _, room := vertical(t)
	f.err = p.NewError(p.KindUnknownOutcome, "update_stream", 500)
	_, err := x.Sync(e.ctx, stageSubject, "")
	if !stoppedClosed(err, p.ErrUnknownOutcome) {
		t.Fatal(err)
	}
	if !slices.Equal(f.stopped(), []string{room}) || slices.Contains(f.cmds(), "update-portrait") || x.looks[loc] != nil {
		t.Fatalf("%v", f.cmds())
	}
}

// A restart replaces the running vertical feed: portrait is stopped first.
func TestStartPlanRestartStopsEarlierPortrait(t *testing.T) {
	e, x, f, _, _ := vertical(t)
	if _, err := x.StartPlan(e.ctx, stageSubject, StreamPlan{Landscape: target}); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(f.cmds(), []string{"start", "start-portrait", "stop-portrait", "start"}) || x.looks[loc].portraitRoom != "" {
		t.Fatal(f.cmds())
	}
	if _, err := x.Sync(e.ctx, stageSubject, ""); err != nil || slices.Contains(f.cmds(), "update-portrait") {
		t.Fatal(err, f.cmds())
	}
}

// A restart after a failed portrait stops the possible one, and a portrait
// that then starts clears the "may run" mark.
func TestStartPlanRestartAfterLostPortrait(t *testing.T) {
	e, x, f, _ := startFailedPortrait(t, p.NewError(p.KindUnknownOutcome, "start_stream", 500))
	f.portraitStartErr = nil
	f.resetCmds()
	if oa, err := x.StartPlan(e.ctx, stageSubject, verticalPlan()); err != nil || oa.VerticalStopped {
		t.Fatal(err)
	}
	if _, err := x.Sync(e.ctx, stageSubject, ""); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(f.cmds(), []string{"stop-portrait", "start", "start-portrait", "update", "update-portrait"}) || len(x.looks[loc].doubts) != 0 {
		t.Fatal(f.cmds())
	}
}

// A restart whose portrait stop fails starts nothing and fails closed.
func TestStartPlanRestartPortraitStopFailure(t *testing.T) {
	e, x, f, _, room := vertical(t)
	f.portraitStopErr = p.NewError(p.KindUnknownOutcome, "stop_stream", 500)
	_, err := x.StartPlan(e.ctx, stageSubject, verticalPlan())
	if !stoppedClosed(err, p.ErrUnknownOutcome) {
		t.Fatal(err)
	}
	if !slices.Equal(f.cmds(), []string{"start", "start-portrait", "stop-portrait", "stop"}) || !slices.Equal(f.stopped(), []string{room}) {
		t.Fatal(f.cmds())
	}
}

// A vertical warning and a failed stop of an earlier room: the error is the
// stop failure only; the warning stays on OnAir.
func TestSyncVerticalWarningWithEarlierStopFailure(t *testing.T) {
	e, x, f, _, _ := vertical(t)
	x.track(loc, "as-grpt-earlier-room")
	f.stopErr = map[string]error{"as-grpt-earlier-room": p.NewError(p.KindUnknownOutcome, "stop_stream", 500)}
	f.portraitErr = p.NewError(p.KindInvalidRequest, "update_stream", 400)
	oa, err := x.Sync(e.ctx, stageSubject, "")
	if !errors.Is(err, ErrStreamNotCleared) || errors.Is(err, ErrVerticalStopped) || !oa.VerticalStopped {
		t.Fatal(err)
	}
}

// Labels and the banner of a plan go to both orientations on start and
// every Sync; SetBanner changes the banner mid-stream and syncs at once.
func TestPlanLabelsAndBanner(t *testing.T) {
	e := connectedEnv(t)
	x, f := newStageStream(t, e)
	e.setStage(stageChange(0, "u1"))
	plan := verticalPlan()
	plan.Labels, plan.Banner = p.StreamLabelsName, &p.StreamBanner{Title: "Alex Smith", Subtitle: "Founder"}
	if _, err := x.StartPlan(e.ctx, stageSubject, plan); err != nil {
		t.Fatal(err)
	}
	for _, st := range f.started() {
		if st.Layout.Labels != p.StreamLabelsName || st.Layout.Banner == nil || st.Layout.Banner.Title != "Alex Smith" {
			t.Fatalf("%+v", st.Layout)
		}
	}
	nb := &p.StreamBanner{Title: "Bo Guest"}
	oa, err := x.SetBanner(e.ctx, stageSubject, nb)
	nb.Title = "changed by caller" // the stream keeps its own copy
	if err != nil || oa.Layout.Banner.Title != "Bo Guest" {
		t.Fatal(err, oa.Layout.Banner)
	}
	if _, err := x.SetBanner(e.ctx, stageSubject, nil); err != nil {
		t.Fatal(err)
	}
	u := f.sent()
	if len(u) != 4 || u[0].Layout.Banner.Title != "Bo Guest" || u[1].Layout.Banner.Title != "Bo Guest" ||
		u[1].Layout.Orientation != p.StreamPortrait || u[2].Layout.Banner != nil || u[3].Layout.Banner != nil || u[3].Layout.Labels != p.StreamLabelsName {
		t.Fatalf("%+v", u)
	}
	if _, err := x.SetBanner(e.ctx, stageSubject, &p.StreamBanner{Title: "a\nb"}); !errors.Is(err, p.ErrInvalidRequest) || len(f.sent()) != 4 {
		t.Fatal(err)
	}
	// Resume validates labels and banner too
	bad := verticalPlan()
	bad.Labels = "names"
	if err := x.Resume(e.ctx, stageSubject, bad); !errors.Is(err, p.ErrInvalidRequest) {
		t.Fatal(err)
	}
}

// SetBanner keeps the overlay the stream already shows.
func TestSetBannerKeepsOverlay(t *testing.T) {
	e := connectedEnv(t)
	x, f, _ := started(t, e)
	if _, err := x.SetBanner(e.ctx, stageSubject, &p.StreamBanner{Title: "Bo"}); err != nil {
		t.Fatal(err)
	}
	if _, err := x.Sync(e.ctx, stageSubject, "other overlay"); err != nil {
		t.Fatal(err)
	}
	if _, err := x.SetBanner(e.ctx, stageSubject, nil); err != nil {
		t.Fatal(err)
	}
	u := f.sent()
	if len(u) != 3 || u[0].Layout.Overlay != mark || u[1].Layout.Overlay != "other overlay" || u[2].Layout.Overlay != "other overlay" {
		t.Fatalf("%+v", u)
	}
}

func TestLayoutPresetUsesBothFeedsAndSurvivesStageSync(t *testing.T) {
	e := connectedEnv(t)
	x, f := newStageStream(t, e)
	e.setStage(stageChange(0, "u1"))
	plan := verticalPlan()
	plan.Preset = p.StreamLayoutSideBySide
	if _, err := x.StartPlan(e.ctx, stageSubject, plan); err != nil {
		t.Fatal(err)
	}
	started := f.started()
	if len(started) != 2 || started[0].Layout.Preset != plan.Preset || started[1].Layout.Preset != plan.Preset {
		t.Fatalf("starting layout differs across the feeds: %+v", started)
	}
	if _, err := x.SetLayoutPreset(e.ctx, stageSubject, p.StreamLayoutSpeaker); err != nil {
		t.Fatal(err)
	}
	if _, err := x.Sync(e.ctx, stageSubject, ""); err != nil {
		t.Fatal(err)
	}
	sent := f.sent()
	if len(sent) != 4 {
		t.Fatalf("expected two layout changes and two syncs: %+v", sent)
	}
	for _, update := range sent {
		if update.Layout.Preset != p.StreamLayoutSpeaker || len(update.Layout.OnAir) != 1 ||
			update.Layout.OnAir[0] != started[0].Layout.OnAir[0] {
			t.Fatalf("unexpected preset or on-air session: %+v", update.Layout)
		}
	}
	if _, err := x.SetLayoutPreset(e.ctx, stageSubject, "unsupported"); !errors.Is(err, p.ErrInvalidRequest) {
		t.Fatal(err)
	}
	plan.Preset = "unsupported"
	if _, err := x.StartPlan(e.ctx, stageSubject, plan); !errors.Is(err, p.ErrInvalidRequest) {
		t.Fatal(err)
	}
	if err := x.Resume(e.ctx, stageSubject, plan); !errors.Is(err, p.ErrInvalidRequest) {
		t.Fatal(err)
	}
	if len(f.sent()) != len(sent) || len(f.started()) != len(started) {
		t.Fatal("invalid preset reached the provider")
	}
}

func TestQuestionFocusUsesBothFeedsAndClearsWithoutChangingStage(t *testing.T) {
	e := connectedEnv(t)
	x, f := newStageStream(t, e)
	e.setStage(stageChange(0, "u1"))
	if _, err := x.StartPlan(e.ctx, stageSubject, verticalPlan()); err != nil {
		t.Fatal(err)
	}
	if _, err := x.SetQuestionFocus(e.ctx, stageSubject, "draft\nline"); !errors.Is(err, p.ErrInvalidRequest) {
		t.Fatal(err)
	}
	if len(f.sent()) != 0 {
		t.Fatal("invalid question reached the provider")
	}
	const question = "What is the next step?"
	for _, action := range []struct {
		run      func() (OnAir, error)
		preset   p.StreamLayoutPreset
		question string
	}{
		{func() (OnAir, error) { return x.SetQuestionFocus(e.ctx, stageSubject, question) }, p.StreamLayoutQuestion, question},
		{func() (OnAir, error) { return x.Sync(e.ctx, stageSubject, "") }, p.StreamLayoutQuestion, question},
		{func() (OnAir, error) { return x.SetQuestionFocus(e.ctx, stageSubject, "") }, p.StreamLayoutQuestion, ""},
		{func() (OnAir, error) { return x.SetLayoutPreset(e.ctx, stageSubject, p.StreamLayoutSideBySide) }, p.StreamLayoutSideBySide, ""},
	} {
		before := len(f.sent())
		if _, err := action.run(); err != nil {
			t.Fatal(err)
		}
		updates := f.sent()[before:]
		if len(updates) != 2 {
			t.Fatalf("got %d updates, want both feeds", len(updates))
		}
		for _, update := range updates {
			l := update.Layout
			if l.Preset != action.preset || l.Question != action.question || !slices.Equal(l.OnAir, f.started()[0].Layout.OnAir) {
				t.Fatalf("unexpected layout: %+v", l)
			}
		}
	}
}
