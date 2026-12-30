package room4meetingus

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"testing"
	"time"

	"github.com/dal-go/dalgo/dal"
	"github.com/sneat-co/sneat-go-core/facade"

	c "github.com/sneat-co/meetingus/backend/contract4meetingus"
	p "github.com/sneat-co/meetingus/backend/provider4meetingus"
)

// memory is all that a StageStream remembers about streams.
func (x *StageStream) memory() string {
	looks := ""
	for l, lk := range x.looks {
		looks += fmt.Sprintf("%v=%+v ", l, *lk)
	}
	return fmt.Sprintf("live=%v pending=%v recovery=%v looks=%s", x.live, x.pending, x.recovery, looks)
}

const emptyMemory = "live=map[] pending=map[] recovery=map[] looks="

func questionPlan() StreamPlan {
	plan := verticalPlan()
	plan.Preset = p.StreamLayoutQuestion
	return plan
}

// The whole picture goes to both feeds of a stream that this process does not
// know: landscape, then portrait, with the people on air in stage order. The
// process learns nothing from it, and nothing is stored.
func TestSendPictureToAnUnknownStream(t *testing.T) {
	e, sessions, _ := twoConnected(t)
	x, f := newStageStream(t, e)
	e.setStage(stageChange(0, "u2", "u1"))
	written := e.db.writtenJSON()
	got, err := x.SendPicture(e.ctx, stageSubject, questionPlan(), "Why?")
	if err != nil || !slices.Equal(f.cmds(), []string{"update", "update-portrait"}) {
		t.Fatal(err, f.cmds())
	}
	room := e.gate(e.currentEpoch()).RoomName
	if got.Room != room || got.Rev != 1 || !slices.Equal(got.Shown, []string{"u2", "u1"}) || got.Missing != nil || got.Removed != nil ||
		got.Landscape != (StreamFeed{State: StreamFeedSent}) || got.Portrait != (StreamFeed{State: StreamFeedSent}) {
		t.Fatalf("%+v", got)
	}
	for i, u := range f.sent() {
		background, portrait := landBG, false
		if i == 1 {
			background, portrait = portBG, true
		}
		l := u.Layout
		if u.Room != room || l.Orientation.Portrait() != portrait || !slices.Equal(l.OnAir, []string{sessions[1], sessions[0]}) ||
			l.Preset != p.StreamLayoutQuestion || l.Question != "Why?" || l.Mark != shortMark || !l.FooterBand || l.Background != background {
			t.Fatalf("feed %d: %+v", i, u)
		}
	}
	if x.memory() != emptyMemory || e.db.writtenJSON() != written {
		t.Fatal("remembered or stored", x.memory())
	}

	// No portrait expected: that feed is neither sent to nor stopped.
	f.resetCmds()
	plan := verticalPlan()
	plan.Portrait = nil
	if got, err = x.SendPicture(e.ctx, stageSubject, plan, ""); err != nil || !slices.Equal(f.cmds(), []string{"update"}) ||
		got.Landscape.State != StreamFeedSent || got.Portrait != (StreamFeed{}) {
		t.Fatal(err, f.cmds(), got)
	}
}

// Whatever fails, both feeds are tried, nothing is stopped and nothing is
// remembered, on a process that started the stream too. The answer tells a sure
// refusal from an update that may have been applied.
func TestSendPictureFailuresStopNothing(t *testing.T) {
	refused, lost, plain := p.NewError(p.KindRateLimited, "update", 429), p.NewError(p.KindUnknownOutcome, "update", 0), errors.New("unclassified")
	for _, tc := range []struct {
		name                string
		landscape, portrait error
		want                [2]StreamFeedState
	}{
		{"landscape refused", refused, nil, [2]StreamFeedState{StreamFeedRefused, StreamFeedSent}},
		{"landscape lost", lost, nil, [2]StreamFeedState{StreamFeedUnknown, StreamFeedSent}},
		{"portrait refused", nil, refused, [2]StreamFeedState{StreamFeedSent, StreamFeedRefused}},
		{"portrait lost", nil, lost, [2]StreamFeedState{StreamFeedSent, StreamFeedUnknown}},
		{"both refused", refused, refused, [2]StreamFeedState{StreamFeedRefused, StreamFeedRefused}},
		{"refused, lost", refused, lost, [2]StreamFeedState{StreamFeedRefused, StreamFeedUnknown}},
		{"lost, refused", lost, refused, [2]StreamFeedState{StreamFeedUnknown, StreamFeedRefused}},
		{"unclassified", plain, nil, [2]StreamFeedState{StreamFeedUnknown, StreamFeedSent}},
	} {
		for _, own := range []bool{false, true} {
			t.Run(fmt.Sprintf("%s/own=%v", tc.name, own), func(t *testing.T) {
				e, x, f, _, _ := vertical(t)
				if !own {
					x, f = newStageStream(t, e)
				}
				before := x.memory()
				f.resetCmds()
				f.err, f.portraitErr = tc.landscape, tc.portrait
				got, err := x.SendPicture(e.ctx, stageSubject, verticalPlan(), "")
				if !slices.Equal(f.cmds(), []string{"update", "update-portrait"}) || x.memory() != before {
					t.Fatal(f.cmds(), x.memory())
				}
				if got.Landscape != (StreamFeed{tc.want[0], tc.landscape}) || got.Portrait != (StreamFeed{tc.want[1], tc.portrait}) || !slices.Equal(got.Shown, []string{"u2", "u1"}) {
					t.Fatalf("%+v", got)
				}
				for _, cause := range []error{tc.landscape, tc.portrait} {
					if cause != nil && !errors.Is(err, cause) {
						t.Fatal("lost a cause", err)
					}
				}
				// The joined error never reads as a refusal when an update may have applied.
				if slices.Contains(tc.want[:], StreamFeedUnknown) == p.DefinitelyNotApplied(err) {
					t.Fatal("the riskier answer is hidden", err)
				}
			})
		}
	}
}

// A process that started the stream keeps its own look: its next Sync sends
// that one again.
func TestSendPictureLeavesAnOwnStreamToItsOwner(t *testing.T) {
	e, x, f, _, room := vertical(t)
	before := x.memory()
	if _, err := x.SendPicture(e.ctx, stageSubject, questionPlan(), "Why?"); err != nil || x.memory() != before {
		t.Fatal(err, x.memory())
	}
	if sent := f.sent(); len(sent) != 2 || sent[0].Layout.Question != "Why?" {
		t.Fatal(sent)
	}
	oa, err := x.Sync(e.ctx, stageSubject, "")
	if err != nil || oa.Room != room || oa.Layout.Preset != p.StreamLayoutAutomatic || oa.Layout.Question != "" || len(f.stopped()) != 0 {
		t.Fatal(err, oa)
	}
}

// Consent and stage are read again after the presence request, as for Sync.
// The answer names who is in the picture and who had to leave it.
func TestSendPictureNamesWhoIsInIt(t *testing.T) {
	e, sessions, _ := twoConnected(t, withRoomKind(RoomShow))
	e.setStage(stageChange(0, "u1", "u9", "u2"))
	for _, uid := range []string{"u1", "u2", "u9"} {
		e.consent(uid, c.ConsentYes, "words")
	}
	x, f := newStageStream(t, e)
	e.tr.presenceHook = func() { e.consent("u1", c.ConsentWithdrawn, "words") }
	got, err := x.SendPicture(e.ctx, stageSubject, verticalPlan(), "")
	if err != nil || !slices.Equal(got.Shown, []string{"u2"}) || !slices.Equal(got.Missing, []string{"u9"}) || !slices.Equal(got.Removed, []string{"u1"}) {
		t.Fatalf("%+v %v", got, err)
	}
	if len(f.sent()) != 2 {
		t.Fatal(f.sent())
	}
	for _, u := range f.sent() {
		if !slices.Equal(u.Layout.OnAir, []string{sessions[1]}) {
			t.Fatalf("somebody else is shown: %+v", u)
		}
	}
}

// Without a picture nothing is sent and nothing is stopped: an empty list could
// make the provider show every camera. The running stream keeps its last one.
func TestSendPictureWithoutAPictureSendsNothing(t *testing.T) {
	presence := p.NewError(p.KindRateLimited, "presence", 429)
	for _, tc := range []struct {
		name             string
		change           func(e *env)
		want             error
		missing, removed []string
	}{
		{"empty stage", func(e *env) { e.setStage(stageChange(1)) }, ErrNothingOnAir, nil, nil},
		{"nobody connected", func(e *env) { e.setStage(stageChange(1, "u9")) }, ErrNothingOnAir, []string{"u9"}, nil},
		{"the last one must leave", func(e *env) {
			e.setStage(stageChange(1, "u1"))
			e.revoke("u1", c.ReasonRevokedMisconduct)
		}, ErrNothingOnAir, nil, []string{"u1"}},
		{"one gone, one must leave", func(e *env) {
			e.setStage(stageChange(1, "u9", "u1"))
			e.revoke("u1", c.ReasonRevokedMisconduct)
		}, ErrNothingOnAir, []string{"u9"}, []string{"u1"}},
		{"presence refused", func(e *env) { e.tr.presenceErr.Store(presence) }, presence, nil, nil},
		{"room closing", func(e *env) { e.editGate(func(g *GateRecord) { g.State = GateClosing }) }, ErrRoomClosing, nil, nil},
		{"another account", func(e *env) { e.editGate(func(g *GateRecord) { g.Account = "other" }) }, errProvider, nil, nil},
	} {
		for _, own := range []bool{false, true} {
			t.Run(fmt.Sprintf("%s/own=%v", tc.name, own), func(t *testing.T) {
				e, x, f, _, _ := vertical(t)
				if !own {
					x, f = newStageStream(t, e)
				}
				before := x.memory()
				f.resetCmds()
				tc.change(e)
				got, err := x.SendPicture(e.ctx, stageSubject, verticalPlan(), "")
				if !causeOnly(err, tc.want) || len(f.cmds()) != 0 || x.memory() != before {
					t.Fatal(err, f.cmds(), x.memory())
				}
				if got.Shown != nil || !slices.Equal(got.Missing, tc.missing) || !slices.Equal(got.Removed, tc.removed) ||
					got.Landscape != (StreamFeed{}) || got.Portrait != (StreamFeed{}) {
					t.Fatalf("%+v", got)
				}
			})
		}
	}
}

// An invalid look is refused before anything is read.
func TestSendPictureRefusesAnInvalidLook(t *testing.T) {
	bad := func(change func(*StreamPlan)) StreamPlan {
		plan := verticalPlan()
		change(&plan)
		return plan
	}
	for name, tc := range map[string]struct {
		plan     StreamPlan
		question string
	}{
		"footer":              {bad(func(s *StreamPlan) { s.Mark = "two\nlines" }), ""},
		"preset":              {bad(func(s *StreamPlan) { s.Preset = "grid" }), ""},
		"portrait background": {bad(func(s *StreamPlan) { s.Portrait.Background = &p.StreamBackground{URL: "http://x"} }), ""},
		"question":            {questionPlan(), "two\nlines"},
		"question, no card":   {verticalPlan(), "Why?"},
	} {
		e := connectedEnv(t)
		x, f := newStageStream(t, e)
		e.setStage(stageChange(0, "u1"))
		e.db.fault = failNth("read", "rooms", 1)
		if got, err := x.SendPicture(e.ctx, stageSubject, tc.plan, tc.question); p.KindOf(err) != p.KindInvalidRequest || got.Room != "" || len(f.cmds()) != 0 {
			t.Fatal(name, err, got)
		}
	}
}

// strictDB refuses a cancelled request, as Firestore does.
type strictDB struct{ dal.DB }

func (d strictDB) RunReadonlyTransaction(ctx context.Context, f dal.ROTxWorker, o ...dal.TransactionOption) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	return d.DB.RunReadonlyTransaction(ctx, f, o...)
}

func TestStopPortrait(t *testing.T) {
	// A process that did not start it, with a request that was cancelled.
	e, own, _, _, room := vertical(t)
	x, f := newStageStream(t, e)
	ctx, cancel := context.WithCancel(facade.WithSneatDB(e.ctx, strictDB{e.db}))
	cancel()
	if err := x.StopPortrait(ctx, stageSubject); err != nil || !slices.Equal(f.cmds(), []string{"stop-portrait"}) ||
		!slices.Equal(f.portraitStops, []string{room + "/portrait"}) || x.memory() != emptyMemory {
		t.Fatal(err, f.cmds(), f.portraitStops, x.memory())
	}
	// Also when the room is closing. A stop that failed is answered.
	e.editGate(func(g *GateRecord) { g.State = GateClosing })
	f.portraitStopErr = p.NewError(p.KindUnknownOutcome, "stop", 0)
	if err := x.StopPortrait(e.ctx, stageSubject); !p.UnknownOutcome(err) || len(f.stopped()) != 0 || x.memory() != emptyMemory {
		t.Fatal(err, f.stopped())
	}
	// The process that started it learns nothing from it either.
	before := own.memory()
	if err := own.StopPortrait(e.ctx, stageSubject); err != nil || own.memory() != before {
		t.Fatal(err, own.memory())
	}
	// Never the whole stream instead.
	own.out = noStopper{f}
	f.resetCmds()
	if err := own.StopPortrait(e.ctx, stageSubject); !errors.Is(err, errNoOrientationStopper) || len(f.cmds()) != 0 {
		t.Fatal(err, f.cmds())
	}
}

func TestStopPortraitRefusals(t *testing.T) {
	other := stageSubject
	other.Product = "other"
	errStorage := errors.New("injected")
	for name, tc := range map[string]struct {
		sub    c.Subject
		change func(e *env)
		want   error
	}{
		"unbound": {other, func(*env) {}, ErrInvalidRequest},
		"private conversation": {stageSubject, func(e *env) {
			b := e.svc.cf.products[product]
			b.Room = RoomPrivateConversation
			e.svc.cf.products[product] = b
		}, ErrInvalidRequest},
		"another account": {stageSubject, func(e *env) { e.editGate(func(g *GateRecord) { g.Account = "other" }) }, errProvider},
		"storage":         {stageSubject, func(e *env) { e.db.fault = func(string, string) error { return errStorage } }, errStorage},
	} {
		e, _, _, _, _ := vertical(t)
		x, f := newStageStream(t, e)
		tc.change(e)
		if err := x.StopPortrait(e.ctx, tc.sub); !errors.Is(err, tc.want) || len(f.cmds()) != 0 {
			t.Fatal(name, err, f.cmds())
		}
	}
}

// A call for one meeting never waits for another one's provider answer, which
// Start and Sync hold the lock for.
func TestSendPictureDoesNotWaitForOtherStreams(t *testing.T) {
	e := connectedEnv(t)
	x, _ := newStageStream(t, e)
	e.setStage(stageChange(0, "u1"))
	x.mu.Lock()
	defer x.mu.Unlock()
	done := make(chan error, 1)
	go func() {
		got, err := x.SendPicture(e.ctx, stageSubject, verticalPlan(), "")
		if err == nil && got.Landscape.State != StreamFeedSent {
			err = errors.New("not sent")
		}
		done <- errors.Join(err, x.StopPortrait(e.ctx, stageSubject))
	}()
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("waits for the lock")
	}
}

// Through the real Daily client: refused, lost and missing streams cause no
// stop, and only the portrait is stopped.
func TestSendPictureThroughDaily(t *testing.T) {
	e, stream, script, _, room := startDailyStageStream(t)
	x, err := NewStageStream(e.svc, stream.out)
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		status int
		want   StreamFeedState
	}{{http.StatusOK, StreamFeedSent}, {http.StatusBadRequest, StreamFeedRefused}, {http.StatusNotFound, StreamFeedRefused}, {http.StatusInternalServerError, StreamFeedUnknown}, {0, StreamFeedUnknown}} {
		script.expect(streamHTTPStep{room: room, action: "update", status: http.StatusOK}, streamHTTPStep{room: room, action: "update", status: tc.status})
		if got, err := x.SendPicture(e.ctx, stageSubject, verticalPlan(), ""); got.Landscape.State != StreamFeedSent || got.Portrait.State != tc.want || (err == nil) != (tc.want == StreamFeedSent) {
			t.Fatalf("%d: %+v %v", tc.status, got, err)
		}
	}
	script.expect(streamHTTPStep{room: room, action: "stop", status: http.StatusNotFound}) // one stop: the portrait's
	if err := x.StopPortrait(e.ctx, stageSubject); err != nil {
		t.Fatal(err)
	}
}
