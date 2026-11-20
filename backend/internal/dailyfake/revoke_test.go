package dailyfake

import (
	"maps"
	"slices"
	"testing"
)

const userC = "defghijklmnopqrstuvwxyz012345678-1" // another sender

// A send revocation ({"canSend": false} only) stops the named live sessions
// sending and leaves what they receive, and every other session, as it was.
// The fixture is served by the fake, and every applied call is recorded.
func TestRevokeSendFixtureServedByFake(t *testing.T) {
	for name, mode := range map[string]PermissionUpdates{"merge": PermissionsMerge, "replace": PermissionsReplace} {
		t.Run(name, func(t *testing.T) {
			f := showRoom(t, WithPermissionUpdates(mode))
			a := joinWith(t, f, userA, okPerms, false)
			b := joinWith(t, f, userB, okPerms, false)
			v := joinWith(t, f, userV, viewerPerms(`{"`+userA+`":true}`), true)
			c := joinWith(t, f, userC, okPerms, false)
			if b != "fake-session-2" || c != "fake-session-4" {
				t.Fatal(b, c)
			}
			if !f.Sends(a) || !f.Sends(b) || f.Sends(v) || !f.Sends(c) {
				t.Fatal("token send rights")
			}
			fx := loadFixture(t, "revoke_send")
			st, got, _ := call(t, f, fx.Request.Method, fx.Request.Path, string(fx.Request.Body))
			if st != fx.Response.Status {
				t.Fatal(st, got)
			}
			sameJSON(t, []byte(got), fx.Response.Body)
			if !f.Sends(a) || f.Sends(b) || f.Sends(c) || f.Sends(v) {
				t.Fatal("revocation not applied as named")
			}
			if !f.Receives(b, userA) || !f.Receives(v, userA) || f.Receives(v, userB) {
				t.Fatal("receive rights changed by a revocation")
			}
			// a view-only update afterwards is recorded too
			if st, _ := update(t, f, v, `{"`+userA+`":false}`); st != 200 {
				t.Fatal(st)
			}
			calls := f.PermissionCalls()
			want := []PermissionCall{
				{Room: roomName, Sessions: []string{b, c}, RevokeSend: true},
				{Room: roomName, Sessions: []string{v}, ByUserID: map[string]map[string]bool{v: {userA: false}}},
			}
			if len(calls) != 2 || !samePermissionCall(calls[0], want[0]) || !samePermissionCall(calls[1], want[1]) {
				t.Fatalf("%+v", calls)
			}
			// the log is a copy
			calls[0].Sessions[0], calls[1].ByUserID[v][userA] = "x", true
			if again := f.PermissionCalls(); !samePermissionCall(again[0], want[0]) || !samePermissionCall(again[1], want[1]) {
				t.Fatalf("%+v", again)
			}
		})
	}
}

func samePermissionCall(a, b PermissionCall) bool {
	if a.Room != b.Room || a.RevokeSend != b.RevokeSend || !slices.Equal(a.Sessions, b.Sessions) || (a.ByUserID == nil) != (b.ByUserID == nil) || len(a.ByUserID) != len(b.ByUserID) {
		return false
	}
	for k, v := range a.ByUserID {
		if !maps.Equal(v, b.ByUserID[k]) {
			return false
		}
	}
	return true
}

// A revocation naming no live session is applied to nobody (200); one mixed
// with a view-only update, or carrying anything but canSend false, is
// refused and not recorded; a session that is not live sends nothing.
func TestRevokeSendRules(t *testing.T) {
	f := showRoom(t)
	path := "/v1/rooms/" + roomName + "/update-permissions"
	if st, _, _ := call(t, f, "POST", path, `{"data":{"s":{"canSend":false}}}`); st != 404 {
		t.Fatal("no call", st)
	}
	a := joinWith(t, f, userA, okPerms, false)
	v := joinWith(t, f, userV, viewerPerms(`{}`), true)
	if st, b, _ := call(t, f, "POST", path, `{"data":{"fake-session-77":{"canSend":false}}}`); st != 200 || b != `{"status":"sent"}` || !f.Sends(a) {
		t.Fatal("unknown session", st, b)
	}
	for i, body := range []string{
		`{"data":{"` + a + `":{"canSend":true}}}`,                     // a grant
		`{"data":{"` + a + `":{"canSend":["video"]}}}`,                // a media list
		`{"data":{"` + a + `":{"canSend":false,"canAdmin":false}}}`,   // more than canSend
		`{"data":{"` + a + `":{"canSend":false,"hasPresence":true}}}`, // more than canSend
		`{"data":{"` + a + `":{"canSend":false},"` + v + `":{"hasPresence":true,"canSend":false,"canAdmin":false,"canReceive":{"base":false}}}}`, // mixed
	} {
		if st, b, _ := call(t, f, "POST", path, body); st != 400 {
			t.Errorf("%d %s: %d %s", i, body, st, b)
		}
	}
	if !f.Sends(a) || len(f.PermissionCalls()) != 1 {
		t.Fatal("a refused request was applied or recorded", f.PermissionCalls())
	}
	if err := f.Leave(a); err != nil {
		t.Fatal(err)
	}
	if f.Sends(a) {
		t.Fatal("a departed session sends")
	}
}
