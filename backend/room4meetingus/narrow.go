package room4meetingus

// Narrow before the write (founder ruling L68, 2026-11-20, "Approve, accept
// the gap"). When a guest withdraws broadcast consent, or the host takes the
// guest off stage, the product (askstage) writes it, and that write can fail
// while reads keep working. Every reader then sees the old state: the
// viewer-receive worker and its retry derive the list from storage, entry
// tokens are minted from storage, and the guest's own connection is a full
// sender. So, BEFORE it writes, the product calls NarrowNow with the people
// the change removes: their live connections stop sending, and every
// view-only viewer stops receiving them, from the request's intent rather
// than from a read. The product then writes, and retries its write; the
// receive worker and the delayed receive retry stay the fail-closed
// backstop once the write lands.
//
// Accepted gap (i), a bounded window: until the write lands, storage still
// says the old thing. A later SyncViewerReceive (another instance's worker,
// a new viewer appearing, a delayed retry) builds the list from that stale
// state and can re-widen viewers to receive the excluded person again, and
// a re-entry of the excluded person is issued a sending token from the same
// stale state (their send revocation lasts for the session only). Both end
// when the product's write lands; calling NarrowNow again (the product's
// retry does) narrows once more, a re-entered session included.

import (
	"context"
	"errors"
	"slices"
	"time"

	"github.com/dal-go/dalgo/dal"
	"github.com/dal-go/record"
	"github.com/strongo/logus"

	c "github.com/sneat-co/meetingus/backend/contract4meetingus"
	p "github.com/sneat-co/meetingus/backend/provider4meetingus"
)

// Narrowing is the outcome of one NarrowNow.
type Narrowing struct {
	// Idle: nothing to narrow: no room yet, or the current epoch's gate is
	// closing, closed or past ClosesAt. No provider call was made.
	Idle bool
	// IdleWhy says which of these it is; "" when not Idle. It decides whether
	// "nothing to narrow" is also "nobody can be seen": see NarrowIdle.
	IdleWhy NarrowIdle
	Room    string // the provider room name
	Epoch   int
	// Revoked are the live sessions of the excluded people sent a send
	// revocation (p.SendRevoker), sorted; a failed call's sessions included.
	Revoked []string
	// Viewers are the view-only viewer sessions sent From (none for a
	// binding that admits no viewers).
	Viewers []string
	// From is the receive list sent to Viewers (nil when the binding admits
	// no viewers): today's entitlement minus the excluded people, or, when
	// FailClosed, nobody.
	From p.ReceiveFrom
	// FailClosed: the stage or consent records could not be read (or an
	// entitled person held a slot other than 1), so viewers were sent a list
	// that receives nobody.
	FailClosed bool
}

// NarrowIdle is why a Narrowing is Idle. Only NarrowNoRoom and NarrowClosed say that
// nobody can be seen.
type NarrowIdle string

const (
	// NarrowNoRoom: nobody has entered yet, so nobody can be connected.
	NarrowNoRoom NarrowIdle = "no_room"
	// NarrowClosing: the gate is closing, or past ClosesAt. Until the provider
	// room is confirmed gone people may still be connected, the excluded among
	// them, and this call did nothing about it. So it is no proof that they are out.
	NarrowClosing NarrowIdle = "closing"
	// NarrowClosed: the current epoch's provider room is confirmed gone, and everybody in
	// it with it. It says nothing of an earlier epoch's room.
	NarrowClosed NarrowIdle = "closed"
	// NarrowIncomplete: ErrRoomIncomplete. Nothing is known, and this call did nothing.
	NarrowIncomplete NarrowIdle = "incomplete"
)

// NarrowNow stops the people in exclude (user ids, 1..p.MaxShowConnections
// of them) being sent or received in sub's room, at once and without
// writing storage. It:
//
//  1. reads the room, its current gate and, when it can, the stage
//     entitlement (the same read as SyncViewerReceive);
//  2. reads provider presence;
//  3. sends every live session of an excluded person a send revocation
//     (p.SendRevoker.RevokeSend, in batches of p.MaxEjectIDs). Only the
//     excluded are touched: the host keeps sending unless the host is in
//     exclude;
//  4. when the binding admits viewers, sends every view-only viewer session
//     (UpdateReceive, the worker's full-state set, in batches of
//     p.MaxShowConnections) the list of today's entitlement MINUS the
//     excluded people. If the stage or consent records cannot be read, the
//     list receives nobody (fail closed).
//
// It never widens: the list is the narrower of the stored state and the
// exclusion, and a revocation only removes a right. It is idempotent: the
// same call may be repeated by any number of instances. A session that is
// no longer live (p.KindNotLive) or a room hosting no call (p.KindNotFound)
// is nothing to narrow, not a failure. It returns an error when a provider
// call failed (a truncated presence listing too: the sessions shown were
// still narrowed), and when the room and gate could not be read at all
// (nothing is known to call the provider with). Bad input, an unbound
// product, or a transport without p.SendRevoker is ErrInvalidRequest; a gate
// of another provider account or mode is refused like SyncViewerReceive's.
//
// The caller then writes the change whatever NarrowNow returned (no error
// here is a reason to skip the write), and keeps retrying the write: see the
// accepted gap in this file's header. Like SyncViewerReceive it makes no
// caller check: only trusted host code may call it.
func (s *Service) NarrowNow(ctx context.Context, sub c.Subject, exclude []string) (Narrowing, error) {
	loc := subjectLocation(sub)
	if err := s.bound(loc); err != nil {
		return Narrowing{}, err
	}
	sr, ok := s.cf.transport.(p.SendRevoker)
	if !ok || len(exclude) == 0 || len(exclude) > p.MaxShowConnections || !validIDs(exclude...) {
		return Narrowing{}, ErrInvalidRequest
	}
	v, full, err := s.narrowRead(ctx, loc)
	switch {
	case noRoomRecord(err):
		return Narrowing{Idle: true, IdleWhy: NarrowNoRoom}, nil
	case errors.Is(err, ErrRoomIncomplete):
		return Narrowing{Idle: true, IdleWhy: NarrowIncomplete}, nil
	case err != nil:
		return Narrowing{}, err
	}
	g := v.gate
	if g.Account != s.cf.account || g.Mode != string(s.cf.mode) {
		logus.Errorf(ctx, "meetingus narrow: epoch room belongs to another provider account or mode: session=%s epoch=%d", g.MeetingID, g.Epoch)
		return Narrowing{}, errProvider
	}
	now := s.now()
	switch {
	case g.State == GateClosed:
		return Narrowing{Idle: true, IdleWhy: NarrowClosed}, nil
	case g.State != GateOpen || !now.Before(g.ClosesAt):
		return Narrowing{Idle: true, IdleWhy: NarrowClosing}, nil
	}
	out := Narrowing{Room: g.RoomName, Epoch: v.room.CurrentEpoch}
	present, perr := s.cf.transport.Presence(ctx, out.Room)
	if perr != nil && !errors.Is(perr, p.ErrTruncated) {
		return out, perr
	}
	errs := []error{perr}
	for _, pp := range present {
		if pe, ok := g.participantByAlias(pp.Alias.String()); ok && slices.Contains(exclude, pe.UserID) {
			out.Revoked = append(out.Revoked, pp.SessionID)
		}
	}
	slices.Sort(out.Revoked)
	for batch := range slices.Chunk(out.Revoked, p.MaxEjectIDs) {
		errs = append(errs, nothingToNarrow(sr.RevokeSend(ctx, out.Room, batch...)))
	}
	if !s.cf.products[loc.Product].Kinds.Admits(c.KindViewer) {
		return out, errors.Join(errs...)
	}
	out.Viewers = viewerSessions(g, present)
	out.From, out.FailClosed = narrowedFrom(v, full, exclude, now, present)
	ru := s.cf.transport.(p.ReceiveUpdater) // New requires it of a viewer binding
	for batch := range slices.Chunk(out.Viewers, p.MaxShowConnections) {
		errs = append(errs, nothingToNarrow(ru.UpdateReceive(ctx, out.Room, batch, out.From)))
	}
	return out, errors.Join(errs...)
}

// narrowedFrom is the viewers' list of a narrowing: the stored entitlement
// minus exclude when the view is full and the list can be built, else
// (failClosed) a list that receives nobody, still naming every sender known
// with an explicit false.
func narrowedFrom(v stageView, full bool, exclude []string, now time.Time, present []p.PresentParticipant) (from p.ReceiveFrom, failClosed bool) {
	if full {
		entitled, _ := v.split(now)
		entitled = slices.DeleteFunc(entitled, func(uid string) bool { return slices.Contains(exclude, uid) })
		if from, err := receiveFrom(v, entitled, present); err == nil {
			return from, false
		}
	}
	from, _ = receiveFrom(v, nil, present) // nobody entitled: never errReceiveSlots
	return from, true
}

// nothingToNarrow: a session that is no longer live, or a room hosting no
// call, has nothing left to narrow.
func nothingToNarrow(err error) error {
	if errors.Is(err, p.ErrNotLive) || errors.Is(err, p.ErrNotFound) {
		return nil
	}
	return err
}

// narrowRead reads the stage entitlement (full) or, when that read fails,
// only the room record and its current gate: enough to find the provider
// room, the excluded people's aliases and the viewers, so a narrowing can
// still fail closed. A room or gate that cannot be read at all is the
// entitlement read's error.
func (s *Service) narrowRead(ctx context.Context, loc Location) (v stageView, full bool, err error) {
	err = s.ro(ctx, func(ctx context.Context, tx dal.ReadTransaction) (err error) {
		v, err = s.readStageEntitlement(ctx, tx, loc)
		return err
	})
	if err == nil || errors.Is(err, c.ErrNoRoom) {
		return v, err == nil, err
	}
	logus.Errorf(ctx, "meetingus narrow: the stage could not be read, viewers will receive nobody: %v", err)
	if s.ro(ctx, func(ctx context.Context, tx dal.ReadTransaction) (err error) {
		v, err = s.readRoomGate(ctx, tx, loc)
		return err
	}) != nil {
		return v, false, err
	}
	return v, false, nil
}

// readRoomGate reads loc's room record and its current epoch's gate, and
// nothing else (no entitlement: stageView.excluded stays empty). A room
// without a record is c.ErrNoRoom, one without its gate ErrRoomIncomplete.
func (s *Service) readRoomGate(ctx context.Context, tx dal.ReadSession, loc Location) (stageView, error) {
	v := stageView{room: &RoomRecord{}, gate: &GateRecord{}, excluded: map[string]bool{}}
	rec := record.NewRecordWithData(RoomKey(loc), v.room)
	if err := tx.GetMulti(ctx, []record.Record{rec}); err != nil {
		return v, err
	}
	if !rec.Exists() {
		return v, c.ErrNoRoom
	}
	gate := record.NewRecordWithData(EpochKey(loc, v.room.CurrentEpoch), v.gate)
	if err := tx.GetMulti(ctx, []record.Record{gate}); err != nil {
		return v, err
	}
	if !gate.Exists() {
		return v, ErrRoomIncomplete
	}
	return v, nil
}
