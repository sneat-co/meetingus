package contract4meetingus

import (
	"context"
	"errors"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/dal-go/dalgo/dal"
)

// MaxCaptionLine bounds a caption line (and the display label the room puts
// on a token), in characters. It may tighten once the stream label spike
// (F-S1) measures what fits on the picture.
const MaxCaptionLine = 48

// CaptionState is where the person and the moderator stand on the person's
// on-screen caption (Attendee.Caption).
type CaptionState string

const (
	// CaptionAgreed: Agreed is the line both accept.
	CaptionAgreed CaptionState = "agreed"
	// CaptionAwaitingUser: the moderator proposed ModeratorLine; the person
	// has not answered. Agreed is unchanged meanwhile.
	CaptionAwaitingUser CaptionState = "awaiting-user"
	// CaptionAwaitingModerator: the person answered a pending moderator line
	// with their own UserLine; the moderator has not answered.
	CaptionAwaitingModerator CaptionState = "awaiting-moderator"
	// CaptionRejectedByUser: the person rejected ModeratorLine; their UserLine
	// stands as the counter-proposal. The person is NOT admitted to the room
	// until both agree (ReasonCaptionRejected), but a person already in the
	// call is never removed by it.
	CaptionRejectedByUser CaptionState = "rejected-by-user"
)

// Caption is Attendee.Caption: the person's on-screen line as the person
// and the moderator proposed it, and the agreed one. The default line (the
// product's display title, else full name, else user id) is never stored:
// the product passes it at entry (EnterRequest.DisplayLabel).
type Caption struct {
	UserLine      string       `json:"userLine,omitempty" firestore:"userLine,omitempty"`
	ModeratorLine string       `json:"moderatorLine,omitempty" firestore:"moderatorLine,omitempty"`
	Agreed        string       `json:"agreed,omitempty" firestore:"agreed,omitempty"`
	State         CaptionState `json:"state" firestore:"state"`
	Rev           int          `json:"rev" firestore:"rev"`
	UpdatedAt     time.Time    `json:"updatedAt" firestore:"updatedAt"`
	UpdatedBy     string       `json:"updatedBy" firestore:"updatedBy"`
}

// ErrCaptionInvalid: a stored or proposed caption breaks its limits.
var ErrCaptionInvalid = errors.New("meetingus: invalid caption")

// Validate checks the stored caption: each line valid (ValidCaptionLine or
// empty), a known state, a positive rev, and UpdatedBy set.
func (c Caption) Validate() error {
	for _, l := range []string{c.UserLine, c.ModeratorLine, c.Agreed} {
		if l != "" && !ValidCaptionLine(l) {
			return ErrCaptionInvalid
		}
	}
	switch c.State {
	case CaptionAgreed, CaptionAwaitingUser, CaptionAwaitingModerator, CaptionRejectedByUser:
	default:
		return ErrCaptionInvalid
	}
	if c.Rev < 1 || c.UpdatedBy == "" || c.UpdatedAt.IsZero() {
		return ErrCaptionInvalid
	}
	return nil
}

// ValidCaptionLine: 1..MaxCaptionLine characters of valid UTF-8, no control
// or line/paragraph separator characters, and no leading or trailing space.
func ValidCaptionLine(s string) bool {
	return s != "" && utf8.ValidString(s) && utf8.RuneCountInString(s) <= MaxCaptionLine &&
		strings.IndexFunc(s, captionBreaking) < 0 && strings.TrimSpace(s) == s
}

func captionBreaking(r rune) bool { return unicode.IsControl(r) || r == ' ' || r == ' ' }

// SanitizeCaptionLine makes a caption-safe line from free text (a product's
// default label): control and separator characters become spaces, runs of
// spaces collapse, the ends are trimmed and the result is cut to
// MaxCaptionLine characters. Invalid UTF-8 gives "".
func SanitizeCaptionLine(s string) string {
	if !utf8.ValidString(s) {
		return ""
	}
	s = strings.Join(strings.FieldsFunc(s, func(r rune) bool { return unicode.IsSpace(r) || captionBreaking(r) }), " ")
	if r := []rune(s); len(r) > MaxCaptionLine {
		s = strings.TrimSpace(string(r[:MaxCaptionLine]))
	}
	return s
}

// CaptionActor is who changes a caption. Whether the caller may act as
// CaptionModerator (a host or moderator of the meeting) or as CaptionSelf
// (the person the caption belongs to) is the PRODUCT's authorization; the
// room trusts the actor it is given.
type CaptionActor string

const (
	CaptionSelf      CaptionActor = "self"
	CaptionModerator CaptionActor = "moderator"
)

// CaptionAction is a caption change.
type CaptionAction string

const (
	// CaptionSetLine proposes Line: the person's own line (CaptionSelf) or the
	// moderator's (CaptionModerator).
	CaptionSetLine CaptionAction = "set-line"
	// CaptionAccept accepts the other side's line: the person accepts
	// ModeratorLine, the moderator accepts UserLine.
	CaptionAccept CaptionAction = "accept"
	// CaptionReject: the person rejects ModeratorLine (moderators propose
	// another line instead).
	CaptionReject CaptionAction = "reject"
)

// ErrCaptionStale: Rev is not the caption's current rev (someone changed it
// since the caller read it). Read it again and answer the current state.
var ErrCaptionStale = errors.New("meetingus: caption changed since it was read")

// ErrCaptionTransition: the action does not apply in the caption's state
// (for example accepting when nothing is pending).
var ErrCaptionTransition = errors.New("meetingus: caption change does not follow from the stored caption")

// CaptionChange is one caption change of UserID's caption, by By acting as
// Actor. Rev is the caption rev the caller answers (0 when there is no
// caption yet). A change that leaves the stored caption as it is succeeds
// whatever Rev is (a retried change is idempotent); any other change with a
// stale Rev is ErrCaptionStale.
//
// Transitions (state before -> after; "pending moderator line" = state
// awaiting-user, awaiting-moderator or rejected-by-user):
//   - self set-line L: none/agreed -> agreed, Agreed = UserLine = L;
//     awaiting-user -> awaiting-moderator, UserLine = L; awaiting-moderator and
//     rejected-by-user keep their state, UserLine = L.
//   - moderator set-line L: any -> awaiting-user, ModeratorLine = L, Agreed
//     unchanged; when L equals the current Agreed, or the UserLine the person
//     proposes, it is agreed at once (Agreed = L).
//   - self accept: with a pending moderator line -> agreed, Agreed = ModeratorLine.
//   - self reject: awaiting-user or awaiting-moderator -> rejected-by-user.
//   - moderator accept: with a UserLine and not agreed -> agreed, Agreed = UserLine.
//   - moderator reject: never (ErrCaptionTransition).
//
// Agreed changes only on agreement, so a disagreement never changes the line
// of someone already in the call, and never removes them.
type CaptionChange struct {
	Subject
	UserID string
	By     string
	Actor  CaptionActor
	Action CaptionAction
	Line   string // set-line only
	Rev    int
}

// Apply returns the caption after ch, from cur (nil when there is none),
// without the rev check, UpdatedAt or UpdatedBy (the room sets them). changed
// is false when the result equals cur. Invalid input is ErrCaptionInvalid,
// an action that does not apply ErrCaptionTransition.
func (ch CaptionChange) Apply(cur *Caption) (next Caption, changed bool, err error) {
	var c Caption
	if cur != nil {
		c = *cur
	}
	pending := c.State == CaptionAwaitingUser || c.State == CaptionAwaitingModerator || c.State == CaptionRejectedByUser
	switch {
	case ch.Action == CaptionSetLine && !ValidCaptionLine(ch.Line), ch.Action != CaptionSetLine && ch.Line != "":
		return c, false, ErrCaptionInvalid
	case ch.Actor == CaptionSelf && ch.Action == CaptionSetLine:
		c.UserLine = ch.Line
		switch c.State {
		case CaptionAwaitingUser:
			c.State = CaptionAwaitingModerator
		case CaptionAwaitingModerator, CaptionRejectedByUser:
		default:
			c.State, c.Agreed = CaptionAgreed, ch.Line
		}
	case ch.Actor == CaptionModerator && ch.Action == CaptionSetLine:
		c.ModeratorLine, c.State = ch.Line, CaptionAwaitingUser
		if ch.Line == c.Agreed || (pending && ch.Line == c.UserLine) {
			c.State, c.Agreed = CaptionAgreed, ch.Line
		}
	case ch.Actor == CaptionSelf && ch.Action == CaptionAccept:
		if c.State == CaptionAgreed && c.Agreed == c.ModeratorLine {
			return c, false, nil // already accepted
		}
		if !pending {
			return c, false, ErrCaptionTransition
		}
		c.State, c.Agreed = CaptionAgreed, c.ModeratorLine
	case ch.Actor == CaptionSelf && ch.Action == CaptionReject:
		switch c.State {
		case CaptionRejectedByUser:
			return c, false, nil // already rejected
		case CaptionAwaitingUser, CaptionAwaitingModerator:
			c.State = CaptionRejectedByUser
		default:
			return c, false, ErrCaptionTransition
		}
	case ch.Actor == CaptionModerator && ch.Action == CaptionAccept:
		if c.State == CaptionAgreed && c.Agreed == c.UserLine && c.UserLine != "" {
			return c, false, nil // already accepted
		}
		if c.UserLine == "" || c.State == CaptionAgreed {
			return c, false, ErrCaptionTransition
		}
		c.State, c.Agreed = CaptionAgreed, c.UserLine
	case ch.Actor == CaptionModerator && ch.Action == CaptionReject:
		return c, false, ErrCaptionTransition
	default:
		return c, false, ErrCaptionInvalid
	}
	changed = cur == nil || c.UserLine != cur.UserLine || c.ModeratorLine != cur.ModeratorLine ||
		c.Agreed != cur.Agreed || c.State != cur.State
	return c, changed, nil
}

// RoomCaptions is the product's port to attendees' captions. Who may act as
// which CaptionActor is the product's authorization, decided before the call.
type RoomCaptions interface {
	// PrepareCaptionInTx reads the person's attendee record through tx and
	// writes nothing; Apply then writes Caption (field-level; the record is
	// created when absent) when the change changes it, with Rev+1, UpdatedAt
	// and UpdatedBy. Errors: ErrCaptionStale, ErrCaptionTransition,
	// ErrCaptionInvalid, or the room's invalid-request error for a bad
	// subject or ids.
	PrepareCaptionInTx(ctx context.Context, tx dal.ReadwriteTransaction, ch CaptionChange) (AttendeeWrite, error)
	// SetCaption is PrepareCaptionInTx and Apply in their own transaction. It
	// returns the stored record (nil when there is none).
	SetCaption(ctx context.Context, ch CaptionChange) (*Attendee, error)
}
