package room4meetingus

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/dal-go/dalgo/dal"
	"github.com/dal-go/record"

	c "github.com/sneat-co/meetingus/backend/contract4meetingus"
)

// ErrRoomIncomplete: the meeting has a room record, so somebody has entered it, but the
// gate or the locator of an epoch is missing. It is a c.ErrNoRoom, as it always was; only
// a c.ErrNoRoom that is not this one says that nobody has entered yet.
var ErrRoomIncomplete = fmt.Errorf("room4meetingus: a record of the room is missing: %w", c.ErrNoRoom)

func noRoomRecord(err error) bool {
	return errors.Is(err, c.ErrNoRoom) && !errors.Is(err, ErrRoomIncomplete)
}

// stageView is one read of who on a room's stored stage is entitled to be
// seen: the room record, its current epoch's gate, and the on-air people
// left out by a revocation or by their broadcast consent. It is the single
// definition of "entitled on air" shared by the stream picture (OnAirLayout)
// and what view-only viewers receive (SyncViewerReceive, Enter).
type stageView struct {
	room *RoomRecord
	gate *GateRecord
	// excluded: on-air user ids revoked (C3) or not broadcast-eligible.
	excluded map[string]bool
}

// readStageEntitlement reads, in tx, the room record of loc, its current
// epoch's gate and, for every on-air person, their revocation and attendee
// record (broadcast consent, removal). A room without a record is c.ErrNoRoom,
// one without its gate ErrRoomIncomplete. It does not judge the gate (account, state): callers do.
// Call it before any write in a read-write transaction.
func (s *Service) readStageEntitlement(ctx context.Context, tx dal.ReadSession, loc Location) (stageView, error) {
	binding := s.cf.products[loc.Product]
	showRoom := binding.Room == RoomShow
	v := stageView{room: &RoomRecord{}, gate: &GateRecord{}, excluded: map[string]bool{}}
	rec := record.NewRecordWithData(RoomKey(loc), v.room)
	if err := tx.GetMulti(ctx, []record.Record{rec}); err != nil {
		return v, err
	}
	if !rec.Exists() {
		return v, c.ErrNoRoom
	}
	recs := []record.Record{record.NewRecordWithData(EpochKey(loc, v.room.CurrentEpoch), v.gate)}
	var revocations []record.Record
	var attendees []attendeeRead
	if v.room.Stage != nil && len(v.room.Stage.OnAir) <= c.MaxOnAir {
		for _, uid := range v.room.Stage.OnAir {
			rev := record.NewRecordWithData(RevocationKey(loc, uid), &RevocationRecord{})
			revocations = append(revocations, rev)
			recs = append(recs, rev)
			a := newAttendeeRead(loc, uid)
			attendees = append(attendees, a)
			recs = append(recs, a.rec)
		}
	}
	if err := tx.GetMulti(ctx, recs); err != nil {
		return v, err
	}
	if !recs[0].Exists() {
		return v, ErrRoomIncomplete
	}
	for i, r := range revocations {
		if r.Exists() {
			v.excluded[v.room.Stage.OnAir[i]] = true
		}
	}
	for i, a := range attendees {
		uid := v.room.Stage.OnAir[i]
		isCaller := v.room.Stage.Turn != nil && v.room.Stage.Turn.UserID == uid
		if !broadcastEligible(a.stored(), showRoom || binding.RequireBroadcastConsent || isCaller) {
			v.excluded[uid] = true
		}
	}
	return v, nil
}

// split divides the stored on-air list at now into the entitled people, in
// stage order, and the removed ones: revoked, without broadcast consent
// (excluded), the caller whose turn has ended, ejected from the epoch, or
// never on air (a viewer, or a person not yet revealed: GateRecord.offAir).
// A stage over c.MaxOnAir (never read further) or no stage entitles nobody.
func (v stageView) split(now time.Time) (entitled, removed []string) {
	st := v.room.Stage
	if st == nil || len(st.OnAir) > c.MaxOnAir {
		return nil, nil
	}
	turnOver := st.Turn != nil && !now.Before(st.Turn.EndsAt)
	for _, uid := range st.OnAir {
		if v.excluded[uid] || turnOver && st.Turn.UserID == uid || v.gate.ejectionOf(uid) >= 0 || v.gate.offAir(uid) {
			removed = append(removed, uid)
			continue
		}
		entitled = append(entitled, uid)
	}
	return entitled, removed
}
