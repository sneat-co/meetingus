package room4meetingus

import (
	"crypto/sha1"
	"encoding/hex"
	"errors"
	"strings"
	"testing"

	c "github.com/sneat-co/meetingus/backend/contract4meetingus"
)

// uuid5URL is UUIDv5 over the RFC 4122 URL namespace, written out here
// independently of daily4meetingus.
func uuid5URL(name string) string {
	ns, _ := hex.DecodeString("6ba7b8119dad11d180b400c04fd430c8")
	h := sha1.Sum(append(ns, name...))
	b := h[:16]
	b[6] = b[6]&0x0f | 0x50
	b[8] = b[8]&0x3f | 0x80
	x := hex.EncodeToString(b)
	return x[:8] + "-" + x[8:12] + "-" + x[12:16] + "-" + x[16:20] + "-" + x[20:]
}

// The ids are the ones the stream code names: UUIDv5(URL ns,
// "meetingus-live-stream:"+room) and the same with "/portrait", for the
// current epoch's provider room.
func TestStreamInstanceIDsMatchTheFormula(t *testing.T) {
	e := newEnv(t)
	e.clk.Set(tStart)
	if _, err := e.svc.StreamInstanceIDs(e.ctx, subject); !errors.Is(err, c.ErrNoRoom) {
		t.Fatal("before entry:", err)
	}
	e.join(e.mustAdmit("u1", 1))
	got, err := e.svc.StreamInstanceIDs(e.ctx, subject)
	if err != nil {
		t.Fatal(err)
	}
	room := e.gate(e.currentEpoch()).RoomName
	if got.Room != room || got.Landscape != uuid5URL("meetingus-live-stream:"+room) || got.Portrait != uuid5URL("meetingus-live-stream:"+room+"/portrait") {
		t.Fatalf("%+v", got)
	}
}

func TestStreamInstanceIDsRefusals(t *testing.T) {
	t.Run("unbound", func(t *testing.T) {
		e := newEnv(t)
		if _, err := e.svc.StreamInstanceIDs(e.ctx, c.Subject{Product: "other", SpaceID: space, MeetingID: meetingID}); err == nil {
			t.Fatal("no error")
		}
	})
	t.Run("private conversation", func(t *testing.T) {
		e := newEnv(t)
		b := e.svc.cf.products[product]
		b.Room = RoomPrivateConversation
		e.svc.cf.products[product] = b
		if _, err := e.svc.StreamInstanceIDs(e.ctx, subject); !errors.Is(err, ErrInvalidRequest) {
			t.Fatal(err)
		}
	})
	t.Run("transport cannot name", func(t *testing.T) {
		svc, err := New(replaceTransport(validOpts(), plainTransport{})...)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := svc.StreamInstanceIDs(t.Context(), subject); !errors.Is(err, ErrNoStreamInstances) {
			t.Fatal(err)
		}
	})
	t.Run("storage down", func(t *testing.T) {
		e := newEnv(t)
		e.db.fault = failNth("read", "rooms", 1)
		if _, err := e.svc.StreamInstanceIDs(e.ctx, subject); err == nil {
			t.Fatal("no error")
		}
	})
	t.Run("gate missing", func(t *testing.T) {
		e := newEnv(t)
		e.clk.Set(tStart)
		e.join(e.mustAdmit("u1", 1))
		e.db.fault = failNth("read", "/epochs/", 1)
		if _, err := e.svc.StreamInstanceIDs(e.ctx, subject); err == nil {
			t.Fatal("no error")
		}
	})
	t.Run("another account", func(t *testing.T) {
		e := newEnv(t)
		e.clk.Set(tStart)
		e.join(e.mustAdmit("u1", 1))
		e.editGate(func(g *GateRecord) { g.Account = "other" })
		if _, err := e.svc.StreamInstanceIDs(e.ctx, subject); !errors.Is(err, errProvider) || !strings.Contains(logs.all(), "meetingus stream instances: epoch room belongs to another") {
			t.Fatal(err)
		}
	})
}

// The room names it creates carry the configured product prefix.
func TestRoomNamePrefix(t *testing.T) {
	e := newEnv(t, WithRoomNamePrefix("cm-"))
	e.clk.Set(tStart)
	e.join(e.mustAdmit("u1", 1))
	if room := e.gate(e.currentEpoch()).RoomName; !strings.HasPrefix(room, "cm-grpt-") || e.svc.RoomNamePrefix() != "cm-" {
		t.Fatal(room)
	}
	if _, err := New(append(validOpts(), WithRoomNamePrefix("grp"))...); !errors.Is(err, ErrInvalidConfig) {
		t.Fatal(err)
	}
	if svc, _ := New(validOpts()...); svc.RoomNamePrefix() != "as-" {
		t.Fatal(svc.RoomNamePrefix())
	}
}
