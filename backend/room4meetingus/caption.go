package room4meetingus

import (
	"context"
	"errors"
	"slices"
	"strings"

	"github.com/dal-go/dalgo/dal"
	"github.com/dal-go/record"
	"github.com/dal-go/record/update"

	"github.com/strongo/logus"

	c "github.com/sneat-co/meetingus/backend/contract4meetingus"
)

var (
	_ c.RoomCaptions      = (*Service)(nil)
	_ c.RoomCaptionLister = (*Service)(nil)
)

// MaxListedAttendees bounds the captions one ListCaptions reads: only
// attendee records WITH a caption are read and counted (records holding only
// consent or a removal are filtered out by the query). A room beyond it is
// refused (errTooManyAttendees) rather than answered with a partial list.
const MaxListedAttendees = 500

// errTooManyAttendees: the room has more than MaxListedAttendees captions,
// so ListCaptions cannot answer every stored caption.
var errTooManyAttendees = errors.New("room4meetingus: too many captions to list")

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

// ListCaptions implements c.RoomCaptionLister: one read-only query over the
// room's existing attendee collection (.../rooms/{id}/attendees, the records
// PrepareCaptionInTx writes) filtered on caption.rev > 0 (every stored
// caption has Rev >= 1). No other collection and no composite index: a
// single-field inequality on one subcollection uses Firestore's automatic
// single-field index.
func (s *Service) ListCaptions(ctx context.Context, sub c.Subject) ([]c.AttendeeCaption, error) {
	loc := subjectLocation(sub)
	if err := s.bound(loc); err != nil {
		return nil, err
	}
	var out []c.AttendeeCaption
	err := s.ro(ctx, func(ctx context.Context, tx dal.ReadTransaction) (err error) {
		out, err = listCaptions(ctx, tx, loc)
		return err
	})
	if errors.Is(err, errTooManyAttendees) {
		logus.Errorf(ctx, "meetingus captions: more than %d captions; captions not listed: session=%s", MaxListedAttendees, sub.MeetingID)
	}
	return out, err
}

// listCaptions reads up to MaxListedAttendees+1 attendee records of loc
// that have a caption, ordered by user id (the nil check stays as a guard).
func listCaptions(ctx context.Context, tx dal.ReadSession, loc Location) ([]c.AttendeeCaption, error) {
	q := dal.From(dal.NewCollectionRef(attendeesCollection, "", RoomKey(loc))).NewQuery().
		WhereField("caption.rev", dal.GreaterThen, 0).Limit(MaxListedAttendees + 1).
		SelectIntoRecord(func() record.Record { return record.NewRecordWithData(AttendeeKey(loc, ""), &AttendeeRecord{}) })
	reader, err := tx.ExecuteQueryToRecordsReader(ctx, q)
	if err != nil {
		return nil, err
	}
	defer func() { _ = reader.Close() }()
	out := []c.AttendeeCaption{}
	for n := 0; ; n++ {
		r, err := reader.Next()
		if errors.Is(err, dal.ErrNoMoreRecords) {
			break
		}
		if err != nil {
			return nil, err
		}
		if n == MaxListedAttendees {
			return nil, errTooManyAttendees
		}
		uid, _ := r.Key().ID.(string)
		if a := r.Data().(*AttendeeRecord); a.Caption != nil { // SelectIntoRecord above makes every row one
			out = append(out, c.AttendeeCaption{UserID: uid, Caption: *a.Caption})
		}
	}
	slices.SortFunc(out, func(a, b c.AttendeeCaption) int { return strings.Compare(a.UserID, b.UserID) })
	return out, nil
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
