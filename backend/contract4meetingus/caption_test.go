package contract4meetingus

import (
	"errors"
	"strings"
	"testing"
	"time"
)

const (
	uLine = "Alex, AskStage host"
	mLine = "Alex Smith, founder"
)

func capt(state CaptionState, user, mod, agreed string) *Caption {
	return &Caption{State: state, UserLine: user, ModeratorLine: mod, Agreed: agreed, Rev: 1}
}

// TestCaptionTransitions: every (state, actor, action) pair.
func TestCaptionTransitions(t *testing.T) {
	set := func(a CaptionActor, l string) CaptionChange {
		return CaptionChange{Actor: a, Action: CaptionSetLine, Line: l}
	}
	act := func(a CaptionActor, x CaptionAction) CaptionChange { return CaptionChange{Actor: a, Action: x} }
	const other = "Someone else"
	for _, tc := range []struct {
		name    string
		cur     *Caption
		ch      CaptionChange
		want    *Caption // nil: error
		err     error
		changed bool
	}{
		// self set-line
		{"self set, none", nil, set(CaptionSelf, uLine), capt(CaptionAgreed, uLine, "", uLine), nil, true},
		{"self set, agreed, no moderator line", capt(CaptionAgreed, other, "", other), set(CaptionSelf, uLine), capt(CaptionAgreed, uLine, "", uLine), nil, true},
		{"self set, agreed on moderator line", capt(CaptionAgreed, "", mLine, mLine), set(CaptionSelf, uLine), capt(CaptionAwaitingModerator, uLine, mLine, mLine), nil, true},
		{"self set = moderator line", capt(CaptionAwaitingUser, other, mLine, other), set(CaptionSelf, mLine), capt(CaptionAgreed, mLine, mLine, mLine), nil, true},
		{"self set, awaiting-user", capt(CaptionAwaitingUser, "", mLine, ""), set(CaptionSelf, uLine), capt(CaptionAwaitingModerator, uLine, mLine, ""), nil, true},
		{"self set, awaiting-moderator", capt(CaptionAwaitingModerator, other, mLine, ""), set(CaptionSelf, uLine), capt(CaptionAwaitingModerator, uLine, mLine, ""), nil, true},
		{"self set, rejected", capt(CaptionRejectedByUser, other, mLine, ""), set(CaptionSelf, uLine), capt(CaptionRejectedByUser, uLine, mLine, ""), nil, true},
		{"self set again, agreed (no change)", capt(CaptionAgreed, uLine, "", uLine), set(CaptionSelf, uLine), capt(CaptionAgreed, uLine, "", uLine), nil, false},
		// moderator set-line
		{"mod set, none", nil, set(CaptionModerator, mLine), capt(CaptionAwaitingUser, "", mLine, ""), nil, true},
		{"mod set, agreed", capt(CaptionAgreed, uLine, "", uLine), set(CaptionModerator, mLine), capt(CaptionAwaitingUser, uLine, mLine, uLine), nil, true},
		{"mod set = agreed", capt(CaptionAgreed, uLine, "", uLine), set(CaptionModerator, uLine), capt(CaptionAgreed, uLine, uLine, uLine), nil, true},
		{"mod set = user counter", capt(CaptionRejectedByUser, uLine, mLine, ""), set(CaptionModerator, uLine), capt(CaptionAgreed, uLine, uLine, uLine), nil, true},
		{"mod set, awaiting-moderator", capt(CaptionAwaitingModerator, uLine, other, ""), set(CaptionModerator, mLine), capt(CaptionAwaitingUser, uLine, mLine, ""), nil, true},
		// self accept
		{"self accept, awaiting-user", capt(CaptionAwaitingUser, uLine, mLine, uLine), act(CaptionSelf, CaptionAccept), capt(CaptionAgreed, uLine, mLine, mLine), nil, true},
		{"self accept, awaiting-moderator", capt(CaptionAwaitingModerator, uLine, mLine, ""), act(CaptionSelf, CaptionAccept), capt(CaptionAgreed, uLine, mLine, mLine), nil, true},
		{"self accept, rejected", capt(CaptionRejectedByUser, uLine, mLine, ""), act(CaptionSelf, CaptionAccept), capt(CaptionAgreed, uLine, mLine, mLine), nil, true},
		{"self accept again", capt(CaptionAgreed, uLine, mLine, mLine), act(CaptionSelf, CaptionAccept), capt(CaptionAgreed, uLine, mLine, mLine), nil, false},
		{"self accept, agreed own line", capt(CaptionAgreed, uLine, "", uLine), act(CaptionSelf, CaptionAccept), nil, ErrCaptionTransition, false},
		{"self accept, none", nil, act(CaptionSelf, CaptionAccept), nil, ErrCaptionTransition, false},
		// self reject
		{"self reject, awaiting-user", capt(CaptionAwaitingUser, uLine, mLine, uLine), act(CaptionSelf, CaptionReject), capt(CaptionRejectedByUser, uLine, mLine, uLine), nil, true},
		{"self reject, awaiting-moderator", capt(CaptionAwaitingModerator, uLine, mLine, ""), act(CaptionSelf, CaptionReject), capt(CaptionRejectedByUser, uLine, mLine, ""), nil, true},
		{"self reject again", capt(CaptionRejectedByUser, uLine, mLine, ""), act(CaptionSelf, CaptionReject), capt(CaptionRejectedByUser, uLine, mLine, ""), nil, false},
		{"self reject, agreed", capt(CaptionAgreed, uLine, "", uLine), act(CaptionSelf, CaptionReject), nil, ErrCaptionTransition, false},
		{"self reject, none", nil, act(CaptionSelf, CaptionReject), nil, ErrCaptionTransition, false},
		// moderator accept
		{"mod accept, awaiting-moderator", capt(CaptionAwaitingModerator, uLine, mLine, ""), act(CaptionModerator, CaptionAccept), capt(CaptionAgreed, uLine, uLine, uLine), nil, true},
		{"mod accept, rejected", capt(CaptionRejectedByUser, uLine, mLine, ""), act(CaptionModerator, CaptionAccept), capt(CaptionAgreed, uLine, uLine, uLine), nil, true},
		{"mod accept, awaiting-user (withdraws own)", capt(CaptionAwaitingUser, uLine, mLine, ""), act(CaptionModerator, CaptionAccept), capt(CaptionAgreed, uLine, uLine, uLine), nil, true},
		{"mod accept again", capt(CaptionAgreed, uLine, uLine, uLine), act(CaptionModerator, CaptionAccept), capt(CaptionAgreed, uLine, uLine, uLine), nil, false},
		{"mod accept, no user line", capt(CaptionAwaitingUser, "", mLine, ""), act(CaptionModerator, CaptionAccept), nil, ErrCaptionTransition, false},
		{"mod accept, agreed other", capt(CaptionAgreed, uLine, mLine, mLine), act(CaptionModerator, CaptionAccept), nil, ErrCaptionTransition, false},
		{"mod accept, none", nil, act(CaptionModerator, CaptionAccept), nil, ErrCaptionTransition, false},
		// moderator reject
		{"mod reject", capt(CaptionAwaitingModerator, uLine, mLine, ""), act(CaptionModerator, CaptionReject), nil, ErrCaptionTransition, false},
		// invalid input
		{"bad line", nil, set(CaptionSelf, " padded"), nil, ErrCaptionInvalid, false},
		{"line on accept", capt(CaptionAwaitingUser, "", mLine, ""), CaptionChange{Actor: CaptionSelf, Action: CaptionAccept, Line: uLine}, nil, ErrCaptionInvalid, false},
		{"bad actor", nil, CaptionChange{Actor: "admin", Action: CaptionAccept}, nil, ErrCaptionInvalid, false},
		{"bad action", nil, CaptionChange{Actor: CaptionSelf, Action: "edit"}, nil, ErrCaptionInvalid, false},
	} {
		got, changed, err := tc.ch.Apply(tc.cur)
		if tc.want == nil {
			if !errors.Is(err, tc.err) {
				t.Errorf("%s: err %v", tc.name, err)
			}
			continue
		}
		tc.want.Rev = 0
		if tc.cur != nil {
			tc.want.Rev = tc.cur.Rev
		}
		if err != nil || changed != tc.changed || got != *tc.want {
			t.Errorf("%s: got %+v changed=%v err=%v; want %+v changed=%v", tc.name, got, changed, err, *tc.want, tc.changed)
		}
	}
}

func TestCaptionLineRules(t *testing.T) {
	for _, l := range []string{"a", uLine, strings.Repeat("ä", MaxCaptionLine), "Dr. O'Brien — host"} {
		if !ValidCaptionLine(l) {
			t.Errorf("%q refused", l)
		}
	}
	for _, l := range []string{"", " a", "a ", "a\nb", "a\tb", "a\u2028b", "\xff", strings.Repeat("a", MaxCaptionLine+1)} {
		if ValidCaptionLine(l) {
			t.Errorf("%q accepted", l)
		}
	}
	for in, want := range map[string]string{
		"  Alex \n Smith\t":                   "Alex Smith",
		"a\u2028b\u0007c":                     "a b c",
		"\xff":                                "",
		strings.Repeat("x", 47) + " yyy":      strings.Repeat("x", 47),
		strings.Repeat("ä", MaxCaptionLine+3): strings.Repeat("ä", MaxCaptionLine),
	} {
		if got := SanitizeCaptionLine(in); got != want || (got != "" && !ValidCaptionLine(got)) {
			t.Errorf("%q -> %q, want %q", in, got, want)
		}
	}
}

// A rejected moderator line can never come back: moderator sets M, the
// person rejects and proposes U, the moderator accepts U, the person edits
// U to U2: the effective line stays U (U2 awaits the moderator), never M.
func TestRejectedModeratorLineNeverReturns(t *testing.T) {
	steps := []CaptionChange{
		{Actor: CaptionModerator, Action: CaptionSetLine, Line: "M line"},
		{Actor: CaptionSelf, Action: CaptionReject},
		{Actor: CaptionSelf, Action: CaptionSetLine, Line: "U line"},
		{Actor: CaptionModerator, Action: CaptionAccept},
		{Actor: CaptionSelf, Action: CaptionSetLine, Line: "U2 line"},
	}
	var cur *Caption
	for i, ch := range steps {
		next, _, err := ch.Apply(cur)
		if err != nil {
			t.Fatalf("step %d: %v", i, err)
		}
		cur = &next
	}
	if line, ok := cur.Effective(); line != "U line" || !ok || cur.State != CaptionAwaitingModerator || cur.UserLine != "U2 line" {
		t.Fatalf("%+v", *cur)
	}
}

func TestCaptionEffective(t *testing.T) {
	for _, tc := range []struct {
		c     Caption
		line  string
		enter bool
	}{
		{*capt(CaptionAgreed, uLine, mLine, uLine), uLine, true},
		{*capt(CaptionAwaitingUser, uLine, mLine, uLine), mLine, true},
		{*capt(CaptionAwaitingModerator, uLine, mLine, ""), mLine, true},
		{*capt(CaptionRejectedByUser, uLine, mLine, ""), "", false},
	} {
		if l, e := tc.c.Effective(); l != tc.line || e != tc.enter {
			t.Errorf("%s: %q %v", tc.c.State, l, e)
		}
	}
}

func TestCaptionValidate(t *testing.T) {
	ok := Caption{UserLine: uLine, ModeratorLine: mLine, Agreed: uLine, State: CaptionAgreed, Rev: 1, UpdatedAt: time.Unix(1, 0), UpdatedBy: "u1"}
	if err := ok.Validate(); err != nil {
		t.Fatal(err)
	}
	for i, mut := range []func(*Caption){
		func(c *Caption) { c.UserLine = " x" },
		func(c *Caption) { c.State = "draft" },
		func(c *Caption) { c.Rev = 0 },
		func(c *Caption) { c.UpdatedBy = "" },
		func(c *Caption) { c.UpdatedAt = time.Time{} },
		func(c *Caption) { c.Agreed = "" },
		func(c *Caption) { c.State, c.ModeratorLine = CaptionAwaitingUser, "" },
	} {
		b := ok
		mut(&b)
		if !errors.Is(b.Validate(), ErrCaptionInvalid) {
			t.Errorf("case %d accepted", i)
		}
	}
	for _, s := range []CaptionState{CaptionAwaitingUser, CaptionAwaitingModerator, CaptionRejectedByUser} {
		b := ok
		b.State = s
		if b.Validate() != nil {
			t.Errorf("%s refused", s)
		}
	}
}

func TestCaptionRejectedIsRoomPolicy(t *testing.T) {
	if ReasonCaptionRejected.Class() != ClassPolicy || ReasonCaptionRejected.FromProduct() {
		t.Fatal(ReasonCaptionRejected.Class())
	}
}

func TestCaptionRequestRejoin(t *testing.T) {
	at := time.Unix(1800000000, 0)
	cur := &Caption{State: CaptionAgreed, UserLine: uLine, Agreed: uLine, Rev: 3, UpdatedAt: at, UpdatedBy: "mod1"}
	rj := CaptionChange{Actor: CaptionModerator, Action: CaptionRequestRejoin, By: "mod1", Rev: 3}
	next, changed, err := rj.Apply(cur)
	if err != nil || !changed || next != *cur {
		t.Fatal(next, changed, err)
	}
	// replay of the request that produced rev 3
	cur.RejoinRequestedAt = &at
	rj.Rev = 2
	if _, changed, err := rj.Apply(cur); err != nil || changed {
		t.Fatal(changed, err)
	}
	for _, ch := range []CaptionChange{
		{Actor: CaptionSelf, Action: CaptionRequestRejoin},
		{Actor: CaptionModerator, Action: CaptionRequestRejoin, Line: "x"},
	} {
		if _, _, err := ch.Apply(cur); err == nil {
			t.Fatalf("%+v accepted", ch)
		}
	}
	if _, _, err := rj.Apply(nil); !errors.Is(err, ErrCaptionTransition) {
		t.Fatal(err)
	}
	// never while the person rejects the moderator's line: reconnecting would
	// be refused, a server-caused kick
	rejected := Caption{State: CaptionRejectedByUser, UserLine: uLine, ModeratorLine: mLine, Rev: 3, UpdatedAt: at, UpdatedBy: "u1"}
	if rejected.CanRequestRejoin() {
		t.Fatal("rejected may not rejoin")
	}
	rj.Rev = 3
	if _, _, err := rj.Apply(&rejected); !errors.Is(err, ErrCaptionTransition) {
		t.Fatal(err)
	}
	for _, st := range []CaptionState{CaptionAgreed, CaptionAwaitingUser, CaptionAwaitingModerator} {
		if !(Caption{State: st}).CanRequestRejoin() {
			t.Fatal(st)
		}
	}
	// ValidateAt: nil, zero and near-now pass; far future fails
	ok := *cur
	for _, r := range []*time.Time{nil, {}, &at} {
		ok.RejoinRequestedAt = r
		if err := ok.ValidateAt(at); err != nil {
			t.Fatal(err)
		}
	}
	future := at.Add(CaptionClockSkew + time.Second)
	ok.RejoinRequestedAt = &future
	if !errors.Is(ok.ValidateAt(at), ErrCaptionInvalid) || ok.Validate() != nil {
		t.Fatal("future")
	}
	ok.State = "bad"
	if !errors.Is(ok.ValidateAt(at), ErrCaptionInvalid) {
		t.Fatal("invalid")
	}
}
