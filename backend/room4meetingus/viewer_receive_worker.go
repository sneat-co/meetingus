package room4meetingus

import (
	"context"
	"errors"
	"sync"
	"time"

	"github.com/strongo/logus"

	c "github.com/sneat-co/meetingus/backend/contract4meetingus"
	p "github.com/sneat-co/meetingus/backend/provider4meetingus"
)

// ViewerReceiveLimits tunes a ViewerReceiveWorker. A zero field takes its
// default; a negative one is invalid.
type ViewerReceiveLimits struct {
	// Settle is how long after a hint the worker keeps syncing every
	// SettleEvery: a viewer token minted from an older stage can still
	// join until it expires (default p.MaxTokenLifetime + p.TokenSkew).
	Settle time.Duration
	// SettleEvery is the sync interval within Settle (default 3 s).
	SettleEvery time.Duration
	// Reconcile is the sync interval of a room outside Settle while its
	// gate is open (default 15 s).
	Reconcile time.Duration
	// EjectAfter: when a NARROWING update has kept failing this long, the
	// viewer sessions are ejected (founder ruling 2026-11-19; default 10 s).
	EjectAfter time.Duration
	// MinBackoff and MaxBackoff bound the retry delay after a failure
	// (defaults 1 s and 5 s: well inside EjectAfter).
	MinBackoff, MaxBackoff time.Duration
	// MaxRooms bounds the rooms tracked; a hint for one more is dropped
	// with an error log (default 1000).
	MaxRooms int
}

func (l ViewerReceiveLimits) withDefaults() (ViewerReceiveLimits, error) {
	for _, d := range []time.Duration{l.Settle, l.SettleEvery, l.Reconcile, l.EjectAfter, l.MinBackoff, l.MaxBackoff} {
		if d < 0 {
			return l, ErrInvalidConfig
		}
	}
	def := func(d *time.Duration, v time.Duration) {
		if *d == 0 {
			*d = v
		}
	}
	def(&l.Settle, p.MaxTokenLifetime+p.TokenSkew)
	def(&l.SettleEvery, 3*time.Second)
	def(&l.Reconcile, 15*time.Second)
	def(&l.EjectAfter, 10*time.Second)
	def(&l.MinBackoff, time.Second)
	def(&l.MaxBackoff, 5*time.Second)
	if l.MaxRooms == 0 {
		l.MaxRooms = 1000
	}
	if l.MaxRooms < 0 || l.MaxBackoff < l.MinBackoff {
		return l, ErrInvalidConfig
	}
	return l, nil
}

// ViewerReceiveWorker keeps what view-only viewers receive in step with the
// stage (SyncViewerReceive) for the rooms it is hinted about: at once on a
// hint, every SettleEvery for Settle after it, every Reconcile while the
// gate is open, at a running turn's end, and with backoff after a failure.
// A room whose gate is closing or closed (or that has no room) is dropped
// until the next hint.
//
// Fail closed (founder ruling 2026-11-19): when a NARROWING update (one
// that stops viewers receiving someone, or any update whose effect cannot
// be judged) keeps failing for EjectAfter, the viewer sessions are ejected
// (Transport.Eject) and an error is logged; the viewers' clients show
// "Reconnecting…" and re-enter with a token minted from the current stage.
//
// Many instances (Cloud Run runs up to 100) may run a worker for the same
// room: every send is a full-state, idempotent set built from storage and
// verified after it is sent, so they converge; what a worker remembers
// (the last list it confirmed, the viewers it saw) is an optimisation
// only. A worker that has confirmed nothing (after a restart) treats every
// failure as narrowing.
type ViewerReceiveWorker struct {
	s     *Service
	l     ViewerReceiveLimits
	mu    sync.Mutex
	rooms map[c.Subject]*receiveRoom
	wake  chan struct{}
}

// receiveRoom is what the worker remembers of one room.
type receiveRoom struct {
	due, settleUntil time.Time
	backoff          time.Duration
	failingSince     time.Time     // first failure of the current narrowing run; zero: none
	room             string        // the provider room the memory below is of
	applied          p.ReceiveFrom // the last list confirmed applied; nil: unknown
	viewers          []string      // the last viewer sessions seen
}

// NewViewerReceiveWorker builds a worker for s. s must have a transport that
// implements p.ReceiveUpdater (New requires one for a viewer binding).
func NewViewerReceiveWorker(s *Service, l ViewerReceiveLimits) (*ViewerReceiveWorker, error) {
	l, err := l.withDefaults()
	if err != nil {
		return nil, err
	}
	if s == nil {
		return nil, ErrInvalidConfig
	}
	if _, ok := s.cf.transport.(p.ReceiveUpdater); !ok {
		return nil, ErrInvalidConfig
	}
	return &ViewerReceiveWorker{s: s, l: l, rooms: map[c.Subject]*receiveRoom{}, wake: make(chan struct{}, 1)}, nil
}

// Hint asks for a sync of sub's room as soon as possible and opens its
// settle window: call it after every stage change, revocation, consent
// change, presence change and video invalidation. It never blocks, and
// hints for one room coalesce into one sync. Safe for concurrent use.
func (w *ViewerReceiveWorker) Hint(ctx context.Context, sub c.Subject) {
	now := w.s.now()
	w.mu.Lock()
	r, ok := w.rooms[sub]
	if !ok {
		if len(w.rooms) >= w.l.MaxRooms {
			w.mu.Unlock()
			logus.Errorf(ctx, "meetingus viewer receive: hint dropped, too many rooms tracked: session=%s", sub.MeetingID)
			return
		}
		r = &receiveRoom{}
		w.rooms[sub] = r
	}
	r.due, r.settleUntil = now, now.Add(w.l.Settle)
	w.mu.Unlock()
	select {
	case w.wake <- struct{}{}:
	default:
	}
}

// Start runs the worker until ctx is done (it returns ctx's error).
func (w *ViewerReceiveWorker) Start(ctx context.Context) error {
	for {
		next := w.runDue(ctx)
		var tick <-chan time.Time
		stop := func() bool { return false }
		if !next.IsZero() {
			t := time.NewTimer(max(next.Sub(w.s.now()), time.Millisecond))
			tick, stop = t.C, t.Stop
		}
		select {
		case <-ctx.Done():
			stop()
			return ctx.Err()
		case <-w.wake:
		case <-tick:
		}
		stop()
	}
}

// runDue syncs every room that is due now, one after another, and returns
// the earliest next due instant (zero: nothing tracked).
func (w *ViewerReceiveWorker) runDue(ctx context.Context) time.Time {
	now := w.s.now()
	w.mu.Lock()
	var due []c.Subject
	for sub, r := range w.rooms {
		if !r.due.After(now) {
			due = append(due, sub)
		}
	}
	w.mu.Unlock()
	for _, sub := range due {
		w.sync(ctx, sub)
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	var next time.Time
	for _, r := range w.rooms {
		if next.IsZero() || r.due.Before(next) {
			next = r.due
		}
	}
	return next
}

// sync runs one SyncViewerReceive for sub and schedules its next one.
func (w *ViewerReceiveWorker) sync(ctx context.Context, sub c.Subject) {
	res, err := w.s.SyncViewerReceive(ctx, sub)
	now := w.s.now()
	w.mu.Lock()
	r := w.rooms[sub]
	if err == nil && res.Idle {
		delete(w.rooms, sub)
		w.mu.Unlock()
		return
	}
	if res.Room != "" && res.Room != r.room {
		r.room, r.applied, r.viewers = res.Room, nil, nil // a new epoch: nothing of the old one holds
	}
	if len(res.Viewers) > 0 {
		r.viewers = res.Viewers
	}
	if err == nil {
		r.applied, r.failingSince, r.backoff = res.From, time.Time{}, 0
		next := now.Add(w.l.Reconcile)
		if now.Before(r.settleUntil) {
			next = earlier(next, now.Add(w.l.SettleEvery))
		}
		if !res.RecheckAt.IsZero() {
			next = earlier(next, res.RecheckAt)
		}
		r.due = next
		w.mu.Unlock()
		return
	}
	r.backoff = min(max(2*r.backoff, w.l.MinBackoff), w.l.MaxBackoff)
	r.due = now.Add(r.backoff)
	narrowing := r.applied == nil || res.From == nil || narrows(r.applied, res.From) || now.Before(r.settleUntil)
	if !narrowing {
		w.mu.Unlock()
		logus.Warningf(ctx, "meetingus viewer receive: update failed (widening; retried): session=%s kind=%s", sub.MeetingID, p.KindOf(err))
		return
	}
	if r.failingSince.IsZero() {
		r.failingSince = now
	}
	if now.Sub(r.failingSince) < w.l.EjectAfter || len(r.viewers) == 0 {
		w.mu.Unlock()
		logus.Warningf(ctx, "meetingus viewer receive: narrowing update failed (retried): session=%s kind=%s", sub.MeetingID, p.KindOf(err))
		return
	}
	room, viewers := r.room, r.viewers
	w.mu.Unlock()
	eerr := w.eject(ctx, room, viewers)
	if eerr != nil {
		logus.Errorf(ctx, "meetingus viewer receive: narrowing failed and ejecting viewers failed (retried): session=%s viewers=%d kind=%s",
			sub.MeetingID, len(viewers), p.KindOf(eerr))
		return
	}
	logus.Errorf(ctx, "meetingus viewer receive: narrowing kept failing for %s; viewers ejected (fail closed): session=%s viewers=%d kind=%s",
		w.l.EjectAfter, sub.MeetingID, len(viewers), p.KindOf(err))
	w.mu.Lock()
	defer w.mu.Unlock()
	if r := w.rooms[sub]; r != nil && r.room == room {
		// every viewer we knew is gone; anyone who re-enters gets a token
		// from the stage of their entry (Enter)
		r.viewers, r.applied, r.failingSince = nil, res.From, time.Time{}
	}
}

// eject ejects the sessions in batches; sessions no longer live are fine.
func (w *ViewerReceiveWorker) eject(ctx context.Context, room string, sessions []string) error {
	var errs []error
	for from := 0; from < len(sessions); from += p.MaxEjectIDs {
		batch := sessions[from:min(from+p.MaxEjectIDs, len(sessions))]
		if err := w.s.cf.transport.Eject(ctx, room, batch...); err != nil && !errors.Is(err, p.ErrNotLive) {
			errs = append(errs, err)
		}
	}
	return errors.Join(errs...)
}

// narrows reports whether to stops a viewer receiving anyone that from let
// them receive.
func narrows(from, to p.ReceiveFrom) bool {
	for id, ok := range from {
		if ok && !to[id] {
			return true
		}
	}
	return false
}
