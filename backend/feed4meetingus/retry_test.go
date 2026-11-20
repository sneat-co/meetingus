package feed4meetingus

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/strongo/delaying"

	"github.com/sneat-co/meetingus/backend/daily4meetingus"
	p "github.com/sneat-co/meetingus/backend/provider4meetingus"
)

// recDelayer is a delaying.Delayer that records EnqueueWork calls.
type recDelayer struct {
	params []delaying.Params
	args   [][]any
	err    error
}

func (d *recDelayer) ID() string          { return "rec" }
func (d *recDelayer) Implementation() any { return d }
func (d *recDelayer) EnqueueWork(_ context.Context, p delaying.Params, args ...any) error {
	if d.err != nil {
		return d.err
	}
	d.params, d.args = append(d.params, p), append(d.args, args)
	return nil
}
func (d *recDelayer) EnqueueWorkMulti(context.Context, delaying.Params, ...[]any) error { return nil }

func TestDelayedRetry(t *testing.T) {
	if _, err := NewDelayedRetry(""); !errors.Is(err, ErrInvalidConfig) {
		t.Fatal(err)
	}
	d, _ := NewDelayedRetry("q1")
	at := time.Date(2026, 11, 20, 12, 0, 0, 0, time.UTC)
	if err := d.RetryEvent(t.Context(), "ev1", at); !errors.Is(err, errRetryNotRegistered) {
		t.Fatal(err)
	}
	dl := &recDelayer{}
	var fn func(context.Context, string) error
	d.Register(func(key string, f any) delaying.Delayer {
		if key != RetryTaskKey {
			t.Fatal(key)
		}
		fn = f.(func(context.Context, string) error)
		return dl
	})
	if err := d.RetryEvent(t.Context(), "ev1", at); !errors.Is(err, errRetryNotBound) {
		t.Fatal(err)
	}
	if err := fn(t.Context(), "ev1"); !errors.Is(err, errRetryNotBound) {
		t.Fatal(err)
	}
	now := at.Add(-time.Minute)
	var ran []string
	var result error
	d.Bind(func() time.Time { return now }, func(_ context.Context, id string) (EventState, error) {
		ran = append(ran, id)
		return "", result
	})
	// enqueued at notBefore, once per RetryKey while it is pending here
	for range 2 {
		if err := d.RetryEvent(t.Context(), "ev1", at); err != nil {
			t.Fatal(err)
		}
	}
	if len(dl.params) != 1 || dl.params[0].Queue() != "q1" || dl.params[0].Path() != RetryTaskKey || dl.params[0].Delay() != time.Minute || dl.args[0][0] != "ev1" {
		t.Fatal(dl.params, dl.args)
	}
	// past notBefore: at once, and the old key is forgotten
	now = at.Add(time.Hour)
	if err := d.RetryEvent(t.Context(), "ev1", at); err != nil || len(dl.params) != 2 || dl.params[1].Delay() != 0 {
		t.Fatal(err, dl.params)
	}
	dl.err = errors.New("queue down")
	if err := d.RetryEvent(t.Context(), "ev2", at.Add(2*time.Hour)); err == nil {
		t.Fatal("no error")
	}
	dl.err = nil
	if err := d.RetryEvent(t.Context(), "ev2", at.Add(2*time.Hour)); err != nil || len(dl.params) != 3 {
		t.Fatal("a failed enqueue was remembered", err)
	}
	// the handler: Process's error makes the host run it again; an unknown
	// event is done
	result = ErrStorage
	if err := fn(t.Context(), "ev1"); !errors.Is(err, ErrStorage) {
		t.Fatal(err)
	}
	result = ErrUnknownEvent
	if err := fn(t.Context(), "ev9"); err != nil || !strings.Contains(logs.all(), "retry task for an unknown event dropped") {
		t.Fatal(err)
	}
	type key struct{}
	d.SetContext(func(ctx context.Context) context.Context { return context.WithValue(ctx, key{}, 1) })
	d.Bind(func() time.Time { return now }, func(ctx context.Context, id string) (EventState, error) {
		if ctx.Value(key{}) != 1 {
			t.Fatal("context not prepared")
		}
		return "", nil
	})
	if err := fn(t.Context(), "ev1"); err != nil || len(ran) != 2 {
		t.Fatal(err, ran)
	}
}

// New binds the feed's Process: a task for an unknown event is dropped.
func TestDelayedRetryBoundByNew(t *testing.T) {
	e := newEnv(t)
	d, _ := NewDelayedRetry("q1")
	var fn func(context.Context, string) error
	d.Register(func(_ string, f any) delaying.Delayer {
		fn = f.(func(context.Context, string) error)
		return &recDelayer{}
	})
	if _, err := New(Config{Now: e.clk.Now, Mode: p.ModeTest, Verifier: verifier(t), Parser: daily4meetingus.WebhookParser{}, Retry: d}); err != nil {
		t.Fatal(err)
	}
	if err := fn(e.ctx, "no-such-event"); err != nil {
		t.Fatal(err)
	}
	if err := d.RetryEvent(e.ctx, "ev1", e.clk.Now()); err != nil {
		t.Fatal(err)
	}
}
