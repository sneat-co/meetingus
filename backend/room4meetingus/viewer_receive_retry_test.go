package room4meetingus

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/strongo/delaying"

	c "github.com/sneat-co/meetingus/backend/contract4meetingus"
	p "github.com/sneat-co/meetingus/backend/provider4meetingus"
)

// retryRec is a ReceiveRetry that records every task and its delay.
type retryRec struct {
	mu     sync.Mutex
	tasks  []ReceiveRetryTask
	delays []time.Duration
	err    error
}

func (r *retryRec) RetryReceive(_ context.Context, t ReceiveRetryTask, d time.Duration) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.err != nil {
		return r.err
	}
	r.tasks, r.delays = append(r.tasks, t), append(r.delays, d)
	return nil
}

func (r *retryRec) all() []ReceiveRetryTask {
	r.mu.Lock()
	defer r.mu.Unlock()
	return slices.Clone(r.tasks)
}

func (r *retryRec) last(t *testing.T) ReceiveRetryTask {
	t.Helper()
	all := r.all()
	if len(all) == 0 {
		t.Fatal("no retry task enqueued")
	}
	return all[len(all)-1]
}

func (e *env) ejected() [][]string {
	e.tr.ejectMu.Lock()
	defer e.tr.ejectMu.Unlock()
	return slices.Clone(e.tr.ejectIDs)
}

// retryEnv is a show room with the host on air and a viewer receiving them,
// confirmed by a worker whose room enqueues into rec; then the host goes off
// stage (a narrowing) with every receive update failing.
type retryEnv struct {
	*env
	rec    *retryRec
	w      *ViewerReceiveWorker
	viewer string
	limits ViewerReceiveLimits
}

func newRetryEnv(t *testing.T) *retryEnv {
	t.Helper()
	rec := &retryRec{}
	e := newEnvWith(t, nil, withRoomKind(RoomShow), withKinds(viewerKinds()...), WithReceiveRetry(rec))
	e.clk.Set(tStart)
	e.admitAs(hostID, c.KindHost, 1)
	v := e.admitAs(viewerID, c.KindViewer, 2)
	e.yes(hostID)
	l := ViewerReceiveLimits{Settle: time.Second}
	w := newWorker(t, e, l)
	st := e.setStage(stageChange(0, hostID))
	w.Hint(e.ctx, stageSubject)
	w.runDue(e.ctx)
	wantReceives(t, e.receives(v, hostID), true)
	e.clk.Add(2 * time.Second)
	e.setStage(stageChange(st.Rev)) // the host goes off: narrowing
	failReceive(e)
	return &retryEnv{env: e, rec: rec, w: w, viewer: v, limits: l}
}

func failReceive(e *env) {
	e.tr.receiveErr.Store(p.NewError(p.KindUnknownOutcome, "update_receive", 0))
}

// entitled is the current ViewerReceive.Entitled.
func (e *env) entitled() []string {
	e.t.Helper()
	t, _, err := e.svc.receiveTarget(e.ctx, loc)
	if err != nil {
		e.t.Fatal(err)
	}
	return t.sortedEntitled()
}

// The worker's failed sync enqueues one task 3 s out with the exact payload,
// and only once while the target and the viewers stay the same.
func TestReceiveRetryEnqueuedOnFailedSend(t *testing.T) {
	e := newRetryEnv(t)
	failedAt := e.clk.Now()
	e.w.Hint(e.ctx, stageSubject)
	e.w.runDue(e.ctx)
	want := ReceiveRetryTask{Product: product, SpaceID: space, MeetingID: meetingID, Room: e.gate(1).RoomName,
		Viewers: []string{e.viewer}, Attempt: 1, FirstFailure: failedAt, Entitled: e.entitled()}
	if got := e.rec.all(); len(got) != 1 || !jsonEqual(got[0], want) || e.rec.delays[0] != 3*time.Second {
		t.Fatalf("got %+v %v, want %+v", got, e.rec.delays, want)
	}
	e.clk.Add(time.Second)
	e.w.runDue(e.ctx) // the same streak, target and viewers: no second task
	if len(e.rec.all()) != 1 {
		t.Fatal("enqueued again for the same target")
	}
	// the payload survives the host's queue (JSON)
	var back ReceiveRetryTask
	if err := json.Unmarshal([]byte(want.key()), &back); err != nil || !jsonEqual(back, want) || back.Subject() != stageSubject {
		t.Fatal(back, err)
	}
}

func jsonEqual(a, b ReceiveRetryTask) bool { return a.key() == b.key() }

// Another instance (no shared memory) ejects at FirstFailure + EjectAfter,
// not before, and keeps the chain going until then.
func TestReceiveRetryCrossInstanceEjectAt10s(t *testing.T) {
	e := newRetryEnv(t)
	e.w.Hint(e.ctx, stageSubject)
	e.w.runDue(e.ctx)
	task := e.rec.last(t)
	other := newWorker(t, e.env, e.limits) // a fresh instance
	e.clk.Set(task.FirstFailure.Add(9 * time.Second))
	if err := other.RunReceiveRetry(e.ctx, task); err != nil {
		t.Fatal(err)
	}
	next := e.rec.last(t)
	if len(e.ejected()) != 0 || next.Attempt != 2 || !next.FirstFailure.Equal(task.FirstFailure) || !slices.Equal(next.Viewers, task.Viewers) {
		t.Fatalf("early eject or bad next task: %v %+v", e.ejected(), next)
	}
	e.clk.Set(task.FirstFailure.Add(10 * time.Second))
	before := len(e.rec.all())
	if err := newWorker(t, e.env, e.limits).RunReceiveRetry(e.ctx, next); err != nil {
		t.Fatal(err)
	}
	if got := e.ejected(); len(got) != 1 || !slices.Equal(got[0], []string{e.viewer}) || len(e.rec.all()) != before ||
		!strings.Contains(logs.all(), "viewers ejected by retry task (fail closed)") {
		t.Fatalf("not ejected at 10 s: %v", got)
	}
}

// Running the same task twice equals running it once.
func TestReceiveRetryIdempotent(t *testing.T) {
	t.Run("failing", func(t *testing.T) {
		e := newRetryEnv(t)
		e.w.Hint(e.ctx, stageSubject)
		e.w.runDue(e.ctx)
		task := e.rec.last(t)
		e.clk.Set(task.FirstFailure.Add(10 * time.Second))
		for range 2 {
			if err := e.w.RunReceiveRetry(e.ctx, task); err != nil {
				t.Fatal(err)
			}
		}
		if len(e.ejected()) != 1 || len(e.rec.all()) != 1 {
			t.Fatal("a duplicate delivery acted again", e.ejected(), e.rec.all())
		}
	})
	t.Run("succeeding", func(t *testing.T) {
		e := newRetryEnv(t)
		e.w.Hint(e.ctx, stageSubject)
		e.w.runDue(e.ctx)
		task := e.rec.last(t)
		clearErr(&e.tr.receiveErr)
		sends := e.tr.receives.Load()
		for range 2 {
			if err := e.w.RunReceiveRetry(e.ctx, task); err != nil {
				t.Fatal(err)
			}
		}
		if e.tr.receives.Load() != sends+1 || len(e.rec.all()) != 1 {
			t.Fatal("not once", e.tr.receives.Load()-sends)
		}
		wantReceives(t, e.receives(e.viewer, hostID), false)
	})
}

// A task whose target moved by a write carries on with the new target,
// keeps its first failure, and still ejects at EjectAfter.
func TestReceiveRetryTargetChangeCarriesOn(t *testing.T) {
	e := newRetryEnv(t)
	e.w.Hint(e.ctx, stageSubject)
	e.w.runDue(e.ctx)
	task := e.rec.last(t)
	e.setStage(stageChange(e.room().Stage.Rev, hostID)) // newer state: the host is back (a widening)
	sends := e.tr.receives.Load()
	e.clk.Set(task.FirstFailure.Add(3 * time.Second))
	if err := e.w.RunReceiveRetry(e.ctx, task); err != nil {
		t.Fatal(err)
	}
	next := e.rec.last(t)
	if e.tr.receives.Load() != sends+1 || next.Attempt != 2 || !next.FirstFailure.Equal(task.FirstFailure) ||
		!slices.Equal(next.Entitled, []string{hostID}) || len(e.ejected()) != 0 {
		t.Fatalf("chain did not carry on: %+v", next)
	}
	e.clk.Set(task.FirstFailure.Add(10 * time.Second))
	if err := e.w.RunReceiveRetry(e.ctx, next); err != nil || len(e.ejected()) != 1 {
		t.Fatal("not ejected at EjectAfter", err)
	}
}

// Review B1: a turn ends between attempts with NO stage write. The target
// narrows by time alone; the chain treats it as a narrowing, carries on and
// ejects the viewers (never the host or the speaker) at EjectAfter.
func TestReceiveRetryTurnEndNarrowsAndEjects(t *testing.T) {
	const callerID = "u_call01"
	rec := &retryRec{}
	e := newEnvWith(t, nil, withRoomKind(RoomShow), withKinds(viewerKinds()...), WithReceiveRetry(rec))
	e.clk.Set(tStart)
	host := e.admitAs(hostID, c.KindHost, 1)
	v := e.admitAs(viewerID, c.KindViewer, 2)
	e.yes(hostID)
	e.acceptTurn(callerID)
	caller := e.admitAs(callerID, c.KindSpeaker, 3)
	ends := e.room().Stage.Turn.EndsAt
	w := newWorker(t, e, ViewerReceiveLimits{Settle: time.Second})
	w.Hint(e.ctx, stageSubject)
	w.runDue(e.ctx)
	wantReceives(t, e.receives(v, hostID, callerID), true, true)
	failReceive(e)
	// what the worker enqueues when a resend of the same list fails (known
	// not to narrow, so not counted yet)
	task := ReceiveRetryTask{Product: product, SpaceID: space, MeetingID: meetingID, Room: e.gate(1).RoomName,
		Viewers: []string{v}, Attempt: 1, Entitled: e.entitled(), Widening: true}
	if !slices.Equal(task.Entitled, []string{callerID, hostID}) {
		t.Fatalf("%+v", task)
	}
	revs := e.room().Stage.Rev
	e.clk.Set(ends) // the turn ends: no write, no hint
	turnEnd := e.clk.Now()
	for task.FirstFailure.IsZero() || e.clk.Now().Before(task.FirstFailure.Add(10*time.Second)) {
		if err := newWorker(t, e, ViewerReceiveLimits{Settle: time.Second}).RunReceiveRetry(e.ctx, task); err != nil {
			t.Fatal(err)
		}
		if len(e.ejected()) != 0 {
			t.Fatal("ejected before EjectAfter", e.clk.Now().Sub(turnEnd))
		}
		task = rec.last(t)
		e.clk.Add(3 * time.Second)
	}
	if !task.FirstFailure.Equal(turnEnd) || task.Widening || !slices.Equal(task.Entitled, []string{hostID}) {
		t.Fatalf("turn end not judged a narrowing: %+v", task)
	}
	if err := newWorker(t, e, ViewerReceiveLimits{Settle: time.Second}).RunReceiveRetry(e.ctx, task); err != nil {
		t.Fatal(err)
	}
	got := e.ejected()
	if len(got) != 1 || !slices.Equal(got[0], []string{v}) || slices.Contains(got[0], host) || slices.Contains(got[0], caller) || e.room().Stage.Rev != revs {
		t.Fatalf("ejected %v", got)
	}
}

// A chain that starts with no known viewer learns them from presence and
// ejects them (review N3).
func TestReceiveRetryLearnsViewers(t *testing.T) {
	e := newRetryEnv(t)
	task := ReceiveRetryTask{Product: product, SpaceID: space, MeetingID: meetingID, Attempt: 1, FirstFailure: e.clk.Now()}
	e.clk.Add(10 * time.Second)
	if err := e.w.RunReceiveRetry(e.ctx, task); err != nil {
		t.Fatal(err)
	}
	if got := e.ejected(); len(got) != 1 || !slices.Equal(got[0], []string{e.viewer}) {
		t.Fatal(got)
	}
}

// The last attempt that still fails logs an ERROR and ends the chain.
func TestReceiveRetryBoundedAttempts(t *testing.T) {
	e := newRetryEnv(t)
	e.tr.presenceErr.Store(p.NewError(p.KindUnavailable, "presence", 0))
	w := newWorker(t, e.env, ViewerReceiveLimits{Settle: time.Second, MaxRetryAttempts: 3})
	task := ReceiveRetryTask{Product: product, SpaceID: space, MeetingID: meetingID, Attempt: 1}
	for {
		if err := w.RunReceiveRetry(e.ctx, task); err != nil {
			t.Fatal(err)
		}
		e.clk.Add(3 * time.Second)
		all := e.rec.all()
		if len(all) == 0 || all[len(all)-1].Attempt == task.Attempt {
			break
		}
		task = all[len(all)-1]
	}
	if task.Attempt != 3 || len(e.rec.all()) != 2 || len(e.ejected()) != 0 ||
		!strings.Contains(logs.all(), "retry tasks gave up after 3 attempts") {
		t.Fatalf("attempt %d, %d tasks", task.Attempt, len(e.rec.all()))
	}
}

// Storage down at eject time: the Daily eject is still sent, from the
// task's viewer sessions, and nothing is written.
func TestReceiveRetryEjectsWithStorageDown(t *testing.T) {
	e := newRetryEnv(t)
	clearErr(&e.tr.receiveErr)
	e.db.fault = func(op, key string) error { return errors.New("storage down") }
	e.w.Hint(e.ctx, stageSubject)
	e.w.runDue(e.ctx) // the worker remembers the viewer; its sync cannot read
	task := e.rec.last(t)
	if task.Entitled != nil || !slices.Equal(task.Viewers, []string{e.viewer}) || task.FirstFailure.IsZero() {
		t.Fatalf("%+v", task)
	}
	writes := e.db.writtenJSON()
	e.clk.Set(task.FirstFailure.Add(10 * time.Second))
	if err := newWorker(t, e.env, e.limits).RunReceiveRetry(e.ctx, task); err != nil {
		t.Fatal(err)
	}
	if got := e.ejected(); len(got) != 1 || !slices.Equal(got[0], []string{e.viewer}) || e.db.writtenJSON() != writes {
		t.Fatalf("eject not sent with storage down: %v", got)
	}
}

// The host and on-air speakers are never ejected, by the worker or by a
// retry task: only view-only viewer sessions are.
func TestReceiveRetryNeverEjectsHostOrSpeakers(t *testing.T) {
	rec := &retryRec{}
	e := newEnvWith(t, nil, withRoomKind(RoomShow), withKinds(viewerKinds()...), WithReceiveRetry(rec))
	e.clk.Set(tStart)
	host := e.admitAs(hostID, c.KindHost, 1)
	speaker := e.admitAs(guestID, c.KindGuest, 2)
	v := e.admitAs(viewerID, c.KindViewer, 3)
	e.yes(hostID)
	e.yes(guestID)
	w := newWorker(t, e, ViewerReceiveLimits{Settle: time.Second})
	st := e.setStage(stageChange(0, hostID, guestID))
	w.Hint(e.ctx, stageSubject)
	w.runDue(e.ctx)
	e.clk.Add(2 * time.Second)
	e.setStage(stageChange(st.Rev, hostID)) // the speaker goes off: narrowing, the host stays on air
	failReceive(e)
	w.Hint(e.ctx, stageSubject)
	w.runDue(e.ctx)
	task := rec.last(t)
	if !slices.Equal(task.Viewers, []string{v}) {
		t.Fatalf("task viewers %v", task.Viewers)
	}
	e.clk.Set(task.FirstFailure.Add(10 * time.Second))
	if err := newWorker(t, e, ViewerReceiveLimits{Settle: time.Second}).RunReceiveRetry(e.ctx, task); err != nil {
		t.Fatal(err)
	}
	e.clk.Add(time.Second)
	for range 5 {
		w.runDue(e.ctx) // the worker's own eject
		e.clk.Add(5 * time.Second)
	}
	got := e.ejected()
	if len(got) < 2 {
		t.Fatalf("both paths should eject: %v", got)
	}
	for _, ids := range got {
		if slices.Contains(ids, host) || slices.Contains(ids, speaker) || !slices.Equal(ids, []string{v}) {
			t.Fatalf("ejected %v (host %s, speaker %s)", ids, host, speaker)
		}
	}
}

func TestReceiveRetryHandlerPaths(t *testing.T) {
	base := func(t *testing.T) (*retryEnv, ReceiveRetryTask) {
		e := newRetryEnv(t)
		e.w.Hint(e.ctx, stageSubject)
		e.w.runDue(e.ctx)
		return e, e.rec.last(t)
	}
	t.Run("invalid tasks are dropped", func(t *testing.T) {
		e, task := base(t)
		for _, bad := range []ReceiveRetryTask{{Product: "other", SpaceID: space, MeetingID: meetingID, Attempt: 1}, {Product: product, SpaceID: space, MeetingID: meetingID}, {Product: product, SpaceID: space, MeetingID: meetingID, Attempt: 11}} {
			if err := e.w.RunReceiveRetry(e.ctx, bad); err != nil {
				t.Fatal(err)
			}
		}
		if len(e.rec.all()) != 1 || !strings.Contains(logs.all(), "retry task dropped") {
			t.Fatal("not dropped")
		}
		_ = task
	})
	t.Run("a closed room ends the chain", func(t *testing.T) {
		e, task := base(t)
		e.clk.Set(e.gate(1).ClosesAt)
		if err := e.w.RunReceiveRetry(e.ctx, task); err != nil || len(e.rec.all()) != 1 {
			t.Fatal(err)
		}
	})
	t.Run("a new epoch ends the chain", func(t *testing.T) {
		e, task := base(t)
		task.Room, task.Entitled = "as-grpt-another", nil
		e.clk.Set(task.FirstFailure.Add(20 * time.Second))
		if err := e.w.RunReceiveRetry(e.ctx, task); err != nil || len(e.rec.all()) != 1 || len(e.ejected()) != 0 {
			t.Fatal(err)
		}
	})
	t.Run("the viewers present now are ejected (refreshed from presence)", func(t *testing.T) {
		e, task := base(t)
		task.Viewers = append(task.Viewers, "gone-session")
		e.clk.Set(task.FirstFailure.Add(10 * time.Second))
		if err := e.w.RunReceiveRetry(e.ctx, task); err != nil {
			t.Fatal(err)
		}
		if got := e.ejected(); len(got) != 1 || !slices.Equal(got[0], []string{e.viewer}) {
			t.Fatal(got)
		}
	})
	t.Run("no viewer known past EjectAfter: logged, the chain goes on", func(t *testing.T) {
		e, task := base(t)
		task.Viewers = nil
		e.db.fault = func(op, key string) error { return errors.New("storage down") }
		e.clk.Set(task.FirstFailure.Add(10 * time.Second))
		if err := e.w.RunReceiveRetry(e.ctx, task); err != nil {
			t.Fatal(err)
		}
		if len(e.ejected()) != 0 || e.rec.last(t).Attempt != 2 || !strings.Contains(logs.all(), "no viewer session is known to eject (retry task)") {
			t.Fatal("blind retry failure not logged, or ejected")
		}
	})
	t.Run("eject fails: the chain goes on", func(t *testing.T) {
		e, task := base(t)
		e.tr.ejectErr.Store(p.NewError(p.KindUnavailable, "eject", 0))
		e.clk.Set(task.FirstFailure.Add(10 * time.Second))
		if err := e.w.RunReceiveRetry(e.ctx, task); err != nil {
			t.Fatal(err)
		}
		if e.rec.last(t).Attempt != 2 || !strings.Contains(logs.all(), "retry task could not eject viewers") {
			t.Fatal("chain ended")
		}
	})
	t.Run("enqueue fails: the host runs the task again", func(t *testing.T) {
		e, task := base(t)
		e.rec.err = errors.New("queue down")
		if err := e.w.RunReceiveRetry(e.ctx, task); err == nil {
			t.Fatal("no error")
		}
		e.rec.err = nil
		if err := e.w.RunReceiveRetry(e.ctx, task); err != nil || e.rec.last(t).Attempt != 2 {
			t.Fatal("the redelivery was taken as a duplicate", err)
		}
	})
	t.Run("rate-limited, not counted: no first failure", func(t *testing.T) {
		e, task := base(t)
		e.tr.receiveErr.Store(p.NewError(p.KindRateLimited, "update_receive", 0))
		task.FirstFailure, task.Widening = time.Time{}, false
		if err := e.w.RunReceiveRetry(e.ctx, task); err != nil || !e.rec.last(t).FirstFailure.IsZero() {
			t.Fatal("a rate-limited failure counted")
		}
	})
	t.Run("widening for the same target does not count", func(t *testing.T) {
		e, task := base(t)
		task.FirstFailure, task.Widening = time.Time{}, true
		if err := e.w.RunReceiveRetry(e.ctx, task); err != nil || !e.rec.last(t).FirstFailure.IsZero() {
			t.Fatal("a widening failure counted")
		}
		task.Attempt = 2
		task.Entitled = []string{hostID, "u_gone"} // someone left the target: a narrowing
		e.clk.Add(time.Second)
		if err := e.w.RunReceiveRetry(e.ctx, task); err != nil || !e.rec.last(t).FirstFailure.Equal(e.clk.Now()) {
			t.Fatal("a narrowed target did not count")
		}
	})
	t.Run("duplicates are forgotten after a chain", func(t *testing.T) {
		e, task := base(t)
		clearErr(&e.tr.receiveErr)
		if err := e.w.RunReceiveRetry(e.ctx, task); err != nil {
			t.Fatal(err)
		}
		e.clk.Add(time.Hour)
		other := task
		other.Attempt = 2
		if err := e.w.RunReceiveRetry(e.ctx, other); err != nil {
			t.Fatal(err)
		}
		e.w.mu.Lock()
		n := len(e.w.handled)
		e.w.mu.Unlock()
		if n != 1 {
			t.Fatal("old claims kept", n)
		}
	})
}

// The worker arms one task per streak, target and viewer set; a widening
// failure arms one marked Widening; an enqueue failure is logged.
func TestReceiveRetryWorkerArming(t *testing.T) {
	t.Run("widening", func(t *testing.T) {
		rec := &retryRec{}
		e := newEnvWith(t, nil, withRoomKind(RoomShow), withKinds(viewerKinds()...), WithReceiveRetry(rec))
		e.clk.Set(tStart)
		e.admitAs(hostID, c.KindHost, 1)
		e.admitAs(viewerID, c.KindViewer, 2)
		e.yes(hostID)
		w := newWorker(t, e, ViewerReceiveLimits{Settle: time.Second})
		w.Hint(e.ctx, stageSubject)
		w.runDue(e.ctx) // confirms "nobody"
		e.clk.Add(2 * time.Second)
		e.setStage(stageChange(0, hostID))
		failReceive(e)
		w.mu.Lock()
		w.rooms[stageSubject].settleUntil = time.Time{}
		w.mu.Unlock()
		w.Hint(e.ctx, stageSubject)
		w.mu.Lock()
		w.rooms[stageSubject].settleUntil = time.Time{}
		w.mu.Unlock()
		w.runDue(e.ctx)
		if task := rec.last(t); !task.Widening || !task.FirstFailure.IsZero() {
			t.Fatalf("%+v", task)
		}
	})
	t.Run("a new viewer re-arms", func(t *testing.T) {
		e := newRetryEnv(t)
		e.w.Hint(e.ctx, stageSubject)
		e.w.runDue(e.ctx)
		e.admitAs("u_view02", c.KindViewer, 3)
		e.clk.Add(time.Second)
		e.w.runDue(e.ctx)
		if all := e.rec.all(); len(all) != 2 || len(all[1].Viewers) != 2 {
			t.Fatalf("%+v", all)
		}
	})
	t.Run("enqueue failure is logged", func(t *testing.T) {
		e := newRetryEnv(t)
		e.rec.err = errors.New("queue down")
		e.w.Hint(e.ctx, stageSubject)
		e.w.runDue(e.ctx)
		if !strings.Contains(logs.all(), "retry task not enqueued (Tick retries)") {
			t.Fatal("not logged")
		}
	})
	t.Run("limits", func(t *testing.T) {
		for _, l := range []ViewerReceiveLimits{{RetryDelay: -1}, {MaxRetryAttempts: -1}} {
			if _, err := l.withDefaults(); !errors.Is(err, ErrInvalidConfig) {
				t.Fatal(l)
			}
		}
		l, _ := ViewerReceiveLimits{}.withDefaults()
		if l.RetryDelay != 3*time.Second || l.MaxRetryAttempts != 10 {
			t.Fatalf("%+v", l)
		}
	})
}

// recDelayer is a delaying.Delayer that records EnqueueWork calls.
type recDelayer struct {
	params []delaying.Params
	args   [][]any
}

func (d *recDelayer) ID() string          { return "rec" }
func (d *recDelayer) Implementation() any { return d }
func (d *recDelayer) EnqueueWork(_ context.Context, p delaying.Params, args ...any) error {
	d.params, d.args = append(d.params, p), append(d.args, args)
	return nil
}
func (d *recDelayer) EnqueueWorkMulti(context.Context, delaying.Params, ...[]any) error { return nil }

func TestDelayedReceiveRetry(t *testing.T) {
	if _, err := NewDelayedReceiveRetry(" "); !errors.Is(err, ErrInvalidConfig) {
		t.Fatal(err)
	}
	d, err := NewDelayedReceiveRetry("q1")
	if err != nil {
		t.Fatal(err)
	}
	task := ReceiveRetryTask{Product: product, SpaceID: space, MeetingID: meetingID, Attempt: 1}
	if err := d.RetryReceive(t.Context(), task, time.Second); !errors.Is(err, errRetryNotRegistered) {
		t.Fatal(err)
	}
	var fn func(context.Context, string) error
	dl := &recDelayer{}
	d.Register(func(key string, f any) delaying.Delayer {
		if key != ReceiveRetryTaskKey {
			t.Fatal(key)
		}
		fn = f.(func(context.Context, string) error)
		return dl
	})
	if err := d.RetryReceive(t.Context(), task, 3*time.Second); err != nil {
		t.Fatal(err)
	}
	if pr := dl.params[0]; pr.Queue() != "q1" || pr.Path() != ReceiveRetryTaskKey || pr.Delay() != 3*time.Second || dl.args[0][0] != task.key() {
		t.Fatal(pr, dl.args)
	}
	if err := fn(t.Context(), "{"); err != nil || !strings.Contains(logs.all(), "malformed retry task dropped") {
		t.Fatal(err)
	}
	if err := fn(t.Context(), task.key()); !errors.Is(err, errRetryNoWorker) {
		t.Fatal(err)
	}
	// the worker built on a room with this port runs its tasks
	e := newEnvWith(t, nil, withRoomKind(RoomShow), withKinds(viewerKinds()...), WithReceiveRetry(d))
	if e.svc.ReceiveRetry() != d {
		t.Fatal("port not kept")
	}
	newWorker(t, e, ViewerReceiveLimits{})
	prepared := false
	d.SetContext(func(ctx context.Context) context.Context { prepared = true; return ctx })
	if err := fn(e.ctx, task.key()); err != nil || !prepared { // no room yet: done
		t.Fatal(err, prepared)
	}
}

// A worker without a ReceiveRetry port that is handed a task still runs it
// and ends the chain with an ERROR instead of dereferencing a nil port.
func TestReceiveRetryWithoutPort(t *testing.T) {
	e := newRetryEnv(t)
	e.tr.presenceErr.Store(p.NewError(p.KindUnavailable, "presence", 0))
	w := newWorker(t, e.env, ViewerReceiveLimits{Settle: time.Second})
	w.retry = nil
	task := ReceiveRetryTask{Product: product, SpaceID: space, MeetingID: meetingID, Attempt: 1}
	if err := w.RunReceiveRetry(e.ctx, task); err != nil {
		t.Fatal(err)
	}
	if len(e.rec.all()) != 0 || !strings.Contains(logs.all(), "next retry task not enqueued (no ReceiveRetry port") {
		t.Fatal("enqueued, or no ERROR logged")
	}
}
