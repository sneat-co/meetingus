package provider4meetingus

import (
	"bytes"
	"errors"
	"log/slog"
	"strings"
	"testing"
)

func TestStreamOrientation(t *testing.T) {
	if !StreamPortrait.Portrait() || StreamLandscape.Portrait() || StreamOrientation("").Portrait() {
		t.Fatal("Portrait")
	}
	for _, o := range []StreamOrientation{"", StreamLandscape, StreamPortrait} {
		if err := (StreamLayout{OnAir: []string{"a"}, Orientation: o}).Validate(); err != nil {
			t.Fatalf("%q: %v", o, err)
		}
	}
	for _, o := range []StreamOrientation{"Portrait", "square", " landscape"} {
		if err := (StreamLayout{OnAir: []string{"a"}, Orientation: o}).Validate(); !errors.Is(err, ErrInvalidRequest) {
			t.Fatalf("%q accepted", o)
		}
	}
}

func TestStreamBackgroundValidate(t *testing.T) {
	long := "https://h.test/" + strings.Repeat("a", MaxStreamBackgroundURLLen-len("https://h.test/"))
	for _, u := range []string{
		"https://askstage.tv/assets/stream-backgrounds/sunrise-soft-landscape.png",
		"https://media.sneat.co/m/abc123/stream-portrait", // no extension: Daily renders it (README)
		"https://h.test:8443/x.webp?v=2",
		long,
	} {
		if err := (StreamBackground{URL: u}).Validate(); err != nil {
			t.Fatalf("%s: %v", u, err)
		}
		if err := (StreamLayout{OnAir: []string{"a"}, Background: &StreamBackground{URL: u}}).Validate(); err != nil {
			t.Fatalf("layout %s: %v", u, err)
		}
	}
	for _, u := range []string{
		"http://h.test/x.png", "ftp://h.test/x.png", " ", "https:///x.png", "https://u:p@h.test/x.png",
		"https://h.test/x.png#frag", "https://h.test/a b.png", "https://h.test:0/x.png", "https://h.test:99999/x.png",
		"//h.test/x.png", "https://h.test/\x7f", "https://h.test/%zz", long + "a",
	} {
		if err := (StreamBackground{URL: u}).Validate(); !errors.Is(err, ErrInvalidRequest) {
			t.Fatalf("%q accepted", u)
		}
		if err := (StreamLayout{OnAir: []string{"a"}, Background: &StreamBackground{URL: u}}).Validate(); !errors.Is(err, ErrInvalidRequest) {
			t.Fatalf("layout %q accepted", u)
		}
	}
}

func TestStreamLayoutMarkValidate(t *testing.T) {
	ok := StreamLayout{OnAir: []string{"a"}, Mark: strings.Repeat("ä", MaxStreamMarkLen), FooterBand: true}
	if err := ok.Validate(); err != nil {
		t.Fatal(err)
	}
	for _, m := range []string{strings.Repeat("a", MaxStreamMarkLen+1), "two\nlines", "\xff", "a b"} {
		if err := (StreamLayout{OnAir: []string{"a"}, Mark: m}).Validate(); !errors.Is(err, ErrInvalidRequest) {
			t.Fatalf("%q accepted", m)
		}
	}
}

func TestStreamStartSize(t *testing.T) {
	r := validStart()
	if w, h := r.Size(); w != 1920 || h != 1080 {
		t.Fatal(w, h)
	}
	r.Layout.Orientation = StreamPortrait
	if w, h := r.Size(); w != 1080 || h != 1920 {
		t.Fatal(w, h)
	}
	if err := r.Validate(); err != nil {
		t.Fatal(err)
	}
	r.Width, r.Height = 720, 1280
	if w, h := r.Size(); w != 720 || h != 1280 || r.Validate() != nil {
		t.Fatal(w, h, r.Validate())
	}
	ok := []struct {
		o       StreamOrientation
		w, h, b int
	}{
		{"", 1280, 720, 0}, {StreamLandscape, 1920, 1080, 6000}, {"", 1080, 1080, 8000}, {StreamPortrait, 1080, 1920, 7000},
		{"", MinStreamSide, MinStreamSide, 0}, {StreamPortrait, MinStreamSide, MaxStreamSide, 0},
	}
	for _, c := range ok {
		r := validStart()
		r.Layout.Orientation, r.Width, r.Height, r.VideoBitrate = c.o, c.w, c.h, c.b
		if err := r.Validate(); err != nil {
			t.Fatalf("%+v: %v", c, err)
		}
	}
	bad := []struct {
		o       StreamOrientation
		w, h, b int
	}{
		{"", 0, 0, 5999}, {"", 0, 0, 8001}, {"", 0, 0, -1},
		{"", 1920, 0, 0}, {"", 0, 1080, 0}, {"", 1921, 1080, 0}, {"", 1920, 1082 + 1, 0}, {"", 318, 300, 0}, {"", 3840, 2160, 0},
		{"", 1080, 1920, 0}, {StreamPortrait, 1920, 1080, 0}, {StreamPortrait, 1080, 1080, 0}, {"", 1281, 720, 0},
	}
	for _, c := range bad {
		r := validStart()
		r.Layout.Orientation, r.Width, r.Height, r.VideoBitrate = c.o, c.w, c.h, c.b
		if err := r.Validate(); !errors.Is(err, ErrInvalidRequest) {
			t.Fatalf("%+v accepted", c)
		}
	}
}

func TestStreamStartLogValueSummary(t *testing.T) {
	var buf bytes.Buffer
	r := validStart()
	r.Layout.Overlay, r.Layout.Mark, r.Layout.Orientation = "", "AskStage.tv @chan", StreamPortrait
	slog.New(slog.NewJSONHandler(&buf, nil)).Info("x", "req", r)
	if !strings.Contains(buf.String(), `"orientation":"portrait"`) || !strings.Contains(buf.String(), `"overlay":true`) {
		t.Fatal(buf.String())
	}
	assertNoStreamSecret(t, "log", buf.String())
}

func TestStreamBackgroundColor(t *testing.T) {
	b := StreamBackground{URL: "https://h.test/x.png"}
	if b.FallbackColor() != DefaultStreamBackgroundColor || DefaultStreamBackgroundColor != "#F6E3D3" {
		t.Fatal(b.FallbackColor())
	}
	for _, c := range []string{"#000000", "#a1B2c3"} {
		b.Color = c
		if err := b.Validate(); err != nil || b.FallbackColor() != c {
			t.Fatalf("%s: %v", c, err)
		}
	}
	for _, c := range []string{"F6E3D3", "#F6E3D", "#F6E3D3FF", "#GGGGGG", "red", " #F6E3D3"} {
		b.Color = c
		if err := b.Validate(); !errors.Is(err, ErrInvalidRequest) {
			t.Fatalf("%q accepted", c)
		}
	}
}

func TestStreamBackgroundColorOnly(t *testing.T) {
	for _, b := range []StreamBackground{{}, {Color: "#F6E3D3"}} {
		if err := b.Validate(); err != nil {
			t.Fatalf("%+v: %v", b, err)
		}
		if err := (StreamLayout{OnAir: []string{"a"}, Background: &b}).Validate(); err != nil {
			t.Fatal(err)
		}
	}
	if err := (StreamBackground{Color: "nope"}).Validate(); !errors.Is(err, ErrInvalidRequest) {
		t.Fatal(err)
	}
}
