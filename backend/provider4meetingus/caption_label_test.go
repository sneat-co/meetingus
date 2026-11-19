package provider4meetingus

import (
	"errors"
	"strings"
	"testing"
	"time"
)

func TestTokenRequestDisplayName(t *testing.T) {
	nbf := time.Unix(1800000000, 0)
	r := TokenRequest{Room: "opaque-room-00000001", Alias: testAlias(t), Slot: 1, NotBefore: nbf, Expires: nbf.Add(2 * time.Minute)}
	for _, n := range []string{"", "Alex, host", strings.Repeat("ä", MaxDisplayNameLen)} {
		r.DisplayName = n
		if err := r.Validate(); err != nil {
			t.Fatalf("%q: %v", n, err)
		}
	}
	for _, n := range []string{"a\nb", "\xff", strings.Repeat("a", MaxDisplayNameLen+1)} {
		r.DisplayName = n
		if err := r.Validate(); !errors.Is(err, ErrInvalidRequest) {
			t.Fatalf("%q accepted", n)
		}
	}
}

func TestStreamLabels(t *testing.T) {
	if !StreamLabelsNone.Valid() || StreamLabels("name").Valid() {
		t.Fatal("labels")
	}
	if err := (StreamLayout{OnAir: []string{"a"}, Labels: "name"}).Validate(); !errors.Is(err, ErrInvalidRequest) {
		t.Fatal(err)
	}
}
