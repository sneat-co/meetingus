package room4meetingus

import (
	"context"

	"github.com/dal-go/dalgo/dal"
	"github.com/dal-go/record"
	"github.com/dal-go/record/update"

	c "github.com/sneat-co/meetingus/backend/contract4meetingus"
)

var _ c.RoomCaptions = (*Service)(nil)

// PrepareCaptionInTx implements c.RoomCaptions. A change that leaves the
// caption as stored is accepted with nothing to write, whatever its Rev.
func (s *Service) PrepareCaptionInTx(ctx context.Context, tx dal.ReadwriteTransaction, ch c.CaptionChange) (c.AttendeeWrite, error) {
	if !validIDs(ch.UserID, ch.By) || (ch.Actor != c.CaptionSelf && ch.Actor != c.CaptionModerator) {
		return c.AttendeeWrite{}, ErrInvalidRequest
	}
	loc := subjectLocation(ch.Subject)
	if err := s.bound(loc); err != nil {
		return c.AttendeeWrite{}, err
	}
	stored, err := readAttendeeRW(ctx, tx, loc, ch.UserID)
	if err != nil {
		return c.AttendeeWrite{}, err
	}
	after := c.Attendee{}
	var cur *c.Caption
	if stored.data != nil {
		after = *stored.data
		cur = after.Caption
	}
	next, changed, err := ch.Apply(cur)
	if err != nil {
		return c.AttendeeWrite{}, err
	}
	if !changed {
		return c.NewAttendeeWrite(stored.data, stored.data, nil), nil
	}
	rev := 0
	if cur != nil {
		rev = cur.Rev
	}
	if ch.Rev != rev {
		return c.AttendeeWrite{}, c.ErrCaptionStale
	}
	now := s.now()
	next.Rev, next.UpdatedAt, next.UpdatedBy = rev+1, now, ch.By
	if ch.Action == c.CaptionRequestRejoin {
		next.RejoinRequestedAt = &now
	}
	after.Caption = &next
	fields := []update.Update{update.ByFieldName("caption", after.Caption)}
	return c.NewAttendeeWrite(stored.data, &after, func(ctx context.Context, tx dal.ReadwriteTransaction) error {
		return stored.read.write(ctx, tx, after, fields)
	}), nil
}

// SetCaption implements c.RoomCaptions.
func (s *Service) SetCaption(ctx context.Context, ch c.CaptionChange) (*c.Attendee, error) {
	var w c.AttendeeWrite
	err := s.rw(ctx, func(ctx context.Context, tx dal.ReadwriteTransaction) (err error) {
		if w, err = s.PrepareCaptionInTx(ctx, tx, ch); err != nil {
			return err
		}
		return w.Apply(ctx, tx)
	})
	return w.Attendee, err
}

type attendeeRW struct {
	read attendeeRead
	data *c.Attendee // nil when there is none
}

func readAttendeeRW(ctx context.Context, tx dal.ReadSession, loc Location, userID string) (attendeeRW, error) {
	at := newAttendeeRead(loc, userID)
	if err := tx.GetMulti(ctx, []record.Record{at.rec}); err != nil {
		return attendeeRW{}, err
	}
	return attendeeRW{read: at, data: at.stored()}, nil
}

// captionLabel is the display label an entry token carries: the caption's
// effective line (c.Caption.Effective), else the product's default label
// (sanitised). It refuses while the person rejects the moderator's line,
// and refuses a stored caption that breaks its limits (corrupt data must
// not reach a token).
func captionLabel(a *c.Attendee, productDefault string) (string, c.Reason) {
	if a != nil && a.Caption != nil {
		if a.Caption.Validate() != nil {
			return "", c.ReasonCaptionInvalid
		}
		line, mayEnter := a.Caption.Effective()
		if !mayEnter {
			return "", c.ReasonCaptionRejected
		}
		return line, ""
	}
	return c.SanitizeCaptionLine(productDefault), ""
}
