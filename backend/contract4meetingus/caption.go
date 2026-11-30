package contract4meetingus

import (
	"context"
	"errors"
	"time"

	"github.com/dal-go/dalgo/dal"
)

// MaxCaptionLine bounds a caption line (and the display label the room puts
// on a token), in grapheme clusters (user-perceived characters). It may tighten once the stream label spike
// (F-S1) measures what fits on the picture.
const MaxCaptionLine = 48

// CaptionState is where the person and the moderator stand on the person's
// on-screen caption (Attendee.Caption).
type CaptionState string

const (
	// CaptionAgreed: Agreed is the line both accept, and the effective one.
	CaptionAgreed CaptionState = "agreed"
	// CaptionAwaitingUser: the moderator set ModeratorLine. It is EFFECTIVE at
	// once (the moderator's version overwrites the person's); the person
	// accepts it or rejects it.
	CaptionAwaitingUser CaptionState = "awaiting-user"
	// CaptionAwaitingModerator: the person answered the moderator's line
	// with a counter-proposal (UserLine). The moderator's line stays
	// effective until the moderator accepts the person's line.
	CaptionAwaitingModerator CaptionState = "awaiting-moderator"
	// CaptionRejectedByUser: the person rejected ModeratorLine; their UserLine
	// is the counter-proposal. The person is NOT admitted to the room until
	// both agree (ReasonCaptionRejected), but a person already in the call
	// is never removed by it.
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
	// RejoinRequestedAt is set by a moderator's CaptionRequestRejoin ("Apply
	// now"): a signal to the person's own client to reconnect (about 15 s)
	// so its next token carries the effective line. Nobody is disconnected
	// by the server, and entry ignores it. Nil when never requested.
	//
	// Client contract: the field persists, so a client reconnects only when
	// RejoinRequestedAt is LATER than its current token's issue time (its
	// join time), never merely because the field is present. Each request
	// bumps Rev, so a person's answer in flight goes stale
	// (ErrCaptionStale): the UI re-reads the caption and retries.
	RejoinRequestedAt *time.Time `json:"rejoinRequestedAt,omitempty" firestore:"rejoinRequestedAt,omitempty"`
}

// CaptionClockSkew is how far in the future a stored RejoinRequestedAt may
// be (ValidateAt).
const CaptionClockSkew = 2 * time.Minute

// ErrCaptionInvalid: a stored or proposed caption breaks its limits.
var ErrCaptionInvalid = errors.New("meetingus: invalid caption")

// Validate checks the stored caption: each line valid (ValidCaptionLine or
// empty), a known state with the line it needs (Agreed when agreed,
// ModeratorLine otherwise), a positive rev, UpdatedAt and UpdatedBy set.
func (c Caption) Validate() error {
	for _, l := range []string{c.UserLine, c.ModeratorLine, c.Agreed} {
		if l != "" && !ValidCaptionLine(l) {
			return ErrCaptionInvalid
		}
	}
	switch c.State {
	case CaptionAgreed:
		if c.Agreed == "" {
			return ErrCaptionInvalid
		}
	case CaptionAwaitingUser, CaptionAwaitingModerator, CaptionRejectedByUser:
		if c.ModeratorLine == "" {
			return ErrCaptionInvalid
		}
	default:
		return ErrCaptionInvalid
	}
	if c.Rev < 1 || c.UpdatedBy == "" || c.UpdatedAt.IsZero() {
		return ErrCaptionInvalid
	}
	return nil
}

// ValidateAt is Validate plus RejoinRequestedAt: nil, zero, or not after
// now + CaptionClockSkew. It is a reader-side helper for products that read
// the attendee record (the room stamps the field with its own clock and does
// not call it). Entry uses Validate only: the rejoin request is a client
// signal and never affects admission or the token.
func (c Caption) ValidateAt(now time.Time) error {
	if err := c.Validate(); err != nil {
		return err
	}
	if r := c.RejoinRequestedAt; r != nil && !r.IsZero() && r.After(now.Add(CaptionClockSkew)) {
		return ErrCaptionInvalid
	}
	return nil
}

// CanRequestRejoin reports whether a rejoin request may be sent: only when
// the person may enter (Effective's mayEnter). While they reject the
// moderator's line, reconnecting would be refused (ReasonCaptionRejected),
// so a request would amount to a server-caused kick.
func (c Caption) CanRequestRejoin() bool {
	_, mayEnter := c.Effective()
	return mayEnter
}

// Effective is the line the person is shown with, and whether they may
// enter: Agreed when agreed; the moderator's line while the person has not
// answered it or proposes another (awaiting-user, awaiting-moderator);
// nothing, and no entry, while the person rejects it (rejected-by-user).
// It is the one place this rule lives. A label change reaches the stream
// only with a new entry token (the person rejoins); nobody is removed.
func (c Caption) Effective() (line string, mayEnter bool) {
	switch c.State {
	case CaptionAgreed:
		return c.Agreed, true
	case CaptionRejectedByUser:
		return "", false
	}
	return c.ModeratorLine, true
}

// ValidCaptionLine is ValidLine with MaxCaptionLine: NFC, no
// control, format or separator characters (a zero-width joiner only inside
// an emoji), no leading or trailing space, at least one letter or digit, at
// most MaxCaptionLine grapheme clusters.
func ValidCaptionLine(s string) bool { return ValidLine(s, MaxCaptionLine) }

// SanitizeCaptionLine makes a valid caption line from free text (a
// product's default label), or "" (SanitizeLine).
func SanitizeCaptionLine(s string) string { return SanitizeLine(s, MaxCaptionLine) }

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
	// CaptionRequestRejoin (moderator only, "Apply now"): stamps
	// RejoinRequestedAt so the person's client reconnects itself and picks
	// up the effective line. It never changes the lines or the state, needs
	// an existing caption, and is refused (ErrCaptionTransition) while the
	// person may not enter (Caption.CanRequestRejoin). Sent again with the rev it produced (Rev =
	// current rev - 1, the last change being this moderator's request) it is
	// a no-op.
	CaptionRequestRejoin CaptionAction = "request-rejoin"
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
// stale Rev is ErrCaptionStale. Line is NFC-normalised before it is checked.
//
// Transitions (the founder's rule: "Moderators version overwrites user
// version but user can reject it and then does not join until both agreed -
// either moderator accepts user's line or user accepts moderator's line"):
//   - self set-line L with no ModeratorLine: agreed, Agreed = UserLine = L.
//   - self set-line L once a ModeratorLine exists: UserLine = L as a
//     counter-proposal; L equal to ModeratorLine is acceptance (agreed);
//     rejected-by-user stays rejected; otherwise awaiting-moderator.
//   - moderator set-line L: ModeratorLine = L, awaiting-user (effective at
//     once); L equal to the current Agreed, or to the person's pending
//     counter-proposal, is agreed at once.
//   - self accept (awaiting-user, awaiting-moderator, rejected-by-user):
//     agreed, Agreed = ModeratorLine.
//   - self reject (awaiting-user, awaiting-moderator): rejected-by-user.
//   - moderator accept (a UserLine, not agreed): agreed, Agreed =
//     ModeratorLine = UserLine (the rejected moderator line is gone).
//   - moderator reject: never (ErrCaptionTransition).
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
	line := NormalizeLine(ch.Line)
	pending := c.State == CaptionAwaitingUser || c.State == CaptionAwaitingModerator || c.State == CaptionRejectedByUser
	switch {
	case ch.Action == CaptionSetLine && !ValidCaptionLine(line), ch.Action != CaptionSetLine && ch.Line != "":
		return c, false, ErrCaptionInvalid
	case ch.Actor == CaptionSelf && ch.Action == CaptionSetLine:
		c.UserLine = line
		switch {
		case c.ModeratorLine == "", line == c.ModeratorLine:
			c.State, c.Agreed = CaptionAgreed, line
		case c.State != CaptionRejectedByUser:
			c.State = CaptionAwaitingModerator
		}
	case ch.Actor == CaptionModerator && ch.Action == CaptionSetLine:
		c.ModeratorLine, c.State = line, CaptionAwaitingUser
		if line == c.Agreed || (pending && line == c.UserLine) {
			c.State, c.Agreed = CaptionAgreed, line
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
		// The accepted line replaces the moderator's, so a later edit by the
		// person can never bring back a moderator line they rejected.
		c.State, c.Agreed, c.ModeratorLine = CaptionAgreed, c.UserLine, c.UserLine
	case ch.Actor == CaptionModerator && ch.Action == CaptionReject:
		return c, false, ErrCaptionTransition
	case ch.Action == CaptionRequestRejoin:
		if ch.Actor != CaptionModerator || cur == nil || !c.CanRequestRejoin() {
			return c, false, ErrCaptionTransition
		}
		r := c.RejoinRequestedAt
		replay := r != nil && r.Equal(c.UpdatedAt) && c.UpdatedBy == ch.By && ch.Rev == c.Rev-1
		return c, !replay, nil // the room stamps RejoinRequestedAt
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

// AttendeeCaption is one stored caption of a room: the person's user id and
// their caption exactly as stored.
type AttendeeCaption struct {
	UserID  string
	Caption Caption
}

// RoomCaptionLister is the read sibling of RoomCaptions: it lists the
// captions stored for a room (AskStage's ShowCaptions.List answers the
// STORED captions only; defaults are the product's).
type RoomCaptionLister interface {
	// ListCaptions reads the room's attendee records and answers every
	// stored caption, ordered by user id. An attendee without a caption is
	// left out; a room with none answers an empty list. Errors: the room's
	// invalid-request error for a bad subject, or a storage error.
	ListCaptions(ctx context.Context, s Subject) ([]AttendeeCaption, error)
}
