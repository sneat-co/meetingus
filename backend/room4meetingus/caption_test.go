package room4meetingus

import (
	"context"
	"errors"
	"slices"
	"strings"
	"sync"
	"testing"

	c "github.com/sneat-co/meetingus/backend/contract4meetingus"
	p "github.com/sneat-co/meetingus/backend/provider4meetingus"
)

func captionOf(uid, by string, a c.CaptionActor, x c.CaptionAction, line string, rev int) c.CaptionChange {
	return c.CaptionChange{Subject: subject, UserID: uid, By: by, Actor: a, Action: x, Line: line, Rev: rev}
}

func (e *env) caption(ch c.CaptionChange) *c.Attendee {
	e.t.Helper()
	at, err := e.svc.SetCaption(e.ctx, ch)
	if err != nil {
		e.t.Fatal(err)
	}
	return at
}

// tokenRequests records every token request of e.
func tokenRequests(e *env) func() []p.TokenRequest {
	var mu sync.Mutex
	var reqs []p.TokenRequest
	e.tr.tokenOverride = func(r p.TokenRequest) (p.Credential, error) {
		mu.Lock()
		reqs = append(reqs, r)
		mu.Unlock()
		return e.tr.Transport.IssueEntryToken(context.Background(), r)
	}
	return func() []p.TokenRequest {
		mu.Lock()
		defer mu.Unlock()
		return slices.Clone(reqs)
	}
}

// The founder's flow: the moderator overwrites, the user rejects and stays
// out, the moderator accepts the user's line, and only then the user enters
// with it.
func TestCaptionNegotiationGatesEntry(t *testing.T) {
	e := newEnv(t)
	reqs := tokenRequests(e)
	at := e.caption(captionOf("u1", "u1", c.CaptionSelf, c.CaptionSetLine, "Alex, host", 0))
	if cp := at.Caption; cp.State != c.CaptionAgreed || cp.Agreed != "Alex, host" || cp.Rev != 1 || cp.UpdatedBy != "u1" || cp.UpdatedAt.IsZero() {
		t.Fatalf("%+v", cp)
	}
	at = e.caption(captionOf("u1", "mod1", c.CaptionModerator, c.CaptionSetLine, "Alex S.", 1))
	if cp := at.Caption; cp.State != c.CaptionAwaitingUser || cp.Agreed != "Alex, host" || cp.Rev != 2 || cp.UpdatedBy != "mod1" {
		t.Fatalf("%+v", cp)
	}
	e.caption(captionOf("u1", "u1", c.CaptionSelf, c.CaptionReject, "", 2))
	e.refusedWith("u1", 1, c.ReasonCaptionRejected)
	if got := e.attendee("u1").Caption; got.State != c.CaptionRejectedByUser || got.Rev != 3 {
		t.Fatalf("%+v", got)
	}
	e.caption(captionOf("u1", "mod1", c.CaptionModerator, c.CaptionAccept, "", 3))
	e.mustAdmit("u1", 2)
	if r := reqs(); len(r) != 1 || r[0].DisplayName != "Alex, host" {
		t.Fatalf("%+v", r)
	}
}

// Without a caption the token carries the product's default label,
// sanitised; with none at all, no name.
func TestEntryLabelDefaults(t *testing.T) {
	e := newEnv(t)
	reqs := tokenRequests(e)
	res, err := e.svc.Enter(e.ctx, EnterRequest{UserID: "u1", Location: loc, RequestID: rid(1), Role: c.RoleParticipant,
		DisplayLabel: "  Alex\n" + strings.Repeat("x", 60)})
	if err != nil || res.Outcome != OutcomeAdmitted {
		t.Fatal(err, res)
	}
	e.mustAdmit("u2", 2)
	r := reqs()
	if len(r) != 2 || r[0].DisplayName != c.SanitizeCaptionLine("Alex "+strings.Repeat("x", 60)) || r[1].DisplayName != "" ||
		len([]rune(r[0].DisplayName)) != c.MaxCaptionLine {
		t.Fatalf("%+v", r)
	}
}

// A pending moderator line does not hold anyone out; Agreed stays.
func TestCaptionPendingDoesNotBlock(t *testing.T) {
	e := newEnv(t)
	reqs := tokenRequests(e)
	e.caption(captionOf("u1", "mod1", c.CaptionModerator, c.CaptionSetLine, "Alex S.", 0))
	if _, err := e.svc.Enter(e.ctx, EnterRequest{UserID: "u1", Location: loc, RequestID: rid(1), Role: c.RoleParticipant, DisplayLabel: "Alex"}); err != nil {
		t.Fatal(err)
	}
	if r := reqs(); len(r) != 1 || r[0].DisplayName != "Alex" {
		t.Fatalf("%+v", r)
	}
}

func TestCaptionRevAndIdempotence(t *testing.T) {
	e := newEnv(t)
	set := captionOf("u1", "u1", c.CaptionSelf, c.CaptionSetLine, "Alex", 0)
	e.caption(set)
	e.caption(set) // the same change again: no change, stale rev accepted
	if got := e.attendee("u1").Caption; got.Rev != 1 {
		t.Fatalf("%+v", got)
	}
	if _, err := e.svc.SetCaption(e.ctx, captionOf("u1", "mod1", c.CaptionModerator, c.CaptionSetLine, "Alex S.", 0)); !errors.Is(err, c.ErrCaptionStale) {
		t.Fatal(err)
	}
	if _, err := e.svc.SetCaption(e.ctx, captionOf("u1", "u1", c.CaptionSelf, c.CaptionReject, "", 1)); !errors.Is(err, c.ErrCaptionTransition) {
		t.Fatal(err)
	}
	// a caption is added to an existing record field by field
	e.consent("u2", c.ConsentYes, "broadcast-v1")
	at := e.caption(captionOf("u2", "u2", c.CaptionSelf, c.CaptionSetLine, "Bo", 0))
	if at.Consents == nil || at.Caption.Agreed != "Bo" || e.attendee("u2").Consents == nil {
		t.Fatalf("%+v", at)
	}
}

func TestCaptionRefusesBadInput(t *testing.T) {
	e := newEnv(t)
	for _, ch := range []c.CaptionChange{
		captionOf("u 1", "u1", c.CaptionSelf, c.CaptionSetLine, "Alex", 0),
		captionOf("u1", "", c.CaptionSelf, c.CaptionSetLine, "Alex", 0),
		captionOf("u1", "u1", "admin", c.CaptionSetLine, "Alex", 0),
	} {
		if _, err := e.svc.SetCaption(e.ctx, ch); !errors.Is(err, ErrInvalidRequest) {
			t.Fatal(err)
		}
	}
	bad := captionOf("u1", "u1", c.CaptionSelf, c.CaptionSetLine, "Alex", 0)
	bad.Product = "unknown"
	if _, err := e.svc.SetCaption(e.ctx, bad); err == nil {
		t.Fatal("unbound")
	}
	if _, err := e.svc.SetCaption(e.ctx, captionOf("u1", "u1", c.CaptionSelf, c.CaptionSetLine, "two\nlines", 0)); !errors.Is(err, c.ErrCaptionInvalid) {
		t.Fatal(err)
	}
	e.noAttendeeWrites()
}

// A failed attendee read fails the caption change and the entry step.
func TestCaptionReadFailure(t *testing.T) {
	e := newEnv(t)
	boom := errors.New("boom")
	e.db.fault = func(op, key string) error {
		if op == "read" && strings.Contains(key, "/attendees/") {
			return boom
		}
		return nil
	}
	if _, err := e.svc.SetCaption(e.ctx, captionOf("u1", "u1", c.CaptionSelf, c.CaptionSetLine, "Alex", 0)); !errors.Is(err, boom) {
		t.Fatal(err)
	}
	if res := e.enter("u1", 1); res.Outcome != OutcomeRefused || res.Class != c.ClassService {
		t.Fatalf("%+v", res)
	}
}
