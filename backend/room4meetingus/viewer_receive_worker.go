package room4meetingus

import (
	"cmp"
	"context"
	"errors"
	"maps"
	"math/rand/v2"
	"slices"
	"sync"
	"sync/atomic"
	"time"

	"github.com/sneat-co/sneat-go-core/coretypes"
	"github.com/sneat-co/sneat-go-core/facade"
	"github.com/strongo/logus"

	c "github.com/sneat-co/meetingus/backend/contract4meetingus"
	p "github.com/sneat-co/meetingus/backend/provider4meetingus"
)

// ViewerReceiveLimits tunes a ViewerReceiveWorker. A zero field takes its
// default; a negative one is invalid.
type ViewerReceiveLimits struct {
	// Settle is how long after a stage hint (Hint) the worker keeps syncing
	// every SettleEvery: a viewer token minted from an older stage can still
	// join until it expires (default p.MaxTokenLifetime + p.TokenSkew).
	// Presence hints (HintPresence) do not open it.
	Settle time.Duration
	// SettleEvery is the sync interval within Settle (default 3 s).
	SettleEvery time.Duration
	// Reconcile is the sync interval of a room outside Settle while its
	// gate is open (default 15 s).
	Reconcile time.Duration
	// Refresh: a list confirmed by this worker is not sent again while it
	// and the viewers are unchanged, except once per Refresh (default 60 s),
	// in case another instance's stale send was never verified.
	Refresh time.Duration
	// EjectAfter: when a NARROWING update has kept failing this long, the
	// viewer sessions are ejected (founder ruling 2026-11-19; default 10 s).
	EjectAfter time.Duration
	// SyncTimeout bounds one sync and one eject, so a slow provider counts
	// as a failure in time (default EjectAfter / 2).
	SyncTimeout time.Duration
	// MinBackoff and MaxBackoff bound the retry delay after a failure
	// (defaults 1 s and 5 s: well inside EjectAfter).
	MinBackoff, MaxBackoff time.Duration
	// Concurrency is how many rooms sync at once (default 8); one room
	// never has two syncs in flight.
	Concurrency int
	// MaxRooms bounds the rooms tracked; a hint for one more is dropped
	// with an error log (default 1000). It also caps RunDue's room-index
	// queries.
	MaxRooms int
	// SyncOnHint runs a hinted room's sync inside the hinting call (bounded
	// by SyncTimeout per sync, and re-run at most twice for hints that
	// arrived meanwhile) when none is in flight, instead of only waking
	// Start. Inline syncs are not counted against Concurrency. For hosts
	// whose CPU is allocated only during requests (Cloud Run with CPU
	// throttling): the request that changed the stage, consent or presence
	// applies the narrowing itself, and RunDue on every Tick applies the
	// rest and the fail-closed eject. There, a narrowing that keeps failing
	// is ejected at the next Tick, so the bound is the Tick cadence (plus
	// EjectAfter), not EjectAfter alone.
	SyncOnHint bool
	// RetryDelay is how long after a failed sync the delayed retry task
	// (ReceiveRetry) runs (default 3 s; founder ruling 2026-11-20, in place
	// of always-on CPU).
	RetryDelay time.Duration
	// MaxRetryAttempts bounds one chain of delayed retry tasks (default 10:
	// about 30 s at the default delay, past EjectAfter). The last attempt
	// that still fails logs an ERROR and ends the chain; Tick's RunDue
	// remains the backstop.
	MaxRetryAttempts int
}

func (l ViewerReceiveLimits) withDefaults() (ViewerReceiveLimits, error) {
	for _, d := range []time.Duration{l.Settle, l.SettleEvery, l.Reconcile, l.Refresh, l.EjectAfter, l.SyncTimeout, l.MinBackoff, l.MaxBackoff, l.RetryDelay} {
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
	def(&l.Refresh, time.Minute)
	def(&l.EjectAfter, 10*time.Second)
	def(&l.SyncTimeout, l.EjectAfter/2)
	def(&l.MinBackoff, time.Second)
	def(&l.MaxBackoff, 5*time.Second)
	def(&l.RetryDelay, 3*time.Second)
	if l.MaxRetryAttempts == 0 {
		l.MaxRetryAttempts = 10
	}
	if l.Concurrency == 0 {
		l.Concurrency = 8
	}
	if l.MaxRooms == 0 {
		l.MaxRooms = 1000
	}
	if l.MaxRooms < 0 || l.Concurrency < 0 || l.MaxRetryAttempts < 0 || l.MaxBackoff < l.MinBackoff {
		return l, ErrInvalidConfig
	}
	return l, nil
}

// ViewerReceiveWorker keeps what view-only viewers receive in step with the
// stage (SyncViewerReceive) for the rooms it is hinted about: at once on a
// hint, every SettleEvery for Settle after a stage hint, every Reconcile
// while the gate is open, at a running turn's end, and with backoff after a
// failure. Up to Concurrency rooms sync at once, each bounded by
// SyncTimeout. A room whose gate is closing or closed (or that has no
// room) is dropped until the next hint; so is a subject this service does
// not bind for viewers (another product's rooms are never tracked).
//
// Fail closed (founder ruling 2026-11-19): when a NARROWING update (one
// that stops viewers receiving someone, or any update whose effect cannot
// be judged) keeps failing for EjectAfter, the viewer sessions are ejected
// (Transport.Eject) and an error is logged; the viewers' clients show
// "Reconnecting…" and re-enter with a token minted from the current stage.
// A rate-limited failure counts only when the update is known to narrow:
// otherwise every instance under provider pressure would eject every
// viewer, whose re-entries would add to the pressure. Known bound: an
// instance with no confirmed memory of the room (a restart, a first hint,
// or after a failed send that may have landed) retries a rate-limited
// narrowing without counting it; an instance that confirmed the list
// before counts it, and the eject it would make hits the same provider.
// When narrowing keeps failing and no viewer session is known (presence
// failing too), nothing can be ejected: an error is logged once.
//
// Known bound: a token minted just before a narrowing stage change can
// join after it and receive the person taken off stage until the next
// settle sync (at most SettleEvery plus one sync, SyncTimeout).
//
// Many instances (Cloud Run runs up to 100) may run a worker for the same
// room: every send is a full-state, idempotent set built from storage and
// verified after it is sent, so they converge; what a worker remembers
// (the last list it confirmed, the viewers it saw) is an optimisation
// only, and it skips a send only when that memory says it would change
// nothing (refreshed every Refresh). A worker that has confirmed nothing
// (after a restart) treats every failure as narrowing.
type ViewerReceiveWorker struct {
	s       *Service
	l       ViewerReceiveLimits
	mu      sync.Mutex
	rooms   map[c.Subject]*receiveRoom
	wake    chan struct{}
	slots   chan struct{}
	wg      sync.WaitGroup
	started atomic.Bool
	jitter  func(time.Duration) time.Duration
	sleep   func(context.Context, time.Duration)
	syncSeq uint64 // successful syncs so far (under mu): RunDue tells this call's from earlier ones
	retry   ReceiveRetry
	// handled: delayed retry tasks this instance has run (by task key, at
	// when), so a duplicate delivery here is a no-op (viewer_receive_retry.go).
	handled map[string]time.Time
}

// receiveRoom is what the worker remembers of one room.
type receiveRoom struct {
	due, settleUntil time.Time
	running          bool   // a sync is in flight
	hints            uint64 // hints received; a sync that saw it change re-runs at once
	backoff          time.Duration
	failingSince     time.Time     // first failure of the current narrowing run; zero: none
	room             string        // the provider room the memory below is of
	applied          p.ReceiveFrom // the widest list viewers may receive; nil: unknown
	viewers          []string      // the last viewer sessions seen: whom to eject
	// confirmed is what a successful sync confirmed, the only memory a send
	// is skipped on; any failure clears it, so the next sync sends.
	confirmed  *receiveKnown
	blindSince time.Time // narrowing failing with no viewer known; zero: not
	syncedSeq  uint64    // the worker's sync sequence of the last sync that succeeded
	// retryArmed: a delayed retry task was enqueued in the current failure
	// streak, for retryEntitled and the sessions retryViewers; a new one is
	// enqueued only when the target changes or a new viewer is seen.
	retryArmed    bool
	retryCounting bool
	retryEntitled []string
	retryViewers  []string
}

// NewViewerReceiveWorker builds a worker for s. s must have a transport that
// implements p.ReceiveUpdater (New requires one for a viewer binding). It
// enqueues delayed retries through the room's WithReceiveRetry port (none
// without it, the behaviour before), and a *DelayedReceiveRetry port runs
// its tasks on the worker built last.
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
	w := &ViewerReceiveWorker{
		s: s, l: l, rooms: map[c.Subject]*receiveRoom{},
		wake: make(chan struct{}, 1), slots: make(chan struct{}, l.Concurrency),
		jitter: addJitter, sleep: sleepFor, retry: s.cf.receiveRetry, handled: map[string]time.Time{},
	}
	if d, ok := w.retry.(*DelayedReceiveRetry); ok {
		d.bind(w)
	}
	return w, nil
}

// addJitter spreads periodic syncs of many instances: d plus up to 20 %.
func addJitter(d time.Duration) time.Duration {
	return d + rand.N(d/5+1)
}

// Hint asks for a sync of sub's room as soon as possible and opens its
// settle window: call it after every stage change, revocation, consent
// change and video invalidation. Hints for one room coalesce into one sync.
// It blocks only with SyncOnHint: up to maxInlineRuns syncs of that room,
// each at most SyncTimeout plus another SyncTimeout when it ejects. Safe for
// concurrent use.
func (w *ViewerReceiveWorker) Hint(ctx context.Context, sub c.Subject) { w.hint(ctx, sub, true) }

// HintPresence asks for a sync of sub's room as soon as possible without
// opening the settle window: call it on presence changes (a viewer joining
// gets their list on that sync).
func (w *ViewerReceiveWorker) HintPresence(ctx context.Context, sub c.Subject) {
	w.hint(ctx, sub, false)
}

func (w *ViewerReceiveWorker) hint(ctx context.Context, sub c.Subject, settle bool) {
	if !w.s.admitsViewers(sub) {
		return // another product's room, or one without viewers: nothing to keep in step
	}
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
	r.due = now
	r.hints++
	if settle {
		r.settleUntil = now.Add(w.l.Settle)
	}
	inline := w.l.SyncOnHint && !r.running
	if inline {
		r.running = true
	}
	w.mu.Unlock()
	if inline {
		w.syncInline(ctx, sub)
	}
	w.poke() // a sync in flight, or a re-run left due, is picked up by Start
}

// maxInlineRuns bounds the inline syncs of one hint: the first, and re-runs
// for hints that arrived while it ran.
const maxInlineRuns = 3

// syncInline runs sub's sync (running is already set), then again while a
// hint that arrived meanwhile left it due, so no hint is stranded.
func (w *ViewerReceiveWorker) syncInline(ctx context.Context, sub c.Subject) {
	for run := 1; ; run++ {
		w.sync(ctx, sub)
		w.mu.Lock()
		r := w.rooms[sub]
		again := run < maxInlineRuns && ctx.Err() == nil && r != nil && !r.running && !r.due.After(w.s.now())
		if again {
			r.running = true
		}
		w.mu.Unlock()
		if !again {
			return
		}
	}
}

// RunDue is a Tick's pass. It tracks every open room of a product that
// admits viewers from the room index in storage, so a Tick on any instance
// finds rooms that a request on another instance changed; a newly tracked
// room is due at once. Then it answers for every room due at its start:
// each is synced (up to Concurrency at once, failing rooms first), and
// while a NARROWING keeps failing it is retried with backoff until it
// succeeds or the viewers are ejected after EjectAfter, all within this
// call. It waits for a sync that Start (or an inline hint) has in flight,
// or for a free slot, until each room is settled or the deadline passes; a
// healthy room costs one sync. A round that starts near the deadline can
// still add a sync and an eject, so a call takes at most about EjectAfter +
// MaxBackoff + 3×SyncTimeout (about 30 s by default) plus the index
// queries. It waits only for the syncs it started, needs no Start and may
// run beside it. On hosts without CPU between requests, call it on every
// Tick: a narrowing never waits for a timer that cannot fire.
func (w *ViewerReceiveWorker) RunDue(ctx context.Context) {
	w.trackOpenRooms(ctx)
	now := w.s.now()
	deadline := now.Add(w.l.EjectAfter + w.l.MaxBackoff + w.l.SyncTimeout)
	w.mu.Lock()
	callStart := w.syncSeq
	w.mu.Unlock()
	watch := w.dueRooms(now)
	for ctx.Err() == nil {
		var wg sync.WaitGroup
		w.dispatch(ctx, &wg)
		wg.Wait()
		now = w.s.now()
		next := w.watchNext(watch, now, callStart)
		if next.IsZero() || next.After(deadline) {
			return
		}
		w.sleep(ctx, next.Sub(now))
		if w.s.now().After(deadline) {
			return
		}
	}
}

// dueRooms are the rooms RunDue answers for: due at its start.
func (w *ViewerReceiveWorker) dueRooms(now time.Time) map[c.Subject]bool {
	w.mu.Lock()
	defer w.mu.Unlock()
	watch := map[c.Subject]bool{}
	for sub, r := range w.rooms {
		if !r.due.After(now) || !r.failingSince.IsZero() {
			watch[sub] = true
		}
	}
	return watch
}

// watchNext is when RunDue next looks at its watched rooms (zero: all
// settled), dropping each room once it is settled for this call: synced
// successfully in this call with no hint arriving during that sync (after
// sync sequence callStart; a hint after the sync ends syncs inline in its
// own request), dropped from tracking, or failing with no viewer known to eject
// for EjectAfter (blind). A room whose sync is in flight elsewhere (Start's,
// or an inline hint's), or that is due but found no free slot, is polled
// (never a zero wait); a failing room is looked at when it is due.
func (w *ViewerReceiveWorker) watchNext(watch map[c.Subject]bool, now time.Time, callStart uint64) time.Time {
	w.mu.Lock()
	defer w.mu.Unlock()
	poll := now.Add(max(w.l.MinBackoff/4, time.Millisecond))
	var next time.Time
	for sub := range watch {
		r := w.rooms[sub]
		var at time.Time
		switch {
		case r == nil, !r.running && r.failingSince.IsZero() && r.syncedSeq > callStart:
			delete(watch, sub)
			continue
		case r.running, !r.due.After(now):
			at = poll
		case !r.failingSince.IsZero() && (len(r.viewers) > 0 || r.blindSince.IsZero()):
			at = r.due
		default:
			delete(watch, sub)
			continue
		}
		if next.IsZero() || at.Before(next) {
			next = at
		}
	}
	return next
}

// trackOpenRooms tracks (due now) every room of a viewer-admitting product
// that has an epoch in the room index and is not tracked yet. A room whose
// gate is not open is dropped on its first sync (Idle).
func (w *ViewerReceiveWorker) trackOpenRooms(ctx context.Context) {
	db, err := facade.GetSneatDB(ctx)
	if err != nil {
		logus.Warningf(ctx, "meetingus viewer receive: no database to list open rooms: %v", err)
		return
	}
	for _, pr := range w.s.boundProducts() {
		if !w.s.cf.products[coretypes.ExtID(pr)].Kinds.Admits(c.KindViewer) {
			continue
		}
		// An open epoch's row is in the live index, or parked after repeated
		// failed sweeps (lifecycle deferSweep); both are open rooms.
		for _, collection := range []string{sweepsCollection, parkedSweepsCollection} {
			rows, err := queryRows(ctx, db, collection, dueRange(pr, time.Time{}), w.l.MaxRooms)
			if err != nil {
				logus.Warningf(ctx, "meetingus viewer receive: open rooms not listed: product=%s index=%s kind=%s", pr, collection, p.KindOf(err))
				continue
			}
			w.trackRows(ctx, rows)
		}
	}
}

// trackRows tracks the rooms of index rows, due now; past MaxRooms they are
// skipped with an error log (fail closed needs every room tracked).
func (w *ViewerReceiveWorker) trackRows(ctx context.Context, rows []sweepRow) {
	now := w.s.now()
	skipped := 0
	w.mu.Lock()
	for _, row := range rows {
		sub := c.Subject{Product: coretypes.ExtID(row.Product), SpaceID: coretypes.SpaceID(row.SpaceID), MeetingID: row.MeetingID}
		if _, ok := w.rooms[sub]; ok {
			continue
		}
		if len(w.rooms) >= w.l.MaxRooms {
			skipped++
			continue
		}
		w.rooms[sub] = &receiveRoom{due: now}
	}
	w.mu.Unlock()
	if skipped > 0 || len(rows) >= w.l.MaxRooms {
		logus.Errorf(ctx, "meetingus viewer receive: open rooms beyond MaxRooms (%d) not tracked: skipped=%d listed=%d", w.l.MaxRooms, skipped, len(rows))
	}
}

// failingRank orders dispatch: 0 for a room whose narrowing is failing, 1
// for the rest.
func failingRank(r *receiveRoom) int {
	if r.failingSince.IsZero() {
		return 1
	}
	return 0
}

// sleepFor waits d or until ctx is done.
func sleepFor(ctx context.Context, d time.Duration) {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
	case <-t.C:
	}
}

func (w *ViewerReceiveWorker) poke() {
	select {
	case w.wake <- struct{}{}:
	default:
	}
}

// Start runs the worker until ctx is done (it returns ctx's error once the
// syncs in flight have ended). A worker runs once: a second Start returns
// ErrInvalidRequest.
func (w *ViewerReceiveWorker) Start(ctx context.Context) error {
	if !w.started.CompareAndSwap(false, true) {
		return ErrInvalidRequest
	}
	defer w.wg.Wait()
	for {
		w.dispatch(ctx, &w.wg)
		next := w.next()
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

// dispatch starts a sync for every room due now that has none in flight,
// while a concurrency slot is free (a room left waiting is started when a
// slot frees: each finished sync wakes the loop).
// It returns how many it started; wg counts them (Start's own, or one
// RunDue call's, so neither waits on the other's syncs).
func (w *ViewerReceiveWorker) dispatch(ctx context.Context, wg *sync.WaitGroup) (started int) {
	now := w.s.now()
	w.mu.Lock()
	defer w.mu.Unlock()
	// rooms whose narrowing is failing first: under slot pressure their
	// retries (and eject) must not wait behind healthy rooms
	due := make([]c.Subject, 0, len(w.rooms))
	for sub, r := range w.rooms {
		if !r.running && !r.due.After(now) {
			due = append(due, sub)
		}
	}
	slices.SortStableFunc(due, func(a, b c.Subject) int {
		return cmp.Compare(failingRank(w.rooms[a]), failingRank(w.rooms[b]))
	})
	for _, sub := range due {
		r := w.rooms[sub]
		select {
		case w.slots <- struct{}{}:
		default:
			return started
		}
		r.running = true
		started++
		wg.Add(1)
		go func() {
			defer wg.Done()
			defer func() { <-w.slots; w.poke() }()
			w.sync(ctx, sub)
		}()
	}
	return started
}

// next is the earliest due instant of a room with no sync in flight (zero:
// none).
func (w *ViewerReceiveWorker) next() time.Time {
	w.mu.Lock()
	defer w.mu.Unlock()
	var next time.Time
	for _, r := range w.rooms {
		if !r.running && (next.IsZero() || r.due.Before(next)) {
			next = r.due
		}
	}
	return next
}

// sync runs one sync for sub and schedules its next one. A hint that
// arrived while it ran makes the next one due at once, and keeps the room.
// The room counts as in flight until sync returns, an eject included.
func (w *ViewerReceiveWorker) sync(ctx context.Context, sub c.Subject) {
	w.mu.Lock()
	r := w.rooms[sub]
	seq := r.hints
	var known *receiveKnown
	if k := r.confirmed; k != nil && w.s.now().Sub(k.at) < w.l.Refresh {
		known = k
	}
	w.mu.Unlock()
	defer func() {
		w.mu.Lock()
		r.running = false
		w.mu.Unlock()
	}()
	var retry *ReceiveRetryTask // set under mu by arm; enqueued once mu is released
	defer func() {
		if retry != nil {
			w.enqueueRetry(ctx, *retry)
		}
	}()
	sctx, cancel := context.WithTimeout(ctx, w.l.SyncTimeout)
	res, err := w.s.syncViewerReceive(sctx, sub, known)
	cancel()
	now := w.s.now()
	w.mu.Lock()
	hinted := r.hints != seq
	switch {
	case ctx.Err() != nil && (err == nil || errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded)):
		w.mu.Unlock()
		return // stopping (a provider failure seen before is still recorded below)
	case errors.Is(err, ErrInvalidRequest), err == nil && res.Idle && !hinted:
		delete(w.rooms, sub) // never syncable, or nothing to keep in step until the next hint
		w.mu.Unlock()
		return
	case err == nil && res.Idle:
		r.due = now
		w.mu.Unlock()
		return
	}
	if res.Room != "" && res.Room != r.room {
		// a new epoch: nothing of the old one holds
		r.room, r.applied, r.viewers, r.confirmed, r.blindSince = res.Room, nil, nil, nil, time.Time{}
	}
	if len(res.Viewers) > 0 {
		r.viewers, r.blindSince = res.Viewers, time.Time{}
	}
	if err == nil {
		if res.Sent > 0 {
			r.confirmed = &receiveKnown{room: res.Room, applied: res.From, viewers: res.Viewers, at: now}
		}
		if !hinted {
			// settles the room for RunDue; a sync that saw a hint arrive
			// may have read the stage before that change, so it does not
			w.syncSeq++
			r.syncedSeq = w.syncSeq
		}
		r.applied, r.failingSince, r.blindSince, r.backoff = res.From, time.Time{}, time.Time{}, 0
		r.retryArmed = false
		next := now.Add(w.jitter(w.l.Reconcile))
		if now.Before(r.settleUntil) {
			next = earlier(next, now.Add(w.jitter(w.l.SettleEvery)))
		}
		if !res.RecheckAt.IsZero() {
			next = earlier(next, res.RecheckAt)
		}
		r.due = dueAfter(next, now, hinted)
		w.mu.Unlock()
		return
	}
	// arm enqueues a delayed retry (under mu) unless one is already armed for
	// this target and these viewers (and counting, when this one counts);
	// counting: the failure counts toward the fail-closed eject, so the task
	// carries its first failure; widening: the update is known to widen.
	arm := func(counting, widening bool) {
		if w.retry == nil || r.retryArmed && slices.Equal(r.retryEntitled, res.Entitled) && !newViewer(r.retryViewers, r.viewers) && (r.retryCounting || !counting) {
			return
		}
		r.retryArmed, r.retryCounting, r.retryEntitled, r.retryViewers = true, counting, res.Entitled, slices.Clone(r.viewers)
		task := ReceiveRetryTask{Product: sub.Product, SpaceID: sub.SpaceID, MeetingID: sub.MeetingID,
			Room: r.room, Viewers: slices.Clone(r.viewers), Attempt: 1, Entitled: res.Entitled, Widening: widening}
		if counting {
			task.FirstFailure = r.failingSince
		}
		retry = &task
	}
	r.confirmed = nil       // the next sync sends, whatever it builds
	first := r.backoff == 0 // the first failure of a streak is logged; later ones only at debug
	r.backoff = min(max(2*r.backoff, w.l.MinBackoff), w.l.MaxBackoff)
	r.due = dueAfter(now.Add(r.backoff), now, hinted)
	narrowing := r.applied != nil && res.From != nil && narrows(r.applied, res.From)
	unknown := r.applied == nil || res.From == nil || now.Before(r.settleUntil)
	if res.Attempted > 0 && r.applied != nil {
		// a failed send may have landed: viewers may receive either list,
		// so later narrowing is judged against both
		r.applied = widest(r.applied, res.From)
	}
	if !failureCounts(narrowing, unknown, err) {
		arm(false, !narrowing && !unknown)
		w.mu.Unlock()
		w.logFailure(ctx, first, "meetingus viewer receive: update failed (not narrowing; retried): session=%s kind=%s", sub.MeetingID, p.KindOf(err))
		return
	}
	if r.failingSince.IsZero() {
		r.failingSince = now
	}
	arm(true, false)
	if now.Sub(r.failingSince) < w.l.EjectAfter {
		w.mu.Unlock()
		w.logFailure(ctx, first, "meetingus viewer receive: narrowing update failed (retried): session=%s kind=%s", sub.MeetingID, p.KindOf(err))
		return
	}
	if len(r.viewers) == 0 {
		blind := r.blindSince.IsZero()
		if blind {
			r.blindSince = now
		}
		w.mu.Unlock()
		if blind {
			logus.Errorf(ctx, "meetingus viewer receive: narrowing kept failing for %s and no viewer session is known to eject (retried): session=%s kind=%s",
				w.l.EjectAfter, sub.MeetingID, p.KindOf(err))
		}
		return
	}
	room, viewers := r.room, r.viewers
	w.mu.Unlock()
	ectx, cancel := context.WithTimeout(ctx, w.l.SyncTimeout)
	eerr := w.eject(ectx, room, viewers)
	cancel()
	if eerr != nil {
		logus.Errorf(ctx, "meetingus viewer receive: narrowing failed and ejecting viewers failed (retried): session=%s viewers=%d kind=%s",
			sub.MeetingID, len(viewers), p.KindOf(eerr))
		return
	}
	logus.Errorf(ctx, "meetingus viewer receive: narrowing kept failing for %s; viewers ejected (fail closed): session=%s viewers=%d kind=%s",
		w.l.EjectAfter, sub.MeetingID, len(viewers), p.KindOf(err))
	w.mu.Lock()
	defer w.mu.Unlock()
	if r.room == room {
		// every viewer we knew is gone; anyone who re-enters gets a token
		// from the stage of their entry (Enter)
		r.viewers, r.applied, r.failingSince, r.blindSince = nil, res.From, time.Time{}, time.Time{}
		r.retryArmed = false
	}
}

// dueAfter is next, or now when a hint arrived during the sync.
func dueAfter(next, now time.Time, hinted bool) time.Time {
	if hinted {
		return now
	}
	return next
}

func (w *ViewerReceiveWorker) logFailure(ctx context.Context, first bool, format string, args ...any) {
	if first {
		logus.Warningf(ctx, format, args...)
		return
	}
	logus.Debugf(ctx, format, args...)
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

// widest lets receive everyone either list lets receive.
func widest(a, b p.ReceiveFrom) p.ReceiveFrom {
	out := maps.Clone(a)
	for id, ok := range b {
		out[id] = ok || out[id]
	}
	return out
}

// narrows reports whether `to` stops a viewer receiving anyone that `from`
// let them receive.
func narrows(from, to p.ReceiveFrom) bool {
	for id, ok := range from {
		if ok && !to[id] {
			return true
		}
	}
	return false
}
