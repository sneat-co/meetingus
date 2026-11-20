package feed4meetingus

import (
	"context"
	"errors"
	"strings"
	"sync"
	"time"

	"github.com/strongo/delaying"
	"github.com/strongo/logus"

	"github.com/sneat-co/meetingus/backend/room4meetingus"
)

// RetryTaskKey is the stable delayed-function key of the feed's retry task
// (DelayedRetry.Register).
const RetryTaskKey = "meetingus-feed-retry"

var (
	errRetryNotRegistered = errors.New("feed4meetingus: the feed retry task is not registered with the host")
	errRetryNotBound      = errors.New("feed4meetingus: no feed is bound to the retry task")
)

// DelayedRetry is the production room4meetingus.EventRetry: a delayed task
// on the host's queue (github.com/strongo/delaying) at notBefore whose
// handler runs the feed's Process(eventID). Pass it as ProviderFeed.Retry;
// New binds the feed's Process, and meetingusext registers the handler
// under RetryTaskKey.
//
// The EventRetry contract (R2-M3, R3-M1) with this binding:
//   - at least once: the handler returns Process's error, so the host runs
//     a failed task again rather than drop it; Process is idempotent;
//   - one task per RetryKey(eventID, notBefore): the delaying library has
//     no task names, so a repeat of a key still pending on this instance is
//     taken as success without enqueueing; a repeat elsewhere enqueues a
//     duplicate, which Process absorbs (its scheduledFor already records
//     the retry, so it schedules nothing more);
//   - an error means nothing was enqueued.
type DelayedRetry struct {
	queue   string
	mu      sync.Mutex
	delayer delaying.Delayer
	now     func() time.Time
	process func(context.Context, string) (EventState, error)
	context func(context.Context) context.Context
	pending map[string]time.Time // RetryKey -> notBefore of tasks enqueued here
}

var _ room4meetingus.EventRetry = (*DelayedRetry)(nil)

// NewDelayedRetry enqueues on the host's delayed-task queue (required).
func NewDelayedRetry(queue string) (*DelayedRetry, error) {
	if strings.TrimSpace(queue) == "" {
		return nil, ErrInvalidConfig
	}
	return &DelayedRetry{queue: queue, pending: map[string]time.Time{}}, nil
}

// Register registers the task handler with the host's delayed-function
// registry (extension.RegistrationArgs.MustRegisterDelayFunc) under
// RetryTaskKey. Call it once.
func (d *DelayedRetry) Register(mustRegister func(key string, fn any) delaying.Delayer) {
	dl := mustRegister(RetryTaskKey, d.run)
	d.mu.Lock()
	defer d.mu.Unlock()
	d.delayer = dl
}

// Bind sets what the task runs: Process of the feed, with the feed's clock
// for the delay. New binds every feed built with this port; a host whose
// Process needs a request-scoped context uses SetContext instead of
// rebinding.
func (d *DelayedRetry) Bind(now func() time.Time, process func(context.Context, string) (EventState, error)) {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.now, d.process = now, process
}

// SetContext sets how the task's context is prepared before Process runs
// (for example the host's database selection); nil runs it as delivered.
func (d *DelayedRetry) SetContext(fn func(context.Context) context.Context) {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.context = fn
}

// RetryEvent implements room4meetingus.EventRetry: one task, delayed until
// notBefore (at once when it is past), carrying the event id.
func (d *DelayedRetry) RetryEvent(ctx context.Context, eventID string, notBefore time.Time) error {
	d.mu.Lock()
	dl, nowFn := d.delayer, d.now
	if dl == nil || nowFn == nil {
		d.mu.Unlock()
		if dl == nil {
			return errRetryNotRegistered
		}
		return errRetryNotBound
	}
	now := nowFn()
	for k, at := range d.pending {
		if !at.After(now) {
			delete(d.pending, k)
		}
	}
	key := room4meetingus.RetryKey(eventID, notBefore)
	if _, dup := d.pending[key]; dup {
		d.mu.Unlock()
		return nil
	}
	d.pending[key] = notBefore // reserved; the enqueue (a network call) runs outside the lock
	d.mu.Unlock()
	if err := dl.EnqueueWork(ctx, delaying.With(d.queue, RetryTaskKey, max(notBefore.Sub(now), 0)), eventID); err != nil {
		d.mu.Lock()
		delete(d.pending, key)
		d.mu.Unlock()
		return err
	}
	return nil
}

// run is the registered delayed function. An unknown event is done (logged);
// any other error is returned so the host runs the task again.
func (d *DelayedRetry) run(ctx context.Context, eventID string) error {
	d.mu.Lock()
	process, prepare := d.process, d.context
	d.mu.Unlock()
	if process == nil {
		return errRetryNotBound
	}
	if prepare != nil {
		ctx = prepare(ctx)
	}
	_, err := process(ctx, eventID)
	if errors.Is(err, ErrUnknownEvent) {
		logus.Errorf(ctx, "meetingus feed: retry task for an unknown event dropped: event=%s", eventID)
		return nil
	}
	return err
}
