package room4meetingus

// Delayed viewer-receive retries (founder ruling 2026-11-20, in place of
// always-on CPU). On a host without CPU between requests (Cloud Run with CPU
// throttling) a failed sync's in-memory backoff never fires; instead the
// worker enqueues a delayed task (RetryDelay, 3 s) through the ReceiveRetry
// port, and RunReceiveRetry, on whichever instance the task lands, re-runs
// the room's sync. The task carries everything the eject decision needs, so
// no instance relies on another's memory and nothing is stored.

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/sneat-co/sneat-go-core/coretypes"
	"github.com/strongo/delaying"
	"github.com/strongo/logus"

	c "github.com/sneat-co/meetingus/backend/contract4meetingus"
	p "github.com/sneat-co/meetingus/backend/provider4meetingus"
)

// ReceiveRetryTask is the whole payload of one delayed viewer-receive
// retry. It is not signed: the host's task endpoint must accept only its
// own delayed tasks (Cloud Tasks only, never a client request), and the
// payload must come only from a ViewerReceiveWorker or RunReceiveRetry.
type ReceiveRetryTask struct {
	Product   coretypes.ExtID   `json:"product"`
	SpaceID   coretypes.SpaceID `json:"space"`
	MeetingID string            `json:"meeting"`
	// Room is the provider room of the failed sync ("" when it was not known).
	Room string `json:"room,omitempty"`
	// Viewers are the provider session ids of the view-only viewers to eject
	// if the narrowing keeps failing: the last viewer sessions seen
	// (replaced by every attempt whose presence read and gate re-read both
	// answered with at least one viewer; kept as carried otherwise, including
	// when presence answered with no viewer).
	Viewers []string `json:"viewers,omitempty"`
	// Attempt numbers the task in its chain, from 1 (at most
	// ViewerReceiveLimits.MaxRetryAttempts).
	Attempt int `json:"attempt"`
	// FirstFailure is the first failure of the run counting toward the
	// fail-closed eject (EjectAfter is measured from it on every instance);
	// zero when the failure did not count (a widening, or rate-limited
	// without a known narrowing).
	FirstFailure time.Time `json:"firstFailure,omitzero"`
	// Entitled is ViewerReceive.Entitled of the failed sync: the people
	// viewers should receive (null when the entitlement could not be read;
	// [] when nobody). A later attempt that finds someone gone from it (a
	// stage write, or a turn ending with no write) treats the failure as a
	// narrowing and carries on with the new list.
	Entitled []string `json:"entitled"`
	// Widening: the failed update was known to only widen what viewers
	// receive, so a failure does not count (as in the worker) until the
	// target narrows or becomes unknown.
	Widening bool `json:"widening,omitempty"`
}

// Subject is the room the task is for.
func (t ReceiveRetryTask) Subject() c.Subject {
	return c.Subject{Product: t.Product, SpaceID: t.SpaceID, MeetingID: t.MeetingID}
}

// key identifies the task for duplicate deliveries.
func (t ReceiveRetryTask) key() string {
	b, _ := json.Marshal(t) // plain fields only: cannot fail
	return string(b)
}

// ReceiveRetry is the port through which a ViewerReceiveWorker asks the host
// to run ViewerReceiveWorker.RunReceiveRetry(task) after delay. Delivery is
// at least once; the handler is idempotent. An error means nothing was
// enqueued (the worker logs it; RunDue on Tick stays the backstop).
type ReceiveRetry interface {
	RetryReceive(ctx context.Context, task ReceiveRetryTask, delay time.Duration) error
}

// failureCounts is the one rule for whether a failed sync counts toward the
// fail-closed eject (worker and retry task alike): a known narrowing always
// does; an update whose effect is unknown does unless the provider is only
// rate-limiting (otherwise every instance under provider pressure would
// eject every viewer).
func failureCounts(narrowing, unknown bool, err error) bool {
	return narrowing || unknown && p.KindOf(err) != p.KindRateLimited
}

// newViewer reports whether now holds a session that was not in before.
func newViewer(before, now []string) bool {
	for _, v := range now {
		if !slices.Contains(before, v) {
			return true
		}
	}
	return false
}

func (w *ViewerReceiveWorker) enqueueRetry(ctx context.Context, task ReceiveRetryTask) {
	if err := w.retry.RetryReceive(ctx, task, w.l.RetryDelay); err != nil {
		logus.Errorf(ctx, "meetingus viewer receive: retry task not enqueued (Tick retries): session=%s attempt=%d: %v", task.MeetingID, task.Attempt, err)
	}
}

// claim records that this instance runs task; false: it already did (a
// duplicate delivery). Entries older than a whole chain are dropped.
func (w *ViewerReceiveWorker) claim(task ReceiveRetryTask, now time.Time) bool {
	w.mu.Lock()
	defer w.mu.Unlock()
	horizon := now.Add(-w.l.EjectAfter - w.l.RetryDelay*time.Duration(w.l.MaxRetryAttempts+1))
	for k, at := range w.handled {
		if at.Before(horizon) {
			delete(w.handled, k)
		}
	}
	k := task.key()
	if _, seen := w.handled[k]; seen {
		return false
	}
	w.handled[k] = now
	return true
}

func (w *ViewerReceiveWorker) unclaim(task ReceiveRetryTask) {
	w.mu.Lock()
	defer w.mu.Unlock()
	delete(w.handled, task.key())
}

// RunReceiveRetry is the handler of a delayed ReceiveRetryTask, on any
// instance. It is idempotent: a duplicate delivery to the same instance is
// a no-op, and its sync is a full-state set and its eject tolerates gone
// sessions, so a duplicate elsewhere changes nothing more. In order:
//   - a task for a room this service does not keep in step, or out of
//     range, is dropped with an ERROR;
//   - the entitlement is read: a closed or absent room ends the chain; a
//     target other than the task's (newer state) ends it without syncing;
//   - the room's sync runs; success ends the chain;
//   - on failure (an unreadable entitlement included: storage down), once
//     the failure counts and EjectAfter has passed since the task's
//     FirstFailure, the affected viewer sessions are ejected: the task's,
//     narrowed to those still present when presence answered. Only view-only
//     viewer sessions are ever in a task (viewerSessions; a view-only
//     session never becomes a sender, UpdateReceive keeps it view-only), so
//     the host and on-air speakers are never ejected. A Daily eject needs no
//     storage, so it is sent with storage down too, and nothing is recorded;
//   - otherwise the next attempt is enqueued RetryDelay out; the last
//     attempt logs an ERROR instead.
//
// A nil error means the task is done; an error (the next attempt could not
// be enqueued) asks the host to run this task again.
func (w *ViewerReceiveWorker) RunReceiveRetry(ctx context.Context, task ReceiveRetryTask) error {
	sub := task.Subject()
	if !w.s.admitsViewers(sub) || task.Attempt < 1 || task.Attempt > w.l.MaxRetryAttempts {
		logus.Errorf(ctx, "meetingus viewer receive: retry task dropped (not a viewer room, or attempt out of range): session=%s attempt=%d", task.MeetingID, task.Attempt)
		return nil
	}
	now := w.s.now()
	if !w.claim(task, now) {
		return nil
	}
	err := w.runReceiveRetry(ctx, sub, task, now)
	if err != nil {
		w.unclaim(task) // the host runs it again: that run is not a duplicate
	}
	return err
}

func (w *ViewerReceiveWorker) runReceiveRetry(ctx context.Context, sub c.Subject, task ReceiveRetryTask, now time.Time) error {
	sctx, cancel := context.WithTimeout(ctx, w.l.SyncTimeout)
	res, err := w.s.syncViewerReceive(sctx, sub, nil)
	cancel()
	if err == nil {
		return nil // in step, or nothing to keep in step (a closed room)
	}
	if res.Room != "" && task.Room != "" && res.Room != task.Room {
		return nil // a new epoch: its viewers entered with tokens of its own stage
	}
	next := task
	next.Attempt++
	if res.Room != "" {
		next.Room = res.Room
	}
	if len(res.Viewers) > 0 { // presence and the gate re-read answered: the view-only viewers now present
		next.Viewers = res.Viewers
	}
	narrowed := false
	if res.Entitled != nil {
		// the target moved (a write, or time: a turn ended): carry on with
		// the new one; someone gone from it is a narrowing
		narrowed = task.Entitled != nil && newViewer(res.Entitled, task.Entitled)
		next.Entitled = res.Entitled
	}
	next.Widening = task.Widening && !narrowed && res.Entitled != nil
	counts := !task.FirstFailure.IsZero() || failureCounts(narrowed, !next.Widening, err)
	if counts && next.FirstFailure.IsZero() {
		next.FirstFailure = now
	}
	if counts && now.Sub(next.FirstFailure) >= w.l.EjectAfter && len(next.Viewers) == 0 {
		logus.Errorf(ctx, "meetingus viewer receive: narrowing kept failing for %s and no viewer session is known to eject (retry task): session=%s attempt=%d kind=%s",
			w.l.EjectAfter, task.MeetingID, task.Attempt, p.KindOf(err))
	}
	if counts && now.Sub(next.FirstFailure) >= w.l.EjectAfter && len(next.Viewers) > 0 && next.Room != "" {
		ectx, cancel := context.WithTimeout(ctx, w.l.SyncTimeout)
		eerr := w.eject(ectx, next.Room, next.Viewers)
		cancel()
		if eerr == nil {
			logus.Errorf(ctx, "meetingus viewer receive: narrowing kept failing for %s; viewers ejected by retry task (fail closed): session=%s viewers=%d attempt=%d kind=%s",
				w.l.EjectAfter, task.MeetingID, len(next.Viewers), task.Attempt, p.KindOf(err))
			return nil
		}
		logus.Errorf(ctx, "meetingus viewer receive: retry task could not eject viewers: session=%s viewers=%d attempt=%d kind=%s",
			task.MeetingID, len(next.Viewers), task.Attempt, p.KindOf(eerr))
	}
	if next.Attempt > w.l.MaxRetryAttempts {
		logus.Errorf(ctx, "meetingus viewer receive: retry tasks gave up after %d attempts (Tick's RunDue retries): session=%s kind=%s",
			task.Attempt, task.MeetingID, p.KindOf(err))
		return nil
	}
	if w.retry == nil { // RunReceiveRetry called on a worker whose room has no WithReceiveRetry port
		logus.Errorf(ctx, "meetingus viewer receive: next retry task not enqueued (no ReceiveRetry port; Tick's RunDue retries): session=%s attempt=%d", task.MeetingID, task.Attempt)
		return nil
	}
	return w.retry.RetryReceive(ctx, next, w.l.RetryDelay)
}

// ReceiveRetryTaskKey is the stable delayed-function key of the viewer
// receive retry (DelayedReceiveRetry.Register).
const ReceiveRetryTaskKey = "meetingus-receive-retry"

var (
	errRetryNotRegistered = errors.New("room4meetingus: the receive retry task is not registered with the host")
	errRetryNoWorker      = errors.New("room4meetingus: no viewer receive worker runs receive retry tasks")
)

// DelayedReceiveRetry is the ReceiveRetry port backed by the host's delayed
// tasks (github.com/strongo/delaying). Pass it to the room with
// WithReceiveRetry; meetingusext registers its handler under
// ReceiveRetryTaskKey, and NewViewerReceiveWorker binds the worker that runs
// the tasks. The delaying library has no task-name de-duplication:
// idempotency comes from RunReceiveRetry.
type DelayedReceiveRetry struct {
	queue   string
	mu      sync.Mutex
	delayer delaying.Delayer
	worker  *ViewerReceiveWorker
	context func(context.Context) context.Context
}

var _ ReceiveRetry = (*DelayedReceiveRetry)(nil)

// NewDelayedReceiveRetry enqueues on the host's delayed-task queue (required).
func NewDelayedReceiveRetry(queue string) (*DelayedReceiveRetry, error) {
	if strings.TrimSpace(queue) == "" {
		return nil, ErrInvalidConfig
	}
	return &DelayedReceiveRetry{queue: queue}, nil
}

// Register registers the task handler with the host's delayed-function
// registry (extension.RegistrationArgs.MustRegisterDelayFunc) under
// ReceiveRetryTaskKey. Call it once.
func (d *DelayedReceiveRetry) Register(mustRegister func(key string, fn any) delaying.Delayer) {
	dl := mustRegister(ReceiveRetryTaskKey, d.run)
	d.mu.Lock()
	defer d.mu.Unlock()
	d.delayer = dl
}

func (d *DelayedReceiveRetry) bind(w *ViewerReceiveWorker) {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.worker = w
}

// SetContext sets how a task's context is prepared before it runs (for
// example the host's database selection); nil runs it as delivered.
func (d *DelayedReceiveRetry) SetContext(fn func(context.Context) context.Context) {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.context = fn
}

// RetryReceive implements ReceiveRetry: one task, the payload as JSON.
func (d *DelayedReceiveRetry) RetryReceive(ctx context.Context, task ReceiveRetryTask, delay time.Duration) error {
	d.mu.Lock()
	dl := d.delayer
	d.mu.Unlock()
	if dl == nil {
		return errRetryNotRegistered
	}
	return dl.EnqueueWork(ctx, delaying.With(d.queue, ReceiveRetryTaskKey, max(delay, 0)), task.key())
}

// run is the registered delayed function.
func (d *DelayedReceiveRetry) run(ctx context.Context, payload string) error {
	var task ReceiveRetryTask
	if err := json.Unmarshal([]byte(payload), &task); err != nil {
		logus.Errorf(ctx, "meetingus viewer receive: malformed retry task dropped: %v", err)
		return nil
	}
	d.mu.Lock()
	w, prepare := d.worker, d.context
	d.mu.Unlock()
	if w == nil {
		return errRetryNoWorker
	}
	if prepare != nil {
		ctx = prepare(ctx)
	}
	return w.RunReceiveRetry(ctx, task)
}
