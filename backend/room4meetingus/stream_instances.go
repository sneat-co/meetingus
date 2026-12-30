package room4meetingus

import (
	"context"
	"errors"

	"github.com/dal-go/dalgo/dal"
	"github.com/dal-go/record"
	"github.com/strongo/logus"

	c "github.com/sneat-co/meetingus/backend/contract4meetingus"
	p "github.com/sneat-co/meetingus/backend/provider4meetingus"
)

// ErrNoStreamInstances: the transport does not implement
// p.StreamInstanceNamer, so the room's stream instances cannot be named.
var ErrNoStreamInstances = errors.New("room4meetingus: the provider cannot name stream instances")

// StreamInstances are the provider stream instance ids of a room's current
// provider room: Landscape (the instance rooms have always used) and
// Portrait (the vertical feed's). Both are named whether or not a stream
// runs; the caller decides which to show.
type StreamInstances struct {
	Room      string // the provider room name they belong to
	Landscape string
	Portrait  string
}

// StreamInstanceIDs names sub's stream instances. The provider room is
// resolved as the stream code resolves it (OnAirLayout): the current
// epoch's gate RoomName, refused when the gate belongs to another provider
// account or mode. The ids come from the transport (p.StreamInstanceNamer),
// the one source of the formula. Errors: c.ErrNoRoom before anyone entered,
// ErrInvalidRequest for a private conversation, ErrNoStreamInstances, or a
// storage error. Like OnAirLayout it makes no caller check: the host
// authorizes the caller first.
func (s *Service) StreamInstanceIDs(ctx context.Context, sub c.Subject) (StreamInstances, error) {
	loc := subjectLocation(sub)
	if err := s.bound(loc); err != nil {
		return StreamInstances{}, err
	}
	if s.cf.products[loc.Product].Room == RoomPrivateConversation {
		return StreamInstances{}, ErrInvalidRequest
	}
	namer, ok := s.cf.transport.(p.StreamInstanceNamer)
	if !ok {
		return StreamInstances{}, ErrNoStreamInstances
	}
	room, err := s.currentStreamRoom(ctx, loc)
	if err != nil {
		return StreamInstances{}, err
	}
	return StreamInstances{Room: room, Landscape: namer.StreamInstanceID(room, p.StreamLandscape),
		Portrait: namer.StreamInstanceID(room, p.StreamPortrait)}, nil
}

// currentStreamRoom is the provider room of loc's current epoch, whatever its
// state, refused when it belongs to another provider account or mode.
func (s *Service) currentStreamRoom(ctx context.Context, loc Location) (string, error) {
	var gate *GateRecord
	err := s.ro(ctx, func(ctx context.Context, tx dal.ReadTransaction) error {
		room := &RoomRecord{}
		rec := record.NewRecordWithData(RoomKey(loc), room)
		if err := tx.GetMulti(ctx, []record.Record{rec}); err != nil {
			return err
		}
		if !rec.Exists() || room.CurrentEpoch < 1 {
			return c.ErrNoRoom
		}
		var err error
		gate, _, err = readGate(ctx, tx, loc, room.CurrentEpoch)
		return err
	})
	if err != nil {
		return "", err
	}
	if gate.Account != s.cf.account || gate.Mode != string(s.cf.mode) {
		logus.Errorf(ctx, "meetingus stream instances: epoch room belongs to another provider account or mode: session=%s epoch=%d", gate.MeetingID, gate.Epoch)
		return "", errProvider
	}
	return gate.RoomName, nil
}
