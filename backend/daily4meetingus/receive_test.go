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

const aliasC = "cdefghijklmnopqrstuvwxyz01234567"

var receiveList = p.ReceiveFrom{aliasB + "-1": true, aliasC + "-1": false}

// The update matches its (provisional) fixture: keyed by session id, the
// viewer's full permissions, every sender listed.
func TestContractUpdatePermissions(t *testing.T) {
	c := mk(t, cfg(serving(t, loadFixture(t, "update_permissions"))))
	if err := c.UpdateReceive(context.Background(), room, []string{"fake-session-3"}, receiveList); err != nil {
		t.Fatal(err)
	}
}

// Bad input is refused before any HTTP call.
func TestUpdateReceiveRefusesBeforeHTTP(t *testing.T) {
	c := mk(t, cfg(rt(func(*http.Request) (*http.Response, error) {
		t.Fatal("no request may be sent")
		return nil, nil
	})))
	many := make([]string, p.MaxShowConnections+1)
	for i := range many {
		many[i] = "s" + strconv.Itoa(i)
	}
	for name, tc := range map[string]struct {
		room string
		ids  []string
		from p.ReceiveFrom
	}{
		"legacy room":      {legacy, []string{"s1"}, receiveList},
		"other mode":       {"as-grpl-abcdefghijklmnopqrstuvwxyz0123456789ABCD", []string{"s1"}, receiveList},
		"no sessions":      {room, nil, receiveList},
		"too many":         {room, many, receiveList},
		"bad session":      {room, []string{"a/../b"}, receiveList},
		"duplicate":        {room, []string{"s1", "s1"}, receiveList},
		"nil list":         {room, []string{"s1"}, nil},
		"group selector":   {room, []string{"s1"}, p.ReceiveFrom{"*": true}},
		"not a user id":    {room, []string{"s1"}, p.ReceiveFrom{"someone": true}},
		"empty session id": {room, []string{""}, receiveList},
	} {
		wantKind(t, c.UpdateReceive(context.Background(), tc.room, tc.ids, tc.from), p.KindInvalidRequest)
		_ = name
	}
}

// Only {"status":"sent"} confirms an update; HTTP errors keep their class.
func TestUpdateReceiveAnswers(t *testing.T) {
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
			err := c.UpdateReceive(context.Background(), room, []string{"s1"}, receiveList)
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

// The full-state update is retried like a read after a lost answer, a 5xx or
// a 429, and an outcome it cannot confirm stays unknown.
func TestUpdateReceiveRetries(t *testing.T) {
	answers := []func() (*http.Response, error){
		func() (*http.Response, error) { return nil, errors.New("lost") },
		func() (*http.Response, error) { return resp(503, `{}`), nil },
		func() (*http.Response, error) { return resp(429, `{}`, "Retry-After", "1"), nil },
		func() (*http.Response, error) { return resp(200, `{"status":"sent"}`), nil },
	}
	n := 0
	cf := cfg(rt(func(*http.Request) (*http.Response, error) { n++; return answers[n-1]() }))
	cf.Retries = 3
	var sleeps []time.Duration
	cf.Sleep = func(_ context.Context, d time.Duration) error { sleeps = append(sleeps, d); return nil }
	if err := mk(t, cf).UpdateReceive(context.Background(), room, []string{"s1"}, receiveList); err != nil || n != 4 {
		t.Fatal(err, n)
	}
	if len(sleeps) != 3 || sleeps[2] != time.Second {
		t.Fatal(sleeps)
	}

	// retries exhausted on a lost answer: unknown, never "unavailable"
	n = 0
	cf = cfg(rt(func(*http.Request) (*http.Response, error) { n++; return nil, errors.New("lost") }))
	cf.Retries, cf.Sleep = 1, func(context.Context, time.Duration) error { return nil }
	wantKind(t, mk(t, cf).UpdateReceive(context.Background(), room, []string{"s1"}, receiveList), p.KindUnknownOutcome)
	if n != 2 {
		t.Fatal(n)
	}

	// a definite refusal is not retried
	n = 0
	cf = cfg(rt(func(*http.Request) (*http.Response, error) { n++; return resp(400, `{}`), nil }))
	cf.Retries = 3
	wantKind(t, mk(t, cf).UpdateReceive(context.Background(), room, []string{"s1"}, receiveList), p.KindInvalidRequest)
	if n != 1 {
		t.Fatal(n)
	}
}
