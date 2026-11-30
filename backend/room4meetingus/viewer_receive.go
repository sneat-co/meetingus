package room4meetingus

// What view-only viewers receive (founder ruling 2026-11-19, "Fix in MVP"):
// a viewer in a show room receives ONLY the people currently on stage and
// entitled to be broadcast (the same rule as the stream picture, see
// stageView). Backstage (guests preparing, staff off stage) stays private
// from them, and the list follows the stage live: viewer tokens are minted
// with the current list (Enter) and live viewer connections are updated in
// place (SyncViewerReceive, driven by ViewerReceiveWorker) without a
// reconnect. Nothing is stored: the list is derived from the stage, the
// gate and the attendee records every time.

import (
	"context"
	"errors"
	"maps"
	"slices"
	"time"

	"github.com/dal-go/dalgo/dal"
	"github.com/strongo/logus"

	c "github.com/sneat-co/meetingus/backend/contract4meetingus"
	p "github.com/sneat-co/meetingus/backend/provider4meetingus"
)

// ErrStageMoving: the stage (or anyone's entitlement) changed on every
// round of SyncViewerReceive, so no list could be confirmed. Nothing is
// known to be wrong with what viewers receive beyond that: the caller syncs
// again (the worker does, and counts it as a failure).
var ErrStageMoving = errors.New("room4meetingus: the stage kept changing while viewers were updated")

// errReceiveSlots: an entitled on-air person holds a credential of a device
// slot other than 1. A binding that admits viewers allows one device per
// person (checkDecision), so the receive list names slot 1 only; anything
// else would let a second device of the person go unlisted, or be listed by
// guess. Fail closed: no list is built.
var errReceiveSlots = errors.New("room4meetingus: an on-air person holds a device slot other than 1")

// errReceiveRead: a viewer's entry could not read the stage, so its token
// cannot carry a receive list; the entry is abandoned (provider_unavailable).
var errReceiveRead = errors.New("room4meetingus: the stage could not be read for a viewer token")

// maxReceiveRounds bounds the read-presence-read rounds of one sync, and
// the resends after a verification found the list changed.
const maxReceiveRounds = 3

// ViewerReceive is the outcome of one SyncViewerReceive.
type ViewerReceive struct {
	// Idle: nothing to keep in sync: no room yet, or the current epoch's
	// gate is closing, closed or past ClosesAt. No provider call was made
	// after it was seen.
	Idle  bool
	Room  string // the provider room name
	Epoch int
	Rev   int // the stage revision of the last list built (0: no stage)
	// From is the receive list built (and sent, when Sent > 0); nil when
	// the sync failed before one was built.
	From p.ReceiveFrom
	// Viewers are the viewer sessions the list is for: present provider
	// sessions whose latest active credential is view-only.
	Viewers []string
	Sent    int // UpdateReceive calls made (0: no viewers, or failed before)
	// Attempted counts UpdateReceive calls begun, a failed one included: a
	// failed call may still have been applied by the provider.
	Attempted int
	// RecheckAt is when the list changes by itself: the running turn's
	// EndsAt, after which the caller is no longer entitled. Zero: never.
	RecheckAt time.Time
	// Entitled are the user ids of the people viewers should receive (the
	// on-air people entitled at the last read), sorted; non-nil (possibly
	// empty) once the entitlement was read, nil when it could not be. A
	// delayed retry (ReceiveRetryTask.Entitled) compares it to judge
	// whether the target narrowed, by a write or by time (a turn ending).
	Entitled []string
}

// receiveTarget is one read of the entitlement, judged at its read time.
type receiveTarget struct {
	epoch, rev int
	room       string
	view       stageView
	entitled   []string
	recheck    time.Time
}

// sortedEntitled is ViewerReceive.Entitled of the target: never nil.
func (a receiveTarget) sortedEntitled() []string {
	out := append(make([]string, 0, len(a.entitled)), a.entitled...)
	slices.Sort(out)
	return out
}

func (a receiveTarget) same(b receiveTarget) bool {
	return a.epoch == b.epoch && a.rev == b.rev && a.room == b.room && slices.Equal(a.entitled, b.entitled)
}

// receiveTarget reads the entitlement in its own read transaction. idle: no
// room, or a gate that is not open.
func (s *Service) receiveTarget(ctx context.Context, loc Location) (t receiveTarget, idle bool, err error) {
	var v stageView
	err = s.ro(ctx, func(ctx context.Context, tx dal.ReadTransaction) (err error) {
		v, err = s.readStageEntitlement(ctx, tx, loc)
		return err
	})
	switch {
	case errors.Is(err, c.ErrNoRoom):
		return t, true, nil
	case err != nil:
		return t, false, err
	}
	g := v.gate
	if g.Account != s.cf.account || g.Mode != string(s.cf.mode) {
		logus.Errorf(ctx, "meetingus viewer receive: epoch room belongs to another provider account or mode: session=%s epoch=%d", g.MeetingID, g.Epoch)
		return t, false, errProvider
	}
	now := s.now()
	if g.State != GateOpen || !now.Before(g.ClosesAt) {
		return t, true, nil
	}
	t = receiveTarget{epoch: v.room.CurrentEpoch, room: g.RoomName, view: v}
	if st := v.room.Stage; st != nil {
		t.rev = st.Rev
		if st.Turn != nil && now.Before(st.Turn.EndsAt) {
			t.recheck = st.Turn.EndsAt
		}
	}
	t.entitled, _ = v.split(now)
	return t, false, nil
}

// SyncViewerReceive makes every live view-only viewer of sub's room receive
// exactly the people on stage who are entitled to be broadcast. Order:
//  1. read the entitlement, then provider presence, then the entitlement
//     again; if the epoch, the stage revision or the entitled people moved,
//     start over (at most maxReceiveRounds times, else ErrStageMoving);
//  2. the viewer sessions are the present provider sessions whose latest
//     active credential is view-only. A session the gate cannot attribute is
//     never touched (it may be a sender);
//  3. ONE UpdateReceive for all of them, or none when there are no viewers;
//  4. verify by reading the entitlement again; if the list changed, send the
//     new one (at most maxReceiveRounds sends, else ErrStageMoving);
//  5. RecheckAt is the running turn's EndsAt.
//
// A room nobody entered, and a gate that is closing or closed, is a no-op
// (Idle). Every send is a full-state, idempotent set built from storage, so
// any number of instances may run it concurrently: the last applied wins,
// and every writer verifies after it sends. A presence error (a truncated
// listing included: viewers beyond the page would be missed) fails the sync.
//
// Like OnAirLayout it makes no caller check: only trusted host code (the
// worker) may call it.
func (s *Service) SyncViewerReceive(ctx context.Context, sub c.Subject) (ViewerReceive, error) {
	return s.syncViewerReceive(ctx, sub, nil)
}

// receiveKnown is what a worker last confirmed for a room: the list applied
// and the viewer sessions it was applied to.
type receiveKnown struct {
	room    string
	applied p.ReceiveFrom
	viewers []string
	at      time.Time // when it was confirmed by a send
}

// unchanged: the list built is the one confirmed, for viewers who all got
// it, so a send would change nothing. A session not seen before (a new
// viewer, possibly with a token minted from an older stage) always gets one.
func (k *receiveKnown) unchanged(room string, from p.ReceiveFrom, viewers []string) bool {
	if k == nil || k.room != room || k.applied == nil || !maps.Equal(k.applied, from) {
		return false
	}
	for _, v := range viewers {
		if !slices.Contains(k.viewers, v) {
			return false
		}
	}
	return true
}

// admitsViewers: sub is a room of a product this service binds whose kinds
// include view-only viewers, so SyncViewerReceive can apply to it.
func (s *Service) admitsViewers(sub c.Subject) bool {
	loc := subjectLocation(sub)
	return s.bound(loc) == nil && s.cf.products[loc.Product].Kinds.Admits(c.KindViewer)
}

// syncViewerReceive is SyncViewerReceive; with known, it sends nothing when
// the list and the viewers are what known confirmed (Sent 0, nothing to
// verify: the second read is current).
func (s *Service) syncViewerReceive(ctx context.Context, sub c.Subject, known *receiveKnown) (ViewerReceive, error) {
	loc := subjectLocation(sub)
	if err := s.bound(loc); err != nil {
		return ViewerReceive{}, err
	}
	ru, ok := s.cf.transport.(p.ReceiveUpdater)
	if !ok || !s.cf.products[loc.Product].Kinds.Admits(c.KindViewer) {
		return ViewerReceive{}, ErrInvalidRequest
	}
	var out ViewerReceive
rounds:
	for round := 0; round < maxReceiveRounds; round++ {
		t1, idle, err := s.receiveTarget(ctx, loc)
		if idle || err != nil {
			return ViewerReceive{Idle: idle}, err
		}
		out = ViewerReceive{Room: t1.room, Epoch: t1.epoch, Rev: t1.rev, RecheckAt: t1.recheck, Entitled: t1.sortedEntitled()}
		present, err := s.cf.transport.Presence(ctx, t1.room)
		if err != nil {
			return out, err
		}
		t2, idle, err := s.receiveTarget(ctx, loc)
		if idle || err != nil {
			return ViewerReceive{Idle: idle}, err
		}
		if !t1.same(t2) {
			continue
		}
		out.Entitled = t2.sortedEntitled()
		out.Viewers = viewerSessions(t2.view.gate, present)
		if out.From, err = receiveFrom(t2.view, t2.entitled, present); err != nil {
			return out, err
		}
		if len(out.Viewers) == 0 || known.unchanged(t2.room, out.From, out.Viewers) {
			return out, nil
		}
		for send := 0; ; send++ {
			out.Attempted++
			if err := ru.UpdateReceive(ctx, t2.room, out.Viewers, out.From); err != nil {
				return out, err
			}
			out.Sent++
			t3, idle, err := s.receiveTarget(ctx, loc)
			if idle || err != nil {
				out.Idle = idle
				return out, err
			}
			if t3.epoch != t2.epoch || t3.room != t2.room {
				continue rounds // a new epoch: its viewers are other sessions
			}
			from, err := receiveFrom(t3.view, t3.entitled, present)
			if err != nil {
				return out, err
			}
			out.Rev, out.RecheckAt, out.Entitled = t3.rev, t3.recheck, t3.sortedEntitled()
			if maps.Equal(from, out.From) {
				return out, nil
			}
			out.From = from
			if send+1 >= maxReceiveRounds {
				return out, ErrStageMoving
			}
		}
	}
	return out, ErrStageMoving
}

// viewerSessions are the present provider sessions whose latest active
// credential (the last in the ledger for that alias and slot, unretired and
// not superseded) is view-only. Sessions with no such credential are not
// viewers as far as the gate knows, and are left alone.
func viewerSessions(g *GateRecord, present []p.PresentParticipant) []string {
	var out []string
	for _, pp := range present {
		viewer := false
		for _, cr := range g.Credentials {
			if cr.active() && cr.Alias == pp.Alias.String() && cr.Slot == pp.Slot {
				viewer = cr.ViewOnly
			}
		}
		if viewer {
			out = append(out, pp.SessionID)
		}
	}
	return out
}

// receiveFrom is the receive list of a stage view: true for slot 1 of every
// entitled on-air person (viewer-admitting bindings allow one device per
// person; any other slot is refused with errReceiveSlots), then an explicit
// false for every other sending participant known, so the list holds whether
// the provider replaces or merges an update: present sessions that are not
// viewers first, then the rest of the stage, then every other participant of
// the gate who is not a viewer, up to p.MaxShowConnections entries. Someone
// left out by the cap is still not received (absent is no); only a provider
// that merges could keep an older "true" for them, and only someone once on
// air (who is listed before the cap is reached) ever had one.
func receiveFrom(v stageView, entitled []string, present []p.PresentParticipant) (p.ReceiveFrom, error) {
	g := v.gate
	from := p.ReceiveFrom{}
	for _, uid := range entitled {
		for _, cr := range g.Credentials {
			if cr.UserID == uid && cr.RetiredAt == nil && cr.Slot != 1 {
				return nil, errReceiveSlots
			}
		}
		if id, ok := slotOne(g, uid); ok {
			from[id] = true
		}
	}
	deny := func(id string) {
		if _, set := from[id]; !set && len(from) < p.MaxShowConnections {
			from[id] = false
		}
	}
	viewers := viewerSessions(g, present)
	for _, pp := range present {
		if !slices.Contains(viewers, pp.SessionID) {
			deny(pp.UserID)
		}
	}
	if st := v.room.Stage; st != nil && len(st.OnAir) <= c.MaxOnAir {
		for _, uid := range st.OnAir {
			if id, ok := slotOne(g, uid); ok {
				deny(id)
			}
		}
	}
	for _, pe := range g.Participants {
		if !pe.Pending && pe.currentKind().ViewOnly() {
			continue
		}
		if id, ok := slotOne(g, pe.UserID); ok {
			deny(id)
		}
	}
	return from, nil
}

// slotOne is the provider user id of the person's slot 1 in the epoch.
func slotOne(g *GateRecord, uid string) (string, bool) {
	pe, ok := g.participant(uid)
	if !ok {
		return "", false
	}
	alias, err := p.ParseAlias(pe.Alias)
	if err != nil {
		return "", false
	}
	return p.UserID(alias, 1), true
}
