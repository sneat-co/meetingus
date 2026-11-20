package daily4meetingus

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"testing"
	"time"

	p "github.com/sneat-co/meetingus/backend/provider4meetingus"
)

// The revocation matches its (provisional) fixture: keyed by session id,
// canSend false and nothing else.
func TestContractRevokeSend(t *testing.T) {
	c := mk(t, cfg(serving(t, loadFixture(t, "revoke_send"))))
	if err := c.RevokeSend(context.Background(), room, "fake-session-2", "fake-session-4"); err != nil {
		t.Fatal(err)
	}
}

// Bad input is refused before any HTTP call.
func TestRevokeSendRefusesBeforeHTTP(t *testing.T) {
	c := mk(t, cfg(rt(func(*http.Request) (*http.Response, error) {
		t.Fatal("no request may be sent")
		return nil, nil
	})))
	many := make([]string, p.MaxEjectIDs+1)
	for i := range many {
		many[i] = "s" + strconv.Itoa(i)
	}
	for name, tc := range map[string]struct {
		room string
		ids  []string
	}{
		"legacy room": {legacy, []string{"s1"}},
		"other mode":  {"as-grpl-abcdefghijklmnopqrstuvwxyz0123456789ABCD", []string{"s1"}},
		"no sessions": {room, nil},
		"too many":    {room, many},
		"bad session": {room, []string{"a/../b"}},
		"duplicate":   {room, []string{"s1", "s1"}},
		"empty id":    {room, []string{""}},
	} {
		t.Run(name, func(t *testing.T) {
			wantKind(t, c.RevokeSend(context.Background(), tc.room, tc.ids...), p.KindInvalidRequest)
		})
	}
	// exactly the cap is accepted
	n := 0
	ok := mk(t, cfg(rt(func(*http.Request) (*http.Response, error) { n++; return resp(200, `{"status":"sent"}`), nil })))
	if err := ok.RevokeSend(context.Background(), room, many[:p.MaxEjectIDs]...); err != nil || n != 1 {
		t.Fatal(err, n)
	}
}

// Only {"status":"sent"} confirms a revocation; HTTP errors keep their class.
func TestRevokeSendAnswers(t *testing.T) {
	for _, tc := range []struct {
		name   string
		status int
		body   string
		kind   p.Kind // "" = success
	}{
		{"sent", 200, `{"status":"sent"}`, ""},
		{"other status", 200, `{"status":"queued"}`, p.KindUnknownOutcome},
		{"empty object", 200, `{}`, p.KindUnknownOutcome},
		{"not json", 200, `nope`, p.KindUnknownOutcome},
		{"server error", 500, `{}`, p.KindUnknownOutcome},
		{"no call", 404, `{"error":"not-found"}`, p.KindNotFound},
		{"refused", 400, `{"error":"invalid-request-error"}`, p.KindInvalidRequest},
		{"rate limited", 429, `{}`, p.KindRateLimited},
	} {
		t.Run(tc.name, func(t *testing.T) {
			c := mk(t, cfg(rt(func(*http.Request) (*http.Response, error) { return resp(tc.status, tc.body), nil })))
			err := c.RevokeSend(context.Background(), room, "s1")
			if tc.kind == "" {
				if err != nil {
					t.Fatal(err)
				}
				return
			}
			wantKind(t, err, tc.kind)
		})
	}
}

// The idempotent revocation is retried like a read; a definite refusal is not.
func TestRevokeSendRetries(t *testing.T) {
	answers := []func() (*http.Response, error){
		func() (*http.Response, error) { return nil, errors.New("lost") },
		func() (*http.Response, error) { return resp(503, `{}`), nil },
		func() (*http.Response, error) { return resp(200, `{"status":"sent"}`), nil },
	}
	n := 0
	cf := cfg(rt(func(*http.Request) (*http.Response, error) { n++; return answers[n-1]() }))
	cf.Retries = 3
	cf.Sleep = func(context.Context, time.Duration) error { return nil }
	if err := mk(t, cf).RevokeSend(context.Background(), room, "s1"); err != nil || n != 3 {
		t.Fatal(err, n)
	}
	n = 0
	cf = cfg(rt(func(*http.Request) (*http.Response, error) { n++; return resp(400, `{}`), nil }))
	cf.Retries = 3
	wantKind(t, mk(t, cf).RevokeSend(context.Background(), room, "s1"), p.KindInvalidRequest)
	if n != 1 {
		t.Fatal(n)
	}
}
