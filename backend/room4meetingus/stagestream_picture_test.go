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
	return fmt.Sprintf("live=%v pending=%v recovery=%v driven=%v looks=%s", x.live, x.pending, x.recovery, x.driven, looks)
}

const emptyMemory = "live=map[] pending=map[] recovery=map[] driven=map[] looks="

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
// remembered. Each feed tells a sure refusal from an update that may have been
// applied; the error only says that a feed did not accept the picture, so nobody
// can read one feed's refusal as the answer for both.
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
		{"unclassified, refused", plain, refused, [2]StreamFeedState{StreamFeedUnknown, StreamFeedRefused}},
		{"refused, unclassified", refused, plain, [2]StreamFeedState{StreamFeedRefused, StreamFeedUnknown}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			e, _, _, _, _ := vertical(t)
			x, f := newStageStream(t, e)
			f.err, f.portraitErr = tc.landscape, tc.portrait
			got, err := x.SendPicture(e.ctx, stageSubject, verticalPlan(), "")
			if !slices.Equal(f.cmds(), []string{"update", "update-portrait"}) || x.memory() != emptyMemory {
				t.Fatal(f.cmds(), x.memory())
			}
			if got.Landscape != (StreamFeed{tc.want[0], tc.landscape}) || got.Portrait != (StreamFeed{tc.want[1], tc.portrait}) || !slices.Equal(got.Shown, []string{"u2", "u1"}) {
				t.Fatalf("%+v", got)
			}
			if !errors.Is(err, ErrFeedNotSent) || p.KindOf(err) != "" || p.DefinitelyNotApplied(err) || p.UnknownOutcome(err) {
				t.Fatal("the error speaks for one feed", err)
			}
			for _, cause := range []error{tc.landscape, tc.portrait} {
				if cause != nil && errors.Is(err, cause) {
					t.Fatal("the error unwraps to a feed's", err)
				}
			}
		})
	}
}

// The process that drives the stream, or still has a stop of it to confirm,
// refuses both calls before it reads or sends anything: they would go past its
// barrier, and its own next Sync would undo them. It is free again once it
// answers for no stream there.
func TestPictureCallsAreRefusedWhereTheStreamIsDriven(t *testing.T) {
	refused := func(t *testing.T, e *env, x *StageStream, f *fakeStreamer, cleanup bool) {
		t.Helper()
		before, sent := x.memory(), len(f.cmds())
		e.db.fault = func(string, string) error { t.Error("storage was read"); return nil }
		got, err := x.SendPicture(e.ctx, stageSubject, verticalPlan(), "")
		errStop := x.StopPortrait(e.ctx, stageSubject)
		e.db.fault = nil
		for _, err := range []error{err, errStop} {
			if !errors.Is(err, ErrStreamDriven) || errors.Is(err, ErrStreamNotCleared) != cleanup {
				t.Fatal(err)
			}
		}
		if got.Room != "" || len(f.cmds()) != sent || x.memory() != before {
			t.Fatal(got, f.cmds(), x.memory())
		}
	}
	allowed := func(t *testing.T, e *env, x *StageStream) {
		t.Helper()
		if _, err := x.SendPicture(e.ctx, stageSubject, verticalPlan(), ""); err != nil {
			t.Fatal(err)
		}
		if err := x.StopPortrait(e.ctx, stageSubject); err != nil {
			t.Fatal(err)
		}
	}
	t.Run("started, stop not confirmed, stopped", func(t *testing.T) {
		e, x, f, _, room := vertical(t)
		refused(t, e, x, f, false)
		if _, err := x.Sync(e.ctx, stageSubject, ""); err != nil {
			t.Fatal(err)
		}
		refused(t, e, x, f, false)
		f.stopErr = map[string]error{room: p.NewError(p.KindUnavailable, "stop", 0)}
		if err := x.Stop(e.ctx, stageSubject); err == nil {
			t.Fatal("stopped")
		}
		refused(t, e, x, f, true)
		f.stopErr = nil
		if err := x.Stop(e.ctx, stageSubject); err != nil {
			t.Fatal(err)
		}
		allowed(t, e, x)
	})
	t.Run("recovery required", func(t *testing.T) {
		e, x, f, names := recoveryEpochs(t, 1)
		e.setStage(stageChange(0, "u1"))
		e.consent("u1", c.ConsentYes, "words")
		f.stopErr = map[string]error{names[0]: p.NewError(p.KindUnavailable, "stop", 0)}
		if _, err := x.RecoverKnownLocation(e.ctx, stageSubject); err == nil {
			t.Fatal("recovered")
		}
		refused(t, e, x, f, true)
		f.stopErr = nil
		if err := x.Stop(e.ctx, stageSubject); err == nil { // all stopped, still a barrier
			t.Fatal("no barrier")
		}
		refused(t, e, x, f, true)
		if _, err := x.RecoverKnownLocation(e.ctx, stageSubject); err != nil {
			t.Fatal(err)
		}
		allowed(t, e, x)
	})
	t.Run("a start that failed for sure", func(t *testing.T) {
		e := connectedEnv(t)
		x, f := newStageStream(t, e)
		e.setStage(stageChange(0, "u1"))
		f.startErr = p.NewError(p.KindRateLimited, "start", 429)
		if _, err := x.StartPlan(e.ctx, stageSubject, verticalPlan()); err == nil {
			t.Fatal("started")
		}
		allowed(t, e, x)
	})
	t.Run("while a start is on its way", func(t *testing.T) {
		e := connectedEnv(t)
		x, f := newStageStream(t, e)
		e.setStage(stageChange(0, "u1"))
		started, goOn, done := make(chan struct{}), make(chan struct{}), make(chan error, 1)
		f.onStart = func() { f.onStart = nil; close(started); <-goOn }
		go func() {
			_, err := x.StartPlan(e.ctx, stageSubject, verticalPlan())
			done <- err
		}()
		<-started
		_, err := x.SendPicture(e.ctx, stageSubject, verticalPlan(), "")
		errStop := x.StopPortrait(e.ctx, stageSubject)
		close(goOn)
		if !errors.Is(err, ErrStreamDriven) || !errors.Is(errStop, ErrStreamDriven) {
			t.Fatal(err, errStop)
		}
		if err := <-done; err != nil {
			t.Fatal(err)
		}
	})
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
		t.Run(tc.name, func(t *testing.T) {
			e, _, _, _, _ := vertical(t)
			x, f := newStageStream(t, e)
			tc.change(e)
			got, err := x.SendPicture(e.ctx, stageSubject, verticalPlan(), "")
			if !causeOnly(err, tc.want) || errors.Is(err, ErrFeedNotSent) || len(f.cmds()) != 0 || x.memory() != emptyMemory {
				t.Fatal(err, f.cmds(), x.memory())
			}
			if got.Shown != nil || !slices.Equal(got.Missing, tc.missing) || !slices.Equal(got.Removed, tc.removed) ||
				got.Landscape != (StreamFeed{}) || got.Portrait != (StreamFeed{}) {
				t.Fatalf("%+v", got)
			}
		})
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

// roomStopper answers a portrait stop per room.
type roomStopper struct {
	*fakeStreamer
	errs map[string]error
}

func (f roomStopper) StopOrientation(ctx context.Context, room string, o p.StreamOrientation) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	return errors.Join(f.fakeStreamer.StopOrientation(ctx, room, o), f.errs[room])
}

func TestStopPortrait(t *testing.T) {
	// A process that did not start it, with a request that was cancelled.
	e, _, _, _, room := vertical(t)
	x, f := newStageStream(t, e)
	x.out = roomStopper{fakeStreamer: f}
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
	// Never the whole stream instead; that is known before anything is read.
	x.out = noStopper{f}
	f.resetCmds()
	e.db.fault = func(string, string) error { t.Error("storage was read"); return nil }
	if err := x.StopPortrait(e.ctx, stageSubject); !errors.Is(err, ErrNoPortraitStop) || len(f.cmds()) != 0 {
		t.Fatal(err, f.cmds())
	}
}

// The portrait can still run in the room of an earlier epoch: every room of the
// meeting is asked, the current one first, and one failure hides no other room.
func TestStopPortraitReachesEarlierEpochs(t *testing.T) {
	e, x, f, names := recoveryEpochs(t, 3)
	want := []string{names[2] + "/portrait", names[1] + "/portrait", names[0] + "/portrait"}
	if err := x.StopPortrait(e.ctx, stageSubject); err != nil || !slices.Equal(f.portraitStops, want) || len(f.stopped()) != 0 {
		t.Fatal(err, f.portraitStops)
	}
	for _, name := range names {
		f.portraitStops = nil
		fail := p.NewError(p.KindUnavailable, "stop", 503)
		x.out = roomStopper{f, map[string]error{name: fail}}
		if err := x.StopPortrait(e.ctx, stageSubject); !errors.Is(err, fail) || !slices.Equal(f.portraitStops, want) || x.memory() != emptyMemory {
			t.Fatal(name, err, f.portraitStops, x.memory())
		}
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
		"another account":     {stageSubject, func(e *env) { e.editGate(func(g *GateRecord) { g.Account = "other" }) }, errProvider},
		"another room's gate": {stageSubject, func(e *env) { e.editGate(func(g *GateRecord) { g.MeetingID = "other" }) }, ErrInvalidRequest},
		"no locator": {stageSubject, func(e *env) {
			g := e.gate(1)
			e.deleteDoc(LocatorKey(g.Account, g.Mode, g.RoomName))
		}, c.ErrNoRoom},
		"too many epochs": {stageSubject, func(e *env) {
			room := e.room()
			room.CurrentEpoch = MaxEpochs + 1
			e.put(RoomKey(loc), &room)
		}, ErrInvalidRequest},
		"storage": {stageSubject, func(e *env) { e.db.fault = func(string, string) error { return errStorage } }, errStorage},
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

// The refusal is read while calls for other meetings change it (go test -race).
func TestPictureCallsBesideOtherMeetings(t *testing.T) {
	e, _, _, _, _ := vertical(t)
	x, _ := newStageStream(t, e)
	other := stageSubject
	other.MeetingID = "m2"
	done := make(chan error, 1)
	go func() {
		var errs []error
		for range 20 {
			errs = append(errs, x.Stop(e.ctx, other))
		}
		done <- errors.Join(errs...)
	}()
	for range 20 {
		if err := x.StopPortrait(e.ctx, stageSubject); err != nil {
			t.Error(err)
		}
	}
	if err := <-done; err != nil || len(x.driven) != 0 {
		t.Fatal(err, x.driven)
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

	// A real new epoch, and a sweep of the earlier one, whose portrait still runs.
	e.editGate(func(g *GateRecord) { g.Provider.State = ProviderFailed })
	e.join(e.mustAdmit("u1", 3))
	e.tick()
	current := e.gate(2).RoomName
	if e.currentEpoch() != 2 || current == room {
		t.Fatal("no new epoch", current)
	}
	for _, status := range []int{http.StatusInternalServerError, http.StatusOK} {
		script.expect(streamHTTPStep{room: current, action: "stop", status: http.StatusNotFound}, streamHTTPStep{room: room, action: "stop", status: status})
		if err := x.StopPortrait(e.ctx, stageSubject); (err == nil) != (status == http.StatusOK) {
			t.Fatal(status, err)
		}
	}
}

// Another process stopped the portrait. The one that drives the stream is told
// so: it sends the portrait nothing more and stops it once more to be sure. No
// failure of that stop ends the landscape stream.
func TestDropPortrait(t *testing.T) {
	e, x, f, _, room := vertical(t)
	f.resetCmds()
	for range 2 { // again: nothing more to drop
		if err := x.DropPortrait(stageSubject); err != nil || len(f.cmds()) != 0 {
			t.Fatal(err, f.cmds())
		}
	}
	busy := p.NewError(p.KindRateLimited, "stop", 429)
	f.portraitStopErr, f.portraitErr = busy, p.NewError(p.KindInvalidRequest, "update", 400)
	oa, err := x.Sync(e.ctx, stageSubject, "")
	if err != nil || oa.VerticalStopped || !oa.PortraitUnconfirmed || !errors.Is(oa.VerticalCause, busy) || !slices.Equal(f.cmds(), []string{"stop-portrait", "update"}) {
		t.Fatal(err, oa, f.cmds())
	}
	f.resetCmds()
	f.portraitStopErr = nil
	for range 2 {
		if oa, err = x.Sync(e.ctx, stageSubject, ""); err != nil || oa.VerticalStopped || oa.PortraitUnconfirmed {
			t.Fatal(err, oa)
		}
	}
	if !slices.Equal(f.cmds(), []string{"stop-portrait", "update", "update"}) || !slices.Equal(x.live[loc], []string{room}) || len(f.stopped()) != 0 {
		t.Fatal(f.cmds(), x.live, f.stopped())
	}

	// A stream resumed with a portrait and not sent to yet.
	x, f = newStageStream(t, e)
	if err := errors.Join(x.Resume(e.ctx, stageSubject, verticalPlan()), x.DropPortrait(stageSubject)); err != nil {
		t.Fatal(err)
	}
	if _, err := x.Sync(e.ctx, stageSubject, ""); err != nil || !slices.Equal(f.cmds(), []string{"stop-portrait", "update"}) {
		t.Fatal(err, f.cmds())
	}

	// A portrait that may come up late stays watched on every Sync.
	e, x, f, _ = startFailedPortrait(t, p.NewError(p.KindUnknownOutcome, "start", 0))
	f.resetCmds()
	if err := x.DropPortrait(stageSubject); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if _, err := x.Sync(e.ctx, stageSubject, ""); err != nil {
			t.Fatal(err)
		}
	}
	if !slices.Equal(f.cmds(), []string{"stop-portrait", "update", "stop-portrait", "update"}) {
		t.Fatal(f.cmds())
	}
}

func TestDropPortraitRefusals(t *testing.T) {
	_, x, f, _, _ := vertical(t)
	before := x.memory()
	other := stageSubject
	other.Product = "other"
	if err := x.DropPortrait(other); !errors.Is(err, ErrInvalidRequest) || x.memory() != before {
		t.Fatal(err)
	}
	// Without a way to stop a portrait alone nobody can have stopped it.
	x.out = noStopper{f}
	if err := x.DropPortrait(stageSubject); !errors.Is(err, ErrNoPortraitStop) || x.memory() != before {
		t.Fatal(err)
	}
	// A process that knows no stream there learns nothing.
	e := connectedEnv(t)
	x, _ = newStageStream(t, e)
	if err := x.DropPortrait(stageSubject); err != nil || x.memory() != emptyMemory {
		t.Fatal(err, x.memory())
	}
}
