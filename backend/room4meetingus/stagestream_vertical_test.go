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
	portBG = &p.StreamBackground{URL: "https://media.sneat.co/m/abc/stream-portrait"}
)

func connectedEnv(t *testing.T) *env {
	t.Helper()
	e, _, _ := twoConnected(t)
	return e
}

func verticalPlan() StreamPlan {
	return StreamPlan{
		Landscape:  StreamTarget{MaxDuration: time.Hour, Background: landBG, VideoBitrate: 6000},
		Portrait:   &StreamTarget{MaxDuration: time.Hour, Background: portBG, Width: 720, Height: 1280},
		Mark:       shortMark,
		FooterBand: true,
	}
}

func (f *fakeStreamer) cmds() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.commands...)
}

// vertical: a StageStream running landscape and portrait with stage [u2, u1].
func vertical(t *testing.T) (*env, *StageStream, *fakeStreamer, [2]string, string) {
	t.Helper()
	e, sessions, _ := twoConnected(t)
	x, f := newStageStream(t, e)
	e.setStage(stageChange(0, "u2", "u1"))
	oa, err := x.StartPlan(e.ctx, stageSubject, verticalPlan())
	if err != nil {
		t.Fatal(err)
	}
	return e, x, f, sessions, oa.Room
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
		pt.Layout.Orientation != p.StreamPortrait || pt.Layout.Background != portBG || pt.Width != 720 || pt.Height != 1280 {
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
	if err != nil {
		t.Fatal(err)
	}
	u := f.sent()
	if len(u) != 2 || u[0].Layout.Orientation != p.StreamLandscape || u[1].Layout.Orientation != p.StreamPortrait ||
		!slices.Equal(u[0].Layout.OnAir, []string{sessions[0]}) || !slices.Equal(u[1].Layout.OnAir, u[0].Layout.OnAir) ||
		u[0].Layout.Background != landBG || u[1].Layout.Background != portBG || u[1].Layout.Mark != shortMark {
		t.Fatalf("%+v", u)
	}
	if oa.Layout.Orientation != p.StreamLandscape || oa.Layout.Mark != shortMark {
		t.Fatalf("%+v", oa.Layout)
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

// A Sync with no Start before it sends the plain landscape layout.
func TestSyncWithoutStartSendsPlainLayout(t *testing.T) {
	e := connectedEnv(t)
	x, f := newStageStream(t, e)
	e.setStage(stageChange(0, "u1"))
	if _, err := x.Sync(e.ctx, stageSubject, mark); err != nil {
		t.Fatal(err)
	}
	if u := f.sent(); len(u) != 1 || u[0].Layout.Orientation != p.StreamLandscape || u[0].Layout.Overlay != mark || u[0].Layout.Mark != "" {
		t.Fatalf("%+v", u)
	}
}

// A refused portrait start: landscape goes on, portrait is stopped anyway
// (a refusal such as "already streaming" may leave one running), a warning.
func TestStartPlanPortraitRefusedKeepsLandscape(t *testing.T) {
	e, sessions, _ := twoConnected(t)
	x, f := newStageStream(t, e)
	f.portraitStartErr = p.NewError(p.KindInvalidRequest, "start_stream", 400)
	e.setStage(stageChange(0, "u1"))
	oa, err := x.StartPlan(e.ctx, stageSubject, verticalPlan())
	if !errors.Is(err, ErrVerticalStopped) || !errors.Is(err, p.ErrInvalidRequest) || errors.Is(err, ErrStreamStopped) || errors.Is(err, ErrStreamNotCleared) {
		t.Fatal(err)
	}
	if !slices.Equal(oa.Layout.OnAir, []string{sessions[0]}) || !slices.Equal(f.portraitStops, []string{oa.Room + "/portrait"}) ||
		len(f.stopped()) != 0 || !slices.Equal(x.live[loc], []string{oa.Room}) {
		t.Fatalf("%+v %v %v", oa, f.portraitStops, f.stopped())
	}
	// later Syncs go to landscape only, without a warning
	if _, err := x.Sync(e.ctx, stageSubject, ""); err != nil {
		t.Fatal(err)
	}
	if u := f.sent(); len(u) != 1 || u[0].Layout.Orientation != p.StreamLandscape {
		t.Fatalf("%+v", u)
	}
}

// A portrait start with an unknown outcome is stopped on its own.
func TestStartPlanPortraitUnknownIsStopped(t *testing.T) {
	e, _, _ := twoConnected(t)
	x, f := newStageStream(t, e)
	f.portraitStartErr = p.NewError(p.KindUnknownOutcome, "start_stream", 500)
	e.setStage(stageChange(0, "u1"))
	oa, err := x.StartPlan(e.ctx, stageSubject, verticalPlan())
	if !errors.Is(err, ErrVerticalStopped) || errors.Is(err, ErrStreamStopped) {
		t.Fatal(err)
	}
	if !slices.Equal(f.portraitStops, []string{oa.Room + "/portrait"}) || len(f.stopped()) != 0 || x.looks[loc].portraitRoom != "" {
		t.Fatalf("%v %v", f.portraitStops, f.stopped())
	}
}

// When the portrait stop fails too, every stream is stopped (fail closed).
func TestStartPlanPortraitStopFailureFailsClosed(t *testing.T) {
	e, _, _ := twoConnected(t)
	x, f := newStageStream(t, e)
	f.portraitStartErr = p.NewError(p.KindUnknownOutcome, "start_stream", 500)
	f.portraitStopErr = p.NewError(p.KindUnknownOutcome, "stop_stream", 500)
	e.setStage(stageChange(0, "u1"))
	oa, err := x.StartPlan(e.ctx, stageSubject, verticalPlan())
	if !errors.Is(err, ErrVerticalStopped) || !errors.Is(err, ErrStreamStopped) || errors.Is(err, ErrStreamNotCleared) {
		t.Fatal(err)
	}
	if !slices.Equal(f.stopped(), []string{oa.Room}) || len(x.live) != 0 || x.looks[loc] != nil {
		t.Fatalf("%v %v", f.stopped(), x.live)
	}
}

// A landscape start failure fails closed before any portrait start.
func TestStartPlanLandscapeFailureStartsNoPortrait(t *testing.T) {
	e, _, _ := twoConnected(t)
	x, f := newStageStream(t, e)
	f.startErr = p.NewError(p.KindUnknownOutcome, "start_stream", 500)
	e.setStage(stageChange(0, "u1"))
	_, err := x.StartPlan(e.ctx, stageSubject, verticalPlan())
	if !stoppedClosed(err, p.ErrUnknownOutcome) || errors.Is(err, ErrVerticalStopped) {
		t.Fatal(err)
	}
	if !slices.Equal(f.cmds(), []string{"start", "stop"}) {
		t.Fatal(f.cmds())
	}
}

// A failed portrait update stops portrait only; Sync warns once.
func TestSyncPortraitFailureStopsPortraitOnly(t *testing.T) {
	e, x, f, sessions, room := vertical(t)
	f.portraitErr = p.NewError(p.KindRateLimited, "update_stream", 429)
	e.setStage(stageChange(1, "u1"))
	oa, err := x.Sync(e.ctx, stageSubject, "")
	if !errors.Is(err, ErrVerticalStopped) || !errors.Is(err, p.ErrRateLimited) || errors.Is(err, ErrStreamStopped) {
		t.Fatal(err)
	}
	if !slices.Equal(oa.Layout.OnAir, []string{sessions[0]}) || !slices.Equal(f.portraitStops, []string{room + "/portrait"}) || len(f.stopped()) != 0 {
		t.Fatalf("%+v %v", oa, f.portraitStops)
	}
	f.portraitErr = nil
	if _, err := x.Sync(e.ctx, stageSubject, ""); err != nil {
		t.Fatal(err)
	}
	if n := slices.Index(f.cmds(), "update-portrait"); n < 0 || slices.Contains(f.cmds()[n+1:], "update-portrait") {
		t.Fatalf("portrait still synced: %v", f.cmds())
	}
}

// A failed portrait update whose stop fails stops everything.
func TestSyncPortraitStopFailureFailsClosed(t *testing.T) {
	e, x, f, _, room := vertical(t)
	f.portraitErr = p.NewError(p.KindUnknownOutcome, "update_stream", 500)
	f.portraitStopErr = p.NewError(p.KindUnknownOutcome, "stop_stream", 500)
	e.setStage(stageChange(1, "u1"))
	_, err := x.Sync(e.ctx, stageSubject, "")
	if !errors.Is(err, ErrVerticalStopped) || !errors.Is(err, ErrStreamStopped) {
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
	if !stoppedClosed(err, p.ErrUnknownOutcome) || errors.Is(err, ErrVerticalStopped) {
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

// A vertical warning survives a failed stop of an earlier room: both are reported.
func TestSyncVerticalWarningJoinsEarlierStopFailure(t *testing.T) {
	e, x, f, _, _ := vertical(t)
	x.track(loc, "grpt-earlier-room")
	f.stopErr = map[string]error{"grpt-earlier-room": p.NewError(p.KindUnknownOutcome, "stop_stream", 500)}
	f.portraitErr = p.NewError(p.KindInvalidRequest, "update_stream", 400)
	_, err := x.Sync(e.ctx, stageSubject, "")
	if !errors.Is(err, ErrVerticalStopped) || !errors.Is(err, ErrStreamNotCleared) {
		t.Fatal(err)
	}
}
