package dailyfake

import (
	"net/http"
	"strings"
	"testing"
)

const (
	userA = "abcdefghijklmnopqrstuvwxyz012345-1" // a sender
	userB = "bcdefghijklmnopqrstuvwxyz0123456-1" // a sender
	userV = "cdefghijklmnopqrstuvwxyz01234567-1" // a viewer
)

// viewerPerms is a view-only token's permissions receiving byUserId.
func viewerPerms(byUserID string) string {
	return `{"hasPresence":true,"canSend":false,"canReceive":{"base":false,"byUserId":` + byUserID + `},"canAdmin":false}`
}

// joinWith mints a token with perms (and, for a viewer, media off) and joins.
func joinWith(t *testing.T, f *Fake, user, perms string, viewer bool) string {
	t.Helper()
	extra := ""
	if viewer {
		extra = `,"start_audio_off":true,"start_video_off":true`
	}
	st, body, _ := call(t, f, "POST", "/v1/meeting-tokens", tokenBody(roomName, user, extra, perms))
	if st != 200 {
		t.Fatal(st, body)
	}
	s, err := f.Join(roomName, body[len(`{"token":"`):len(body)-2])
	if err != nil {
		t.Fatal(err)
	}
	return s
}

// update sends one update-permissions body for the given session.
func update(t *testing.T, f *Fake, session, byUserID string) (int, string) {
	t.Helper()
	st, body, _ := call(t, f, "POST", "/v1/rooms/"+roomName+"/update-permissions",
		`{"data":{"`+session+`":{"hasPresence":true,"canSend":false,"canAdmin":false,"canReceive":{"base":false,"byUserId":`+byUserID+`}}}}`)
	return st, body
}

func showRoom(t *testing.T, opts ...Option) *Fake {
	t.Helper()
	f, _ := newFake(opts...)
	if st, b, _ := call(t, f, "POST", "/v1/rooms", createBody(roomName, 1800003600, 30, true)); st != 200 {
		t.Fatal(st, b)
	}
	return f
}

// The token's receive list holds from Join: a sender receives everyone, a
// viewer exactly its byUserId list (absent is no).
func TestReceivesFromToken(t *testing.T) {
	f := showRoom(t)
	a := joinWith(t, f, userA, okPerms, false)
	joinWith(t, f, userB, okPerms, false)
	v := joinWith(t, f, userV, viewerPerms(`{"`+userA+`":true}`), true)
	for _, tc := range []struct {
		session, sender string
		want            bool
	}{
		{a, userB, true}, {a, userV, true},
		{v, userA, true}, {v, userB, false},
		{"fake-session-99", userA, false}, // not live
	} {
		if got := f.Receives(tc.session, tc.sender); got != tc.want {
			t.Errorf("%s receives %s = %v", tc.session, tc.sender, got)
		}
	}
	if err := f.Leave(v); err != nil {
		t.Fatal(err)
	}
	if f.Receives(v, userA) {
		t.Fatal("a departed session receives")
	}
}

// An update changes a live viewer at once, without a reconnect; merge (the
// default) keeps entries it does not name, replace drops them.
func TestUpdatePermissionsMergeAndReplace(t *testing.T) {
	for _, tc := range []struct {
		name     string
		opts     []Option
		keptB    bool // userB, true before and absent from the second update
		explicit bool
	}{
		{"merge", nil, true, false},
		{"replace", []Option{WithPermissionUpdates(PermissionsReplace)}, false, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := showRoom(t, tc.opts...)
			joinWith(t, f, userA, okPerms, false)
			joinWith(t, f, userB, okPerms, false)
			v := joinWith(t, f, userV, viewerPerms(`{}`), true)
			if f.Receives(v, userA) || f.Receives(v, userB) {
				t.Fatal("receives before the update")
			}
			if st, b := update(t, f, v, `{"`+userA+`":true,"`+userB+`":true}`); st != 200 || b != `{"status":"sent"}` {
				t.Fatal(st, b)
			}
			if !f.Receives(v, userA) || !f.Receives(v, userB) {
				t.Fatal("update not applied")
			}
			update(t, f, v, `{"`+userA+`":true}`)
			if f.Receives(v, userB) != tc.keptB {
				t.Fatal("B after an update that leaves it out")
			}
			update(t, f, v, `{"`+userA+`":true,"`+userB+`":false}`) // an explicit false works either way
			if f.Receives(v, userB) || !f.Receives(v, userA) {
				t.Fatal("explicit false")
			}
		})
	}
}

// byParticipantId overrides byUserId for the sender's live session.
func TestReceivesByParticipantCascade(t *testing.T) {
	f := showRoom(t, WithPermissionUpdates(PermissionsReplace))
	a := joinWith(t, f, userA, okPerms, false)
	v := joinWith(t, f, userV, viewerPerms(`{}`), true)
	st, b, _ := call(t, f, "POST", "/v1/rooms/"+roomName+"/update-permissions",
		`{"data":{"`+v+`":{"hasPresence":true,"canSend":false,"canAdmin":false,"canReceive":{"base":true,"byUserId":{"`+userA+`":true},"byParticipantId":{"`+a+`":false}}}}}`)
	if st != 200 || f.Receives(v, userA) {
		t.Fatal(st, b, f.Receives(v, userA))
	}
	// merge also merges byParticipantId into a session that had none
	g := showRoom(t)
	a = joinWith(t, g, userA, okPerms, false)
	v = joinWith(t, g, userV, viewerPerms(`{}`), true)
	call(t, g, "POST", "/v1/rooms/"+roomName+"/update-permissions",
		`{"data":{"`+v+`":{"hasPresence":true,"canSend":false,"canAdmin":false,"canReceive":{"base":false,"byParticipantId":{"`+a+`":true}}}}}`)
	call(t, g, "POST", "/v1/rooms/"+roomName+"/update-permissions",
		`{"data":{"`+v+`":{"hasPresence":true,"canSend":false,"canAdmin":false,"canReceive":{"base":false,"byParticipantId":{"x":false}}}}}`)
	if !g.Receives(v, userA) {
		t.Fatal("merged byParticipantId")
	}
}

// Unknown session keys are ignored; the schema is strict; a room without
// a call is 404; faults apply like on every route.
func TestUpdatePermissionsRules(t *testing.T) {
	f := showRoom(t)
	path := "/v1/rooms/" + roomName + "/update-permissions"
	if st, _, _ := call(t, f, "POST", path, `{"data":{"s":{"hasPresence":true,"canSend":false,"canAdmin":false,"canReceive":{"base":false}}}}`); st != 404 {
		t.Fatal("no call", st)
	}
	if st, _, _ := call(t, f, "POST", "/v1/rooms/nope/update-permissions", `{}`); st != 404 {
		t.Fatal("no room", st)
	}
	joinWith(t, f, userA, okPerms, false)
	v := joinWith(t, f, userV, viewerPerms(`{}`), true)
	if st, b := update(t, f, "fake-session-77", `{"`+userA+`":true}`); st != 200 || b != `{"status":"sent"}` || f.Receives(v, userA) {
		t.Fatal("unknown session", st, b)
	}
	entry := func(fields string) string { return `{"data":{"` + v + `":{` + fields + `}}}` }
	const recv = `"canReceive":{"base":false,"byUserId":{}}`
	for i, body := range []string{
		`{`, `{}`, `{"data":{}}`, `{"data":{},"extra":1}`,
		entry(`"hasPresence":true,"canSend":false,"canAdmin":false`),                     // no canReceive
		entry(`"hasPresence":true,"canSend":false,"canAdmin":false,"canReceive":{}`),     // no base
		entry(`"hasPresence":true,"canSend":true,"canAdmin":false,` + recv),              // sending
		entry(`"hasPresence":true,"canSend":false,"canAdmin":true,` + recv),              // admin
		entry(`"hasPresence":false,"canSend":false,"canAdmin":false,` + recv),            // hidden
		entry(`"canSend":false,"canAdmin":false,` + recv),                                // no presence
		entry(`"hasPresence":true,"canAdmin":false,` + recv),                             // no send
		entry(`"hasPresence":true,"canSend":false,` + recv),                              // no admin
		entry(`"hasPresence":true,"canSend":false,"canAdmin":false,"x":1,` + recv),       // unknown field
		entry(`"hasPresence":true,"canSend":["video"],"canAdmin":false,` + recv),         // a media list
		entry(`"hasPresence":true,"canSend":false,"canAdmin":false,"canReceive":"none"`), // not an object
	} {
		if st, b, _ := call(t, f, "POST", path, body); st != 400 {
			t.Errorf("%d %s: %d %s", i, body, st, b)
		}
	}
	f.Inject("POST", path, Fault{Status: 500}, Fault{Drop: true, Apply: true})
	if st, _ := update(t, f, v, `{"`+userA+`":true}`); st != 500 || f.Receives(v, userA) {
		t.Fatal("injected refusal applied")
	}
	req := `{"data":{"` + v + `":{"hasPresence":true,"canSend":false,"canAdmin":false,"canReceive":{"base":false,"byUserId":{"` + userA + `":true}}}}}`
	hr, _ := http.NewRequest("POST", base+path, strings.NewReader(req))
	hr.Header.Set("Authorization", "Bearer "+f.APIKey())
	if _, err := f.Client().Do(hr); err == nil || !f.Receives(v, userA) {
		t.Fatal("dropped answer: applied, response lost", err)
	}
}

// The update fixture is served by the fake for the fixture's session.
func TestUpdatePermissionsFixtureServedByFake(t *testing.T) {
	f := showRoom(t)
	joinWith(t, f, userA, okPerms, false)
	joinWith(t, f, userB, okPerms, false)
	v := joinWith(t, f, userV, viewerPerms(`{}`), true)
	fx := loadFixture(t, "update_permissions")
	if v != "fake-session-3" {
		t.Fatal(v)
	}
	st, got, _ := call(t, f, fx.Request.Method, fx.Request.Path, string(fx.Request.Body))
	if st != fx.Response.Status {
		t.Fatal(st, got)
	}
	sameJSON(t, []byte(got), fx.Response.Body)
	if !f.Receives(v, "bcdefghijklmnopqrstuvwxyz0123456-1") || f.Receives(v, "cdefghijklmnopqrstuvwxyz01234567-1") || f.Receives(v, userA) {
		t.Fatal("fixture not applied")
	}
}
