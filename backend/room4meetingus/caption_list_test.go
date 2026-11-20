package room4meetingus

import (
	"errors"
	"strconv"
	"strings"
	"testing"

	c "github.com/sneat-co/meetingus/backend/contract4meetingus"
)

// ListCaptions answers the stored captions only, ordered by user id: an
// attendee with consent but no caption is left out.
func TestListCaptionsLeavesOutAttendeesWithoutCaption(t *testing.T) {
	e := newEnv(t)
	if got, err := e.svc.ListCaptions(e.ctx, subject); err != nil || got == nil || len(got) != 0 {
		t.Fatalf("empty room: %v %v", got, err)
	}
	e.caption(captionOf("u2", "u2", c.CaptionSelf, c.CaptionSetLine, "Bea, guest", 0))
	e.caption(captionOf("u1", "u1", c.CaptionSelf, c.CaptionSetLine, "Alex, host", 0))
	if _, err := e.svc.SetConsent(e.ctx, c.ConsentChange{Subject: subject, UserID: "u3", Answer: c.ConsentYes, Wording: "broadcast-v1"}); err != nil {
		t.Fatal(err)
	}
	got, err := e.svc.ListCaptions(e.ctx, subject)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 || got[0].UserID != "u1" || got[0].Caption.Agreed != "Alex, host" || got[1].UserID != "u2" || got[1].Caption.Rev != 1 {
		t.Fatalf("%+v", got)
	}
}

func TestListCaptionsFailures(t *testing.T) {
	t.Run("unbound subject", func(t *testing.T) {
		e := newEnv(t)
		if _, err := e.svc.ListCaptions(e.ctx, c.Subject{Product: "other", SpaceID: space, MeetingID: meetingID}); err == nil {
			t.Fatal("no error")
		}
	})
	t.Run("query fails", func(t *testing.T) {
		e := newEnv(t)
		e.db.roQueryErr = errors.New("down")
		if _, err := e.svc.ListCaptions(e.ctx, subject); err == nil {
			t.Fatal("no error")
		}
	})
	t.Run("next fails", func(t *testing.T) {
		e := newEnv(t)
		e.caption(captionOf("u1", "u1", c.CaptionSelf, c.CaptionSetLine, "Alex", 0))
		e.db.roNextErr = errors.New("down")
		if _, err := e.svc.ListCaptions(e.ctx, subject); err == nil {
			t.Fatal("no error")
		}
	})
	t.Run("records without a caption are not counted", func(t *testing.T) {
		e := newEnv(t)
		for i := range MaxListedAttendees + 1 {
			if _, err := e.svc.SetConsent(e.ctx, c.ConsentChange{Subject: subject, UserID: "c" + strconv.Itoa(i), Answer: c.ConsentYes, Wording: "broadcast-v1"}); err != nil {
				t.Fatal(err)
			}
		}
		e.caption(captionOf("u1", "u1", c.CaptionSelf, c.CaptionSetLine, "Alex", 0))
		if got, err := e.svc.ListCaptions(e.ctx, subject); err != nil || len(got) != 1 {
			t.Fatal(len(got), err)
		}
	})
	t.Run("too many captions", func(t *testing.T) {
		e := newEnv(t)
		for i := range MaxListedAttendees + 1 {
			e.caption(captionOf("u"+strconv.Itoa(i), "mod1", c.CaptionModerator, c.CaptionSetLine, "x", 0))
		}
		if _, err := e.svc.ListCaptions(e.ctx, subject); !errors.Is(err, errTooManyAttendees) || !strings.Contains(logs.all(), "captions not listed") {
			t.Fatal(err)
		}
	})
}
