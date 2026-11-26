package daily4meetingus

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"testing"

	p "github.com/sneat-co/meetingus/backend/provider4meetingus"
)

// portraitID is UUIDv5(URL namespace, "meetingus-live-stream:"+room+"/portrait"),
// computed independently (Python uuid.uuid5).
const portraitID = "5435b7cb-d9f0-5b5c-98cd-825a1c97781e"

const bgURL = "https://media.sneat.co/m/abc123/stream-portrait"

func sessions(n int) []string {
	ids := make([]string, n)
	for i := range ids {
		ids[i] = fmt.Sprintf("s%d", i+1)
	}
	return ids
}

// paramsOf decodes a request body's composition_params and session_assets.
func paramsOf(t *testing.T, body string) (params map[string]any, assets map[string]string, raw map[string]any) {
	t.Helper()
	var b struct {
		Layout struct {
			Params map[string]any    `json:"composition_params"`
			Assets map[string]string `json:"session_assets"`
		} `json:"layout"`
	}
	if err := json.Unmarshal([]byte(body), &b); err != nil {
		t.Fatal(err)
	}
	_ = json.Unmarshal([]byte(body), &raw)
	return b.Layout.Params, b.Layout.Assets, raw
}

func TestPortraitInstanceID(t *testing.T) {
	if got := portraitInstanceID(room); got != portraitID {
		t.Fatal(got)
	}
	if instanceFor(room, "") != instanceID || instanceFor(room, p.StreamLandscape) != instanceID || instanceFor(room, p.StreamPortrait) != portraitID {
		t.Fatal("instanceFor")
	}
	if portraitInstanceID(ghost) == portraitID {
		t.Fatal("rooms must differ")
	}
}

// TestLayoutOfEveryCountAndOrientation: the mode per on-air count and
// orientation, stage order always sent, no dominant highlight.
func TestLayoutOfEveryCountAndOrientation(t *testing.T) {
	for _, o := range []p.StreamOrientation{"", p.StreamLandscape, p.StreamPortrait} {
		for n := 1; n <= p.MaxGroupConnections; n++ {
			ids := sessions(n)
			l := layoutOf(p.StreamLayout{OnAir: ids, Orientation: o})
			m := l.Params
			want := "grid"
			switch {
			case n == 1:
				want = "single"
			case n == 2:
				want = "split"
			case o == p.StreamPortrait:
				want = "dominant"
			}
			if m["mode"] != want {
				t.Fatalf("%q n=%d: mode %v", o, n, m["mode"])
			}
			if m["videoSettings.preferredParticipantIds"] != strings.Join(ids, ",") || m["videoSettings.grid.highlightDominant"] != false {
				t.Fatalf("%q n=%d: %v", o, n, m)
			}
			if strings.Join(l.Participants.Video, ",") != strings.Join(ids, ",") || strings.Join(l.Participants.Audio, ",") != strings.Join(ids, ",") {
				t.Fatalf("participants %+v", l.Participants)
			}
			if (want == "split") != (m["videoSettings.split.direction"] == "auto-by-viewport") {
				t.Fatalf("%q n=%d split direction %v", o, n, m)
			}
			if want == "dominant" {
				if m["videoSettings.dominant.position"] != "top" || m["videoSettings.dominant.numChiclets"] != n-1 ||
					m["videoSettings.dominant.followDomFlag"] != false || m["videoSettings.dominant.splitPos"] != 0.5 {
					t.Fatalf("n=%d %v", n, m)
				}
			} else if _, ok := m["videoSettings.dominant.position"]; ok {
				t.Fatalf("dominant params on %s", want)
			}
			if m["videoSettings.margin.bottom_gu"] != 0.0 || m["showTextOverlay"] != false || m["showImageOverlay"] != false {
				t.Fatalf("defaults %v", m)
			}
			if l.SessionAssets != nil || l.CompositionID != "" {
				t.Fatal("assets or composition from layoutOf")
			}
		}
	}
	// the caller's slice is copied, not aliased
	ids := sessions(2)
	l := layoutOf(p.StreamLayout{OnAir: ids})
	ids[0] = "changed"
	if l.Participants.Video[0] != "s1" {
		t.Fatal("aliased")
	}
}

func TestLayoutOfFooterMarkAndBackground(t *testing.T) {
	bg := &p.StreamBackground{URL: bgURL}
	for _, tc := range []struct {
		o               p.StreamOrientation
		band, font, off float64
	}{{p.StreamLandscape, 3, 1.6, 0}, {p.StreamPortrait, 4, 1.2, 1}} {
		m := layoutOf(p.StreamLayout{OnAir: sessions(3), Orientation: tc.o, FooterBand: true, Mark: "AskStage.tv @chan", Overlay: "ignored", Background: bg}).Params
		if m["videoSettings.margin.bottom_gu"] != tc.band || m["text.fontSize_gu"] != tc.font || m["text.content"] != "AskStage.tv @chan" ||
			m["text.align_horizontal"] != "center" || m["text.align_vertical"] != "bottom" || m["text.offset_y_gu"] != tc.off || m["showTextOverlay"] != true {
			t.Fatalf("%q: %v", tc.o, m)
		}
		if m["showImageOverlay"] != true || m["image.assetName"] != "bg.png" || m["image.zPosition"] != "background" ||
			m["image.fullScreen"] != true || m["image.fullScreenScaleMode"] != "fill" {
			t.Fatalf("%q background: %v", tc.o, m)
		}
		for k, v := range m {
			if s, ok := v.(string); ok && strings.Contains(s, bgURL) {
				t.Fatalf("background URL in params %s", k)
			}
		}
	}
	// the legacy overlay keeps its old params exactly
	m := layoutOf(p.StreamLayout{OnAir: sessions(1), Overlay: mark}).Params
	if m["text.content"] != mark || m["text.align_vertical"] != "bottom" || m["showTextOverlay"] != true {
		t.Fatal(m)
	}
	if _, ok := m["text.align_horizontal"]; ok {
		t.Fatal(m)
	}
}

// TestPortraitStartBody: a portrait start names the portrait instance, sends
// 1080x1920, the bitrate, and declares the background asset under the fixed
// .png name; the update that follows never resends the assets.
func TestPortraitStartBody(t *testing.T) {
	s := &streamServer{}
	c := streamClient(t, s, nil)
	r := startReq()
	r.Layout = p.StreamLayout{OnAir: sessions(3), Orientation: p.StreamPortrait, Mark: "AskStage.tv @chan", FooterBand: true, Background: &p.StreamBackground{URL: bgURL}}
	r.VideoBitrate = 7000
	if err := c.StartStream(context.Background(), r); err != nil {
		t.Fatal(err)
	}
	params, assets, raw := paramsOf(t, s.reqs[0].body)
	if raw["instanceId"] != portraitID || raw["width"] != 1080.0 || raw["height"] != 1920.0 || raw["videoBitrate"] != 7000.0 ||
		raw["backgroundColor"] != p.DefaultStreamBackgroundColor {
		t.Fatal(s.reqs[0].body)
	}
	if len(assets) != 1 || assets["images/bg.png"] != bgURL || params["mode"] != "dominant" || params["image.assetName"] != "bg.png" {
		t.Fatal(s.reqs[0].body)
	}
	if !strings.Contains(s.reqs[0].body, `"composition_id":"daily:baseline"`) {
		t.Fatal(s.reqs[0].body)
	}
	if err := c.UpdateStream(context.Background(), p.StreamUpdate{Room: room, Layout: r.Layout}); err != nil {
		t.Fatal(err)
	}
	params, assets, raw = paramsOf(t, s.reqs[1].body)
	if raw["instanceId"] != portraitID || assets != nil || strings.Contains(s.reqs[1].body, "session_assets") ||
		strings.Contains(s.reqs[1].body, bgURL) || params["image.assetName"] != "bg.png" || strings.Contains(s.reqs[1].body, "composition_id") {
		t.Fatal(s.reqs[1].body)
	}
	// landscape: the room's original instance, default size, no bitrate, no assets
	r = startReq()
	if err := c.StartStream(context.Background(), r); err != nil {
		t.Fatal(err)
	}
	_, assets, raw = paramsOf(t, s.reqs[2].body)
	if raw["instanceId"] != instanceID || raw["width"] != 1920.0 || raw["height"] != 1080.0 || assets != nil ||
		strings.Contains(s.reqs[2].body, "videoBitrate") || strings.Contains(s.reqs[2].body, "session_assets") ||
		strings.Contains(s.reqs[2].body, "backgroundColor") {
		t.Fatal(s.reqs[2].body)
	}
	// an explicit fallback colour goes as given; updates never send one
	r.Layout.Background = &p.StreamBackground{URL: bgURL, Color: "#102030"}
	if err := c.StartStream(context.Background(), r); err != nil {
		t.Fatal(err)
	}
	if _, _, raw = paramsOf(t, s.reqs[3].body); raw["backgroundColor"] != "#102030" || strings.Contains(s.reqs[1].body, "backgroundColor") {
		t.Fatal(s.reqs[3].body)
	}
	s.reqs = s.reqs[:3]
	r.Layout.Background = nil
	// an explicit size goes as given
	r.Width, r.Height = 1280, 720
	if err := c.StartStream(context.Background(), r); err != nil {
		t.Fatal(err)
	}
	if _, _, raw = paramsOf(t, s.reqs[3].body); raw["width"] != 1280.0 || raw["height"] != 720.0 {
		t.Fatal(s.reqs[3].body)
	}
	// a bad size or bitrate is refused before any call
	r.Width = 1281
	wantKind(t, c.StartStream(context.Background(), r), p.KindInvalidRequest)
	if len(s.reqs) != 4 {
		t.Fatal(len(s.reqs))
	}
}

// TestStopStreamStopsBothInstances: landscape then portrait; "no active
// stream" for either is success; a real failure of one is returned and the
// other is still stopped.
func TestStopStreamStopsBothInstances(t *testing.T) {
	ctx := context.Background()
	s := &streamServer{}
	c := streamClient(t, s, nil)
	if err := c.StopStream(ctx, room); err != nil {
		t.Fatal(err)
	}
	if len(s.reqs) != 2 || s.reqs[0].body != `{"instanceId":"`+instanceID+`"}` || s.reqs[1].body != `{"instanceId":"`+portraitID+`"}` {
		t.Fatalf("%+v", s.reqs)
	}
	noStream := func(id string) string {
		return `{"error":"invalid-request-error","info":` + strconv.Quote("room "+room+" does not have an active live stream with instance id "+id) + `}`
	}
	s = &streamServer{status: map[string]int{"stop": 400}, errBody: map[string]string{"stop": noStream(portraitID)}}
	if err := streamClient(t, s, nil).StopStream(ctx, room); err != nil || len(s.reqs) != 2 {
		t.Fatalf("%v %d", err, len(s.reqs))
	}
	// per-instance answers
	for _, tc := range []struct {
		name       string
		land, port int
		want       p.Kind
	}{
		{"landscape fails", 500, 0, p.KindUnknownOutcome},
		{"portrait fails", 0, 500, p.KindUnknownOutcome},
		{"both fail", 500, 503, p.KindUnknownOutcome},
		{"landscape gone, portrait fails", 404, 500, p.KindUnknownOutcome},
	} {
		srv := &instanceServer{status: map[string]int{instanceID: tc.land, portraitID: tc.port}}
		err := mk(t, cfg(srv)).StopStream(ctx, room)
		wantKind(t, err, tc.want)
		if len(srv.ids) != 2 {
			t.Fatalf("%s: %v", tc.name, srv.ids)
		}
		if tc.land == 500 && tc.port == 503 {
			var e1, e2 *p.Error
			joined, ok := err.(interface{ Unwrap() []error })
			if !ok || len(joined.Unwrap()) != 2 || !errors.As(joined.Unwrap()[0], &e1) || !errors.As(joined.Unwrap()[1], &e2) {
				t.Fatalf("%s: %v", tc.name, err)
			}
		}
	}
}

// TestStopStreamUnknownOutcomeComesFirst: KindOf reads the first joined
// *Error, so an unknown outcome is never hidden behind a definite refusal.
func TestStopStreamUnknownOutcomeComesFirst(t *testing.T) {
	ctx := context.Background()
	for _, tc := range []struct{ land, port int }{{400, 500}, {500, 400}, {401, 503}} {
		srv := &instanceServer{status: map[string]int{instanceID: tc.land, portraitID: tc.port}}
		err := mk(t, cfg(srv)).StopStream(ctx, room)
		if p.KindOf(err) != p.KindUnknownOutcome || p.DefinitelyNotApplied(err) {
			t.Fatalf("%+v: %v", tc, err)
		}
	}
	srv := &instanceServer{status: map[string]int{instanceID: 401, portraitID: 400}}
	if err := mk(t, cfg(srv)).StopStream(ctx, room); p.KindOf(err) != p.KindUnauthorised {
		t.Fatal(err)
	}
}

func TestStopOrientation(t *testing.T) {
	ctx := context.Background()
	s := &streamServer{}
	c := streamClient(t, s, nil)
	if err := c.StopOrientation(ctx, room, p.StreamPortrait); err != nil {
		t.Fatal(err)
	}
	if err := c.StopOrientation(ctx, room, ""); err != nil {
		t.Fatal(err)
	}
	if len(s.reqs) != 2 || s.reqs[0].body != `{"instanceId":"`+portraitID+`"}` || s.reqs[1].body != `{"instanceId":"`+instanceID+`"}` {
		t.Fatalf("%+v", s.reqs)
	}
	wantKind(t, c.StopOrientation(ctx, room, "square"), p.KindInvalidRequest)
	wantKind(t, c.StopOrientation(ctx, legacy, p.StreamPortrait), p.KindInvalidRequest)
	if len(s.reqs) != 2 {
		t.Fatal("validation must precede any request")
	}
	s.status = map[string]int{"stop": 404}
	if err := c.StopOrientation(ctx, room, p.StreamPortrait); err != nil {
		t.Fatal(err)
	}
	s.status = map[string]int{"stop": 500}
	wantKind(t, c.StopOrientation(ctx, room, p.StreamPortrait), p.KindUnknownOutcome)
}

// instanceServer answers each stop by the instance it names.
type instanceServer struct {
	status map[string]int // instance id -> status; 0 = 200
	ids    []string
}

func (s *instanceServer) RoundTrip(r *http.Request) (*http.Response, error) {
	b, _ := io.ReadAll(r.Body)
	var body struct {
		InstanceID string `json:"instanceId"`
	}
	_ = json.Unmarshal(b, &body)
	s.ids = append(s.ids, body.InstanceID)
	if st := s.status[body.InstanceID]; st != 0 {
		return resp(st, `{"error":"server-error"}`), nil
	}
	return resp(200, `{"status":"sent"}`), nil
}

// A colour-only background: backgroundColor on start, no image params, no
// session assets; nil sends no colour.
func TestColorOnlyBackground(t *testing.T) {
	s := &streamServer{}
	c := streamClient(t, s, nil)
	r := startReq()
	r.Layout.Background = &p.StreamBackground{}
	if err := c.StartStream(context.Background(), r); err != nil {
		t.Fatal(err)
	}
	params, assets, raw := paramsOf(t, s.reqs[0].body)
	if raw["backgroundColor"] != p.DefaultStreamBackgroundColor || assets != nil || params["showImageOverlay"] != false {
		t.Fatal(s.reqs[0].body)
	}
	if _, ok := params["image.assetName"]; ok || strings.Contains(s.reqs[0].body, "session_assets") {
		t.Fatal(s.reqs[0].body)
	}
	if err := c.UpdateStream(context.Background(), p.StreamUpdate{Room: room, Layout: r.Layout}); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(s.reqs[1].body, "backgroundColor") || strings.Contains(s.reqs[1].body, "image.assetName") {
		t.Fatal(s.reqs[1].body)
	}
}

// StreamInstanceID (p.StreamInstanceNamer) is instanceFor: one formula.
func TestClientStreamInstanceID(t *testing.T) {
	var c *Client
	if c.StreamInstanceID(room, p.StreamLandscape) != instanceID || c.StreamInstanceID(room, p.StreamPortrait) != portraitID {
		t.Fatal("StreamInstanceID")
	}
}

func TestLayoutPresetPreservesOnAirParticipants(t *testing.T) {
	for _, tc := range []struct {
		name        string
		preset      p.StreamLayoutPreset
		orientation p.StreamOrientation
		n           int
		mode        string
	}{
		{"single with speaker focus", p.StreamLayoutSpeaker, p.StreamLandscape, 1, "single"},
		{"two side by side", p.StreamLayoutSideBySide, p.StreamLandscape, 2, "split"},
		{"equal portrait tiles", p.StreamLayoutSideBySide, p.StreamPortrait, 4, "grid"},
		{"speaker focus landscape", p.StreamLayoutSpeaker, p.StreamLandscape, 2, "dominant"},
		{"speaker focus portrait", p.StreamLayoutSpeaker, p.StreamPortrait, 4, "dominant"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ids := sessions(tc.n)
			layout := layoutOf(p.StreamLayout{OnAir: ids, Orientation: tc.orientation, Preset: tc.preset})
			if got := layout.Params["mode"]; got != tc.mode {
				t.Fatalf("mode = %v, want %s", got, tc.mode)
			}
			want := strings.Join(ids, ",")
			if strings.Join(layout.Participants.Video, ",") != want || strings.Join(layout.Participants.Audio, ",") != want ||
				layout.Params["videoSettings.preferredParticipantIds"] != want {
				t.Fatalf("layout altered the on-air selection: %+v", layout)
			}
			if tc.mode == "dominant" && (layout.Params["videoSettings.dominant.numChiclets"] != tc.n-1 ||
				layout.Params["videoSettings.dominant.followDomFlag"] != false) {
				t.Fatalf("speaker focus lost the other tiles or stage ordering: %+v", layout.Params)
			}
		})
	}
}

func TestQuestionFocusKeepsOnAirTracksAndRestoresSpeakerBanner(t *testing.T) {
	for _, orientation := range []p.StreamOrientation{p.StreamLandscape, p.StreamPortrait} {
		t.Run(string(orientation), func(t *testing.T) {
			const question = "What would you do differently next time?"
			const speaker = "Featured host"
			ids := sessions(2)
			layout := p.StreamLayout{
				OnAir: ids, Orientation: orientation, FooterBand: true, Mark: "QnAStage.tv",
				Preset: p.StreamLayoutQuestion, Question: question, Banner: &p.StreamBanner{Title: speaker},
			}
			s := &streamServer{}
			c := streamClient(t, s, nil)
			if err := c.UpdateStream(t.Context(), p.StreamUpdate{Room: room, Layout: layout}); err != nil {
				t.Fatal(err)
			}
			var wire struct {
				Layout streamLayout `json:"layout"`
			}
			if err := json.Unmarshal([]byte(s.reqs[0].body), &wire); err != nil {
				t.Fatal(err)
			}
			params := wire.Layout.Params
			if params["banner.subtitle"] != question || params["banner.position"] != "top-left" ||
				params["showBannerOverlay"] != true || params["videoSettings.margin.top_gu"] != 9.0 ||
				params["text.content"] != layout.Mark ||
				!slices.Equal(wire.Layout.Participants.Audio, ids) || !slices.Equal(wire.Layout.Participants.Video, ids) {
				t.Fatal(s.reqs[0].body)
			}
			layout.Question = ""
			if err := c.UpdateStream(t.Context(), p.StreamUpdate{Room: room, Layout: layout}); err != nil {
				t.Fatal(err)
			}
			params, _, _ = paramsOf(t, s.reqs[1].body)
			if params["banner.title"] != speaker || params["banner.position"] != "bottom-left" ||
				params["banner.subtitle"] != "" || params["videoSettings.margin.top_gu"] != nil {
				t.Fatal(s.reqs[1].body)
			}
			layout.Preset, layout.Question = p.StreamLayoutSpeaker, question
			wantKind(t, c.UpdateStream(t.Context(), p.StreamUpdate{Room: room, Layout: layout}), p.KindInvalidRequest)
			if len(s.reqs) != 2 {
				t.Fatal("question in another preset reached the provider")
			}
		})
	}
}
