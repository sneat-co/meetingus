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
	if !StreamLabelsNone.Valid() || StreamLabels("names").Valid() {
		t.Fatal("labels")
	}
	if err := (StreamLayout{OnAir: []string{"a"}, Labels: "names"}).Validate(); !errors.Is(err, ErrInvalidRequest) {
		t.Fatal(err)
	}
}

func TestStreamBanner(t *testing.T) {
	if !StreamLabelsName.Valid() {
		t.Fatal("name labels")
	}
	for _, b := range []StreamBanner{{Title: "A"}, {Title: strings.Repeat("ä", MaxStreamBannerTitleLen), Subtitle: strings.Repeat("ö", MaxStreamBannerSubtitleLen)}} {
		if err := (StreamLayout{OnAir: []string{"a"}, Banner: &b}).Validate(); err != nil {
			t.Fatal(err)
		}
	}
	for _, b := range []StreamBanner{{}, {Title: "a\nb"}, {Title: strings.Repeat("a", MaxStreamBannerTitleLen+1)},
		{Title: "a", Subtitle: strings.Repeat("a", MaxStreamBannerSubtitleLen+1)}, {Title: "a", Subtitle: "x\ty"}} {
		if err := (StreamLayout{OnAir: []string{"a"}, Banner: &b}).Validate(); !errors.Is(err, ErrInvalidRequest) {
			t.Fatalf("%+v accepted", b)
		}
	}
}

// One line rule (contract4meetingus.ValidLine) for display names, marks and banners.
func TestSharedLineRule(t *testing.T) {
	nbf := time.Unix(1800000000, 0)
	r := TokenRequest{Room: "opaque-room-00000001", Alias: testAlias(t), Slot: 1, NotBefore: nbf, Expires: nbf.Add(2 * time.Minute), DisplayName: "Alex"}
	r.ViewOnly = true
	if err := r.Validate(); !errors.Is(err, ErrInvalidRequest) {
		t.Fatal("a view-only token must carry no name")
	}
	r.ViewOnly = false
	for _, bad := range []string{"e\u0301", "a\u202eb", "a\u200bb", "!!!"} {
		r.DisplayName = bad
		if r.Validate() == nil {
			t.Fatalf("name %q accepted", bad)
		}
		if (StreamLayout{OnAir: []string{"a"}, Mark: bad}).Validate() == nil {
			t.Fatalf("mark %q accepted", bad)
		}
		if (StreamBanner{Title: bad}).Validate() == nil || (StreamBanner{Title: "a", Subtitle: bad}).Validate() == nil {
			t.Fatalf("banner %q accepted", bad)
		}
	}
}
