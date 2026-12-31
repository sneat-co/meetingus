package room4meetingus

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"testing"
	"testing/synctest"
	"time"

	"github.com/dal-go/dalgo/dal"
	"github.com/dal-go/record"
	"github.com/sneat-co/sneat-go-core/facade"

	c "github.com/sneat-co/meetingus/backend/contract4meetingus"
	p "github.com/sneat-co/meetingus/backend/provider4meetingus"
)

func newSharedStream(t *testing.T, e *env) (*SharedStream, *fakeStreamer) {
	t.Helper()
	f := &fakeStreamer{}
	x, err := NewSharedStream(e.svc, f)
	if err != nil {
		t.Fatal(err)
	}
	return x, f
}

// settle waits for the starts and stops that nobody waits for any more.
func (x *SharedStream) settle(t *testing.T) {
	t.Helper()
	x.mu.Lock()
	var running []*runningCalls
	for _, r := range x.running {
		running = append(running, r)
	}
	x.mu.Unlock()
	for _, r := range running {
		select {
		case <-r.ended:
		case <-time.After(5 * time.Second):
			t.Fatal("a call does not end")
		}
	}
	x.mu.Lock()
	defer x.mu.Unlock()
	if len(x.running) != 0 {
		t.Fatal("calls that are over are remembered", len(x.running))
	}
}

func questionPlan() StreamPlan {
	plan := verticalPlan()
	plan.Preset = p.StreamLayoutQuestion
	return plan
}

// The whole picture goes to both feeds of a stream that this process does not
// know: landscape, then portrait, with the people on air in stage order. The
// process learns nothing from it, and nothing is stored.
func TestSendPictureToAnUnknownStream(t *testing.T) {
	e, sessions := showOnStage(t)
	x, f := newSharedStream(t, e)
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
	if e.db.writtenJSON() != written {
		t.Fatal("stored")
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
			e, _ := showOnStage(t)
			x, f := newSharedStream(t, e)
			f.err, f.portraitErr = tc.landscape, tc.portrait
			got, err := x.SendPicture(e.ctx, stageSubject, verticalPlan(), "")
			if !slices.Equal(f.cmds(), []string{"update", "update-portrait"}) {
				t.Fatal(f.cmds())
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

// Consent and stage are read again after the presence request, as for Sync.
// The answer names who is in the picture and who had to leave it.
func TestSendPictureNamesWhoIsInIt(t *testing.T) {
	e, sessions, _ := twoConnected(t, withRoomKind(RoomShow))
	e.setStage(stageChange(0, "u1", "u9", "u2"))
	for _, uid := range []string{"u1", "u2", "u9"} {
		e.consent(uid, c.ConsentYes, "words")
	}
	x, f := newSharedStream(t, e)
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
	presence, gone := p.NewError(p.KindRateLimited, "presence", 429), p.NewError(p.KindNotFound, "presence", 404)
	invalid := p.NewError(p.KindInvalidRequest, "presence", 400)
	errRead := errors.New("injected")
	roomRead := func(e *env, n int) { // the nth read of the room record fails
		nth := failNth("read", RoomKey(loc).String()+"$", n)
		e.db.fault = func(op, key string) error {
			if nth(op, key) != nil {
				return errRead
			}
			return nil
		}
	}
	for _, tc := range []struct {
		name             string
		change           func(e *env)
		want             error
		missing, removed []string
		unread           bool
	}{
		{"empty stage", func(e *env) { e.setStage(stageChange(1)) }, ErrNothingOnAir, nil, nil, false},
		{"nobody connected", func(e *env) { e.setStage(stageChange(1, "u9")); e.consent("u9", c.ConsentYes, "words") }, ErrNothingOnAir, []string{"u9"}, nil, false},
		{"the last one must leave", func(e *env) {
			e.setStage(stageChange(1, "u1"))
			e.revoke("u1", c.ReasonRevokedMisconduct)
		}, ErrNothingOnAir, nil, []string{"u1"}, false},
		{"one gone, one must leave", func(e *env) {
			e.setStage(stageChange(1, "u9", "u1"))
			e.consent("u9", c.ConsentYes, "words")
			e.revoke("u1", c.ReasonRevokedMisconduct)
		}, ErrNothingOnAir, []string{"u9"}, []string{"u1"}, false},
		{"presence refused", func(e *env) { e.tr.presenceErr.Store(presence) }, presence, nil, nil, true},
		{"provider room gone", func(e *env) { e.tr.presenceErr.Store(gone) }, gone, nil, nil, false},
		{"storage", func(e *env) { roomRead(e, 1) }, errRead, nil, nil, true},
		{"storage, after the presence", func(e *env) { roomRead(e, 2) }, errRead, nil, nil, true},
		{"presence request invalid", func(e *env) { e.tr.presenceErr.Store(invalid) }, invalid, nil, nil, true},
		{"a session with a bad id", func(e *env) { e.svc.cf.transport = badSessions{e.svc.cf.transport} }, p.ErrInvalidRequest, nil, nil, false},
		{"too many on stage", func(e *env) {
			room := e.room()
			room.Stage.OnAir = slices.Repeat([]string{"u1"}, c.MaxOnAir+1)
			e.put(RoomKey(loc), &room)
		}, ErrInvalidRequest, nil, nil, false},
		{"room closing", func(e *env) { e.editGate(func(g *GateRecord) { g.State = GateClosing }) }, ErrRoomClosing, nil, nil, false},
		{"room closed", func(e *env) { e.editGate(func(g *GateRecord) { g.State = GateClosed }) }, ErrRoomClosing, nil, nil, false},
		{"room out of time", func(e *env) { e.editGate(func(g *GateRecord) { g.ClosesAt = e.clk.Now() }) }, ErrRoomClosing, nil, nil, false},
		{"another account", func(e *env) { e.editGate(func(g *GateRecord) { g.Account = "other" }) }, errProvider, nil, nil, false},
		{"no gate", func(e *env) { e.deleteDoc(EpochKey(loc, 1)) }, ErrRoomIncomplete, nil, nil, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			e, _ := showOnStage(t)
			x, f := newSharedStream(t, e)
			tc.change(e)
			got, err := x.SendPicture(e.ctx, stageSubject, verticalPlan(), "")
			if !causeOnly(err, tc.want) || errors.Is(err, ErrFeedNotSent) || len(f.cmds()) != 0 {
				t.Fatal(err, f.cmds())
			}
			if got.Shown != nil || !slices.Equal(got.Missing, tc.missing) || !slices.Equal(got.Removed, tc.removed) ||
				got.Landscape != (StreamFeed{}) || got.Portrait != (StreamFeed{}) || got.Unread != tc.unread {
				t.Fatalf("%+v", got)
			}
		})
	}
}

// A request that is over after landscape: portrait is not asked, and it is known that its
// last picture stays.
func TestSendPictureOverAfterLandscape(t *testing.T) {
	for name, landscape := range map[string]error{"accepted": nil, "lost": p.NewError(p.KindUnknownOutcome, "update", 0)} {
		e, _ := showOnStage(t)
		x, f := newSharedStream(t, e)
		ctx, cancel := context.WithCancel(e.ctx)
		f.onUpdate, f.err = cancel, landscape
		got, err := x.SendPicture(ctx, stageSubject, verticalPlan(), "")
		if !errors.Is(err, ErrFeedNotSent) || !slices.Equal(f.cmds(), []string{"update"}) || !errors.Is(got.Landscape.Err, landscape) ||
			got.Portrait != (StreamFeed{State: StreamFeedNotSent, Err: context.Canceled}) || len(got.Shown) != 2 {
			t.Fatalf("%s: %+v %v %v", name, got, err, f.cmds())
		}
	}
}

// badSessions lists sessions with ids that no picture can name.
type badSessions struct{ p.Transport }

func (b badSessions) Presence(ctx context.Context, room string) ([]p.PresentParticipant, error) {
	present, err := b.Transport.Presence(ctx, room)
	for i := range present {
		present[i].SessionID = "two words"
	}
	return present, err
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
		e, _ := showOnStage(t)
		x, f := newSharedStream(t, e)
		e.db.fault = failNth("read", "rooms", 1)
		if got, err := x.SendPicture(e.ctx, stageSubject, tc.plan, tc.question); p.KindOf(err) != p.KindInvalidRequest || got.Room != "" || got.Unread || len(f.cmds()) != 0 {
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
	return errors.Join(d.DB.RunReadonlyTransaction(ctx, f, o...), ctx.Err())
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

// A stop reads the room in a time of its own too: the request is over before, or while,
// it is read.
func TestSharedStreamStopsWhenTheRequestIsOver(t *testing.T) {
	for name, stop := range map[string]func(*SharedStream, context.Context, c.Subject) error{"Stop": (*SharedStream).Stop, "StopPortrait": (*SharedStream).StopPortrait} {
		for _, before := range []bool{true, false} {
			t.Run(fmt.Sprintf("%s, over before=%t", name, before), func(t *testing.T) {
				e, _ := showOnStage(t)
				x, f := newSharedStream(t, e)
				ctx, cancel := context.WithCancel(facade.WithSneatDB(e.ctx, strictDB{e.db}))
				defer cancel()
				if before {
					cancel()
				}
				e.db.fault = func(string, string) error { cancel(); return nil }
				if err := stop(x, ctx, stageSubject); err != nil && !errors.Is(err, context.Canceled) {
					t.Fatal(err)
				}
				x.settle(t)
				if len(f.cmds()) != 1 {
					t.Fatal("not stopped", f.cmds())
				}
			})
		}
	}
}

func TestStopPortrait(t *testing.T) {
	// A process that did not start it, with a request that is cancelled meanwhile.
	e, _ := showOnStage(t)
	room := e.gate(1).RoomName
	x, f := newSharedStream(t, e)
	x.out = roomStopper{fakeStreamer: f}
	ctx, cancel := context.WithCancel(facade.WithSneatDB(e.ctx, strictDB{e.db}))
	cancel()
	if err := x.StopPortrait(ctx, stageSubject); err != nil && !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	x.settle(t)
	if !slices.Equal(f.cmds(), []string{"stop-portrait"}) || !slices.Equal(f.portraitStops, []string{room + "/portrait"}) {
		t.Fatal(f.cmds(), f.portraitStops)
	}
	// Also when the room is closing. A stop that failed is answered.
	e.editGate(func(g *GateRecord) { g.State = GateClosing })
	f.portraitStopErr = p.NewError(p.KindUnknownOutcome, "stop", 0)
	if err := x.StopPortrait(e.ctx, stageSubject); !p.UnknownOutcome(err) || len(f.stopped()) != 0 {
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
	e, _, _, names := recoveryEpochs(t, 3)
	x, f := newSharedStream(t, e)
	want := []string{names[2] + "/portrait", names[1] + "/portrait", names[0] + "/portrait"}
	if err := x.StopPortrait(e.ctx, stageSubject); err != nil || !slices.Equal(f.portraitStops, want) || len(f.stopped()) != 0 {
		t.Fatal(err, f.portraitStops)
	}
	for _, name := range names {
		f.portraitStops = nil
		fail := p.NewError(p.KindUnavailable, "stop", 503)
		x.out = roomStopper{f, map[string]error{name: fail}}
		if err := x.StopPortrait(e.ctx, stageSubject); !errors.Is(err, fail) || !slices.Equal(f.portraitStops, want) {
			t.Fatal(name, err, f.portraitStops)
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
		"unbound":             {other, func(*env) {}, ErrInvalidRequest},
		"another account":     {stageSubject, func(e *env) { e.editGate(func(g *GateRecord) { g.Account = "other" }) }, errProvider},
		"another room's gate": {stageSubject, func(e *env) { e.editGate(func(g *GateRecord) { g.MeetingID = "other" }) }, ErrInvalidRequest},
		"no locator": {stageSubject, func(e *env) {
			g := e.gate(1)
			e.deleteDoc(LocatorKey(g.Account, g.Mode, g.RoomName))
		}, ErrRoomIncomplete},
		"too many epochs": {stageSubject, func(e *env) {
			room := e.room()
			room.CurrentEpoch = MaxEpochs + 1
			e.put(RoomKey(loc), &room)
		}, ErrInvalidRequest},
		"storage": {stageSubject, func(e *env) { e.db.fault = func(string, string) error { return errStorage } }, errStorage},
	} {
		e, _ := showOnStage(t)
		x, f := newSharedStream(t, e)
		tc.change(e)
		if err := x.StopPortrait(e.ctx, tc.sub); !errors.Is(err, tc.want) || len(f.cmds()) != 0 {
			t.Fatal(name, err, f.cmds())
		}
	}
}

// Through the real Daily client: refused, lost and missing streams cause no
// stop, and only the portrait is stopped.
func TestSendPictureThroughDaily(t *testing.T) {
	e, stream, script, _, room := startDailyStageStream(t)
	e.roomKind(RoomShow)
	e.consent("u1", c.ConsentYes, "words")
	x, err := NewSharedStream(e.svc, stream.out)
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

// showOnStage is a show with [u2, u1] on stage, connected and with their consent.
func showOnStage(t *testing.T) (*env, [2]string) {
	t.Helper()
	e, sessions, _ := twoConnected(t, withRoomKind(RoomShow))
	for _, uid := range []string{"u1", "u2"} {
		e.consent(uid, c.ConsentYes, "words")
	}
	e.setStage(stageChange(0, "u2", "u1"))
	return e, sessions
}

func (e *env) roomKind(k RoomKind) {
	b := e.svc.cf.products[product]
	b.Room = k
	e.svc.cf.products[product] = b
}

// sharedCalls are all calls that reach a provider.
var sharedCalls = map[string]func(*SharedStream, context.Context, c.Subject) error{
	"Start": func(x *SharedStream, ctx context.Context, sub c.Subject) error {
		_, err := x.Start(ctx, sub, verticalPlan())
		return err
	},
	"SendPicture": func(x *SharedStream, ctx context.Context, sub c.Subject) error {
		_, err := x.SendPicture(ctx, sub, verticalPlan(), "")
		return err
	},
	"StopPortrait": (*SharedStream).StopPortrait,
	"Stop":         (*SharedStream).Stop,
}

// What can be started can be stopped: every call is for a show's room, and for no other.
func TestSharedStreamIsForShows(t *testing.T) {
	for name, call := range sharedCalls {
		for _, kind := range []RoomKind{RoomShow, RoomGroup, RoomPrivateConversation} {
			e, _ := showOnStage(t)
			x, f := newSharedStream(t, e)
			e.roomKind(kind)
			if err := call(x, e.ctx, stageSubject); (err == nil) != (kind == RoomShow) || err != nil && (!errors.Is(err, ErrInvalidRequest) || len(f.cmds()) != 0) {
				t.Error(name, kind, err, f.cmds())
			}
		}
	}
}

func TestNewSharedStreamNeedsBoth(t *testing.T) {
	e := newEnv(t)
	for _, x := range []func() (*SharedStream, error){
		func() (*SharedStream, error) { return NewSharedStream(nil, &fakeStreamer{}) },
		func() (*SharedStream, error) { return NewSharedStream(e.svc, nil) },
	} {
		if x, err := x(); x != nil || !errors.Is(err, ErrInvalidConfig) {
			t.Fatal(x, err)
		}
	}
}

// Every process looks after the stream in the same way, whoever started it. Nothing ends
// it but Stop, not even a start again.
func TestSharedStream(t *testing.T) {
	e, sessions := showOnStage(t)
	a, f := newSharedStream(t, e)
	b, _ := newSharedStream(t, e)
	b.out = f
	start := func(x *SharedStream, plan StreamPlan) string {
		t.Helper()
		f.resetCmds()
		oa, err := x.Start(e.ctx, stageSubject, plan)
		if err != nil {
			t.Fatal(err)
		}
		return oa.Room
	}
	room := start(a, verticalPlan())
	if !slices.Equal(f.cmds(), []string{"start", "start-portrait"}) {
		t.Fatal(f.cmds())
	}

	// Somebody withdraws; either process takes them out of both feeds.
	e.consent("u1", c.ConsentWithdrawn, "words")
	for _, x := range []*SharedStream{a, b} {
		f.resetCmds()
		got, err := x.SendPicture(e.ctx, stageSubject, questionPlan(), "Why?")
		if err != nil || !slices.Equal(got.Shown, []string{"u2"}) || !slices.Equal(f.cmds(), []string{"update", "update-portrait"}) {
			t.Fatal(err, got, f.cmds())
		}
		if last := f.sent()[len(f.sent())-1]; last.Room != room || !slices.Equal(last.Layout.OnAir, []string{sessions[1]}) {
			t.Fatalf("%+v", last)
		}
		f.err = p.NewError(p.KindUnknownOutcome, "update", 0) // a lost picture does not end it
		if _, err := x.SendPicture(e.ctx, stageSubject, verticalPlan(), ""); !errors.Is(err, ErrFeedNotSent) || !f.active[room] {
			t.Fatal(err)
		}
		f.err = nil
	}

	// A start ends nothing of the earlier stream, not even a portrait that the new one
	// does not have.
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
	if err := b.Stop(e.ctx, stageSubject); err != nil || !slices.Equal(f.stopped(), []string{room}) || f.active[room] {
		t.Fatal(err, f.stopped())
	}
	start(b, verticalPlan())
	// A failed stop is answered, and owed by nobody: the caller repeats it.
	f.stopErr = map[string]error{room: p.NewError(p.KindUnavailable, "stop", 503)}
	if err := a.Stop(e.ctx, stageSubject); !errors.Is(err, ErrStreamNotCleared) {
		t.Fatal(err)
	}
	f.stopErr = nil
	if err := a.Stop(e.ctx, stageSubject); err != nil {
		t.Fatal(err)
	}
}

// Nobody has entered the room yet: there is nothing to stop. A room that somebody has
// entered, with a record missing, proves nothing.
func TestSharedStreamBeforeAnybodyEntered(t *testing.T) {
	e, _ := showOnStage(t)
	x, f := newSharedStream(t, e)
	nobody := stageSubject
	nobody.MeetingID = "m_other1"
	for name, stop := range map[string]func(context.Context, c.Subject) error{"Stop": x.Stop, "StopPortrait": x.StopPortrait} {
		if err := stop(e.ctx, nobody); err != nil || len(f.cmds()) != 0 {
			t.Fatal(name, err, f.cmds())
		}
	}
	if _, err := x.Start(e.ctx, nobody, verticalPlan()); !errors.Is(err, c.ErrNoRoom) || len(f.cmds()) != 0 {
		t.Fatal(err, f.cmds())
	}
	for name, key := range map[string]func(GateRecord) *record.Key{
		"gate":    func(GateRecord) *record.Key { return EpochKey(loc, 1) },
		"locator": func(g GateRecord) *record.Key { return LocatorKey(g.Account, g.Mode, g.RoomName) },
	} {
		e, _ := showOnStage(t)
		x, f := newSharedStream(t, e)
		e.deleteDoc(key(e.gate(1)))
		for _, stop := range []func(context.Context, c.Subject) error{x.Stop, x.StopPortrait} {
			if err := stop(e.ctx, stageSubject); !errors.Is(err, ErrRoomIncomplete) || !errors.Is(err, c.ErrNoRoom) || len(f.cmds()) != 0 {
				t.Fatal(name, err, f.cmds())
			}
		}
	}
}

// slowRollback is storage as Firestore is: a transaction whose time is over still takes a
// time of its own to end.
type slowRollback struct {
	dal.DB
	hang bool
}

func (d *slowRollback) RunReadonlyTransaction(ctx context.Context, f dal.ROTxWorker, o ...dal.TransactionOption) error {
	if d.hang {
		<-ctx.Done()
		time.Sleep(5 * time.Second)
		return ctx.Err()
	}
	return d.DB.RunReadonlyTransaction(ctx, f, o...)
}

// Every call answers when its context ends, whatever hangs, and another meeting is not
// held up meanwhile.
func TestSharedStreamCallsEndWithTheirContext(t *testing.T) {
	calls := map[string]func(*SharedStream, context.Context, c.Subject) error{
		"Start": func(x *SharedStream, ctx context.Context, sub c.Subject) error {
			_, err := x.Start(ctx, sub, verticalPlan())
			return err
		},
		"SendPicture": func(x *SharedStream, ctx context.Context, sub c.Subject) error {
			sent, err := x.SendPicture(ctx, sub, verticalPlan(), "")
			if err != nil && (sent.Shown != nil || sent.Landscape != (StreamFeed{})) {
				t.Errorf("a picture that was not sent: %+v", sent)
			}
			if sent.Unread != (err != nil && !errors.Is(err, c.ErrNoRoom)) {
				t.Errorf("unread: %t", sent.Unread)
			}
			return err
		},
		"StopPortrait": (*SharedStream).StopPortrait,
		"Stop":         (*SharedStream).Stop,
	}
	for name, call := range calls {
		t.Run(name, func(t *testing.T) {
			e, _ := showOnStage(t)
			synctest.Test(t, func(t *testing.T) {
				x, _ := newSharedStream(t, e)
				db := &slowRollback{DB: e.db, hang: true}
				ctx, cancel := context.WithTimeout(facade.WithSneatDB(e.ctx, db), 2*time.Second)
				defer cancel()
				begin, hung := time.Now(), make(chan error, 1)
				go func() { hung <- call(x, ctx, stageSubject) }()
				synctest.Wait()
				if err := call(x, e.ctx, c.Subject{Product: stageSubject.Product, SpaceID: stageSubject.SpaceID, MeetingID: "m_other1"}); err != nil && !errors.Is(err, c.ErrNoRoom) || time.Since(begin) != 0 {
					t.Fatal("another meeting", err, time.Since(begin))
				}
				if err := <-hung; !errors.Is(err, context.DeadlineExceeded) || time.Since(begin) != 2*time.Second {
					t.Fatal(err, time.Since(begin))
				}
				time.Sleep(time.Minute)
				synctest.Wait()
				x.settle(t)
			})
		})
	}
}

// A stop that nobody waits for any more would stop a stream that starts meanwhile, so the
// next start of the meeting waits for all of them. Another meeting's does not.
func TestSharedStreamStartWaitsForStops(t *testing.T) {
	for name, slow := range map[string][2]time.Duration{"the stop ends last": {9 * time.Second, 4 * time.Second}, "the portrait's stop ends last": {4 * time.Second, 9 * time.Second}} {
		t.Run(name, func(t *testing.T) {
			e, _ := showOnStage(t)
			synctest.Test(t, func(t *testing.T) {
				x, f := newSharedStream(t, e)
				x.out = slowStopper{fakeStreamer: f, stop: slow[0], portrait: slow[1]}
				over, cancel := context.WithCancel(e.ctx)
				time.AfterFunc(time.Second, cancel)
				begin := time.Now()
				both := make(chan error, 2)
				go func() { both <- x.Stop(over, stageSubject) }()
				go func() { both <- x.StopPortrait(over, stageSubject) }()
				if err := errors.Join(<-both, <-both); !errors.Is(err, context.Canceled) {
					t.Fatal(err)
				}
				short, cancel := context.WithTimeout(e.ctx, 2*time.Second)
				defer cancel()
				if _, err := x.Start(short, stageSubject, verticalPlan()); !errors.Is(err, context.DeadlineExceeded) || errors.Is(err, c.ErrNoRoom) || time.Since(begin) != 3*time.Second {
					t.Fatal(err, time.Since(begin))
				}
				if slices.Contains(f.cmds(), "start") {
					t.Fatal("started")
				}
				if _, err := x.Start(e.ctx, stageSubject, verticalPlan()); err != nil || time.Since(begin) != 9*time.Second {
					t.Fatal(err, time.Since(begin))
				}
				if got := f.cmds(); !slices.Equal(got[len(got)-2:], []string{"start", "start-portrait"}) || len(got) != 4 {
					t.Fatal(got)
				}
				x.settle(t)
			})
		})
	}
}

// So does a start that nobody waits for any more.
func TestSharedStreamStartWaitsForAnEarlierStart(t *testing.T) {
	e, _ := showOnStage(t)
	synctest.Test(t, func(t *testing.T) {
		x, f := newSharedStream(t, e)
		f.onStart = func() { f.onStart = nil; time.Sleep(3 * time.Second) }
		over, cancel := context.WithTimeout(e.ctx, time.Second)
		defer cancel()
		begin := time.Now()
		if _, err := x.Start(over, stageSubject, verticalPlan()); !errors.Is(err, context.DeadlineExceeded) || time.Since(begin) != time.Second {
			t.Fatal(err, time.Since(begin))
		}
		if _, err := x.Start(e.ctx, stageSubject, verticalPlan()); err != nil || time.Since(begin) != 3*time.Second {
			t.Fatal(err, time.Since(begin))
		}
		x.settle(t)
	})
}

// Two starts wait for the same stop: the second one waits for the first one too, and so it
// does for a stop that comes in between.
func TestSharedStreamStartsOneAfterAnother(t *testing.T) {
	e, _ := showOnStage(t)
	synctest.Test(t, func(t *testing.T) {
		x, f := newSharedStream(t, e)
		x.out = slowStopper{fakeStreamer: f, stop: 4 * time.Second}
		f.onStart = func() { time.Sleep(time.Second) }
		over, cancel := context.WithTimeout(e.ctx, time.Second)
		defer cancel()
		if err := x.Stop(over, stageSubject); !errors.Is(err, context.DeadlineExceeded) {
			t.Fatal(err)
		}
		both := make(chan error, 2)
		for range 2 {
			go func() {
				_, err := x.Start(e.ctx, stageSubject, verticalPlan())
				both <- err
			}()
		}
		if err := errors.Join(<-both, <-both); err != nil {
			t.Fatal(err)
		}
		if want := []string{"stop", "start", "start-portrait", "start", "start-portrait"}; f.maxIn != 1 || !slices.Equal(f.cmds(), want) {
			t.Fatal(f.maxIn, f.cmds())
		}
		x.settle(t)
	})
}

// A picture waits for nobody, and nobody waits for one: its read that is still going on
// has no effect.
func TestSharedStreamPicturesWaitForNobody(t *testing.T) {
	e, _ := showOnStage(t)
	synctest.Test(t, func(t *testing.T) {
		x, f := newSharedStream(t, e)
		x.out = slowStopper{fakeStreamer: f, stop: 4 * time.Second}
		over, cancel := context.WithTimeout(e.ctx, time.Second)
		defer cancel()
		begin := time.Now()
		if err := x.Stop(over, stageSubject); !errors.Is(err, context.DeadlineExceeded) {
			t.Fatal(err)
		}
		if _, err := x.SendPicture(e.ctx, stageSubject, verticalPlan(), ""); err != nil || time.Since(begin) != time.Second {
			t.Fatal("waited for a stop", err, time.Since(begin))
		}
		x.settle(t)
		begin = time.Now()
		slow, cancel := context.WithTimeout(facade.WithSneatDB(e.ctx, &slowRollback{DB: e.db, hang: true}), time.Second)
		defer cancel()
		if _, err := x.SendPicture(slow, stageSubject, verticalPlan(), ""); !errors.Is(err, context.DeadlineExceeded) {
			t.Fatal(err)
		}
		if _, err := x.Start(e.ctx, stageSubject, verticalPlan()); err != nil || time.Since(begin) != time.Second {
			t.Fatal("waited for a picture", err, time.Since(begin))
		}
		time.Sleep(time.Minute)
	})
}

// slowStopper takes its time for a stop, whatever became of the request.
type slowStopper struct {
	*fakeStreamer
	stop, portrait time.Duration
}

func (f slowStopper) StopStream(ctx context.Context, room string) error {
	time.Sleep(f.stop)
	return f.fakeStreamer.StopStream(ctx, room)
}

func (f slowStopper) StopOrientation(ctx context.Context, room string, o p.StreamOrientation) error {
	time.Sleep(f.portrait)
	return f.fakeStreamer.StopOrientation(ctx, room, o)
}

func TestSharedStreamSurvivesAPanic(t *testing.T) {
	e, _ := showOnStage(t)
	x, f := newSharedStream(t, e)
	f.onStart = func() { panic("synthetic") }
	if _, err := x.Start(e.ctx, stageSubject, verticalPlan()); !errors.Is(err, errCallPanicked) {
		t.Fatal(err)
	}
	x.settle(t)
}
