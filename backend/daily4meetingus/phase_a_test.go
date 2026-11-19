package daily4meetingus

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	p "github.com/sneat-co/meetingus/backend/provider4meetingus"
)

// TestEveryStreamBodySendsOnAirAudio (A7/P-6): every start and update body
// names exactly the on-air sessions in layout.participants.audio (and
// video), for every orientation and on-air count.
func TestEveryStreamBodySendsOnAirAudio(t *testing.T) {
	s := &streamServer{}
	c := streamClient(t, s, nil)
	ctx := context.Background()
	n := 0
	for _, o := range []p.StreamOrientation{"", p.StreamLandscape, p.StreamPortrait} {
		for k := 1; k <= p.MaxGroupConnections; k++ {
			l := p.StreamLayout{OnAir: sessions(k), Orientation: o, Mark: "AskStage.tv @x", FooterBand: k%2 == 0}
			r := startReq()
			r.Layout = l
			if err := c.StartStream(ctx, r); err != nil {
				t.Fatal(err)
			}
			if err := c.UpdateStream(ctx, p.StreamUpdate{Room: room, Layout: l}); err != nil {
				t.Fatal(err)
			}
			n += 2
			for _, req := range s.reqs[n-2:] {
				var b struct {
					Layout struct {
						Participants *struct {
							Audio []string `json:"audio"`
							Video []string `json:"video"`
						} `json:"participants"`
					} `json:"layout"`
				}
				if err := json.Unmarshal([]byte(req.body), &b); err != nil || b.Layout.Participants == nil ||
					!slices.Equal(b.Layout.Participants.Audio, l.OnAir) || !slices.Equal(b.Layout.Participants.Video, l.OnAir) {
					t.Fatalf("%s %q k=%d: %s", req.path, o, k, req.body)
				}
			}
		}
	}
}

func TestEntryTokenSendsUserName(t *testing.T) {
	req := p.TokenRequest{Room: room, Alias: al(t, aliasA), Slot: 1, NotBefore: t0, Expires: t0.Add(time.Minute), DisplayName: "Alex, host"}
	b, _ := json.Marshal(entryTokenProps(req))
	if !json.Valid(b) || !strings.Contains(string(b), `"user_name":"Alex, host"`) {
		t.Fatal(string(b))
	}
	req.DisplayName = ""
	b, _ = json.Marshal(entryTokenProps(req))
	if strings.Contains(string(b), "user_name") {
		t.Fatal(string(b))
	}
}

func TestParseStreamEvent(t *testing.T) {
	ev := func(typ, payload string) []byte {
		return []byte(`{"type":` + strconv.Quote(typ) + `,"payload":{` + payload + `}}`)
	}
	rn := `"room_name":"` + room + `"`
	for _, tc := range []struct {
		body []byte
		want p.StreamEvent
		kind p.Kind
	}{
		{ev("streaming.started", rn+`,"instance_id":"`+instanceID+`"`), p.StreamEvent{Kind: p.StreamEventStarted, Room: room, Orientation: p.StreamLandscape}, ""},
		{ev("streaming.updated", rn+`,"instanceId":"`+portraitID+`"`), p.StreamEvent{Kind: p.StreamEventUpdated, Room: room, Orientation: p.StreamPortrait}, ""},
		{ev("streaming.ended", rn+`,"instance_id":"6f1c3e2a-0000-5aaa-8bbb-0123456789ab"`), p.StreamEvent{Kind: p.StreamEventEnded, Room: room}, ""},
		{ev("streaming.ended", `"room_name":"bad room","instance_id":"`+instanceID+`"`), p.StreamEvent{Kind: p.StreamEventEnded}, ""},
		// no instance id: Orientation is UNKNOWN (""), never landscape
		{ev("streaming.started", rn), p.StreamEvent{Kind: p.StreamEventStarted, Room: room}, ""},
		{ev("streaming.error", rn+`,"error_message":"rtmp-error 'publish' cmd failed"`), p.StreamEvent{Kind: p.StreamEventError, Room: room}, p.KindBadStreamKey},
		{ev("streaming.error", rn+`,"error_message":"boom"`), p.StreamEvent{Kind: p.StreamEventError, Room: room}, p.KindStreamFailed},
		{ev("streaming.warning", rn+`,"warning_message":"x","details":{"endpoints":["rtmps://a","rtmp://b"]}`), p.StreamEvent{Kind: p.StreamEventWarning, Room: room, Destinations: 2}, p.KindDestinationDropped},
		{ev("streaming.warning", rn+`,"warning_message":"layout update refused"`), p.StreamEvent{Kind: p.StreamEventWarning, Room: room}, p.KindStreamUpdateRejected},
		{ev("streaming.warning", rn+`,"warning_message":"slow"`), p.StreamEvent{Kind: p.StreamEventWarning, Room: room}, p.KindStreamFailed},
	} {
		got, ok := ParseStreamEvent(tc.body)
		if !ok || p.KindOf(got.Err) != tc.kind {
			t.Fatalf("%s: %+v %v", tc.body, got, ok)
		}
		got.Err = nil
		if got != tc.want {
			t.Fatalf("%s: %+v", tc.body, got)
		}
	}
	for _, b := range []string{`not json`, `{"type":"participant.joined","payload":{}}`} {
		if _, ok := ParseStreamEvent([]byte(b)); ok {
			t.Fatal(b)
		}
	}
	if r, err := ClassifyStreamEvent(ev("streaming.started", rn)); r != "" || err != nil {
		t.Fatal(r, err)
	}
	if r, err := ClassifyStreamEvent(ev("streaming.error", rn)); r != room || !errors.Is(err, p.ErrStreamFailed) {
		t.Fatal(r, err)
	}
}

func TestLayoutLabelsAndBanner(t *testing.T) {
	b := &p.StreamBanner{Title: "Alex Smith", Subtitle: "Founder, AskStage"}
	for _, tc := range []struct {
		o       p.StreamOrientation
		band    bool
		pct     int
		bannerY float64
	}{
		{p.StreamLandscape, true, 100, 3.5}, {p.StreamPortrait, true, 90, 4.5}, {p.StreamLandscape, false, 100, 1}, {p.StreamPortrait, false, 90, 1},
	} {
		m := layoutOf(p.StreamLayout{OnAir: sessions(2), Orientation: tc.o, FooterBand: tc.band, Labels: p.StreamLabelsName, Banner: b}).Params
		if m["videoSettings.showParticipantLabels"] != true || m["videoSettings.labels.fontSize_pct"] != tc.pct ||
			m["showBannerOverlay"] != true || m["banner.title"] != b.Title || m["banner.subtitle"] != b.Subtitle ||
			m["banner.position"] != "bottom-left" || m["banner.showIcon"] != false || m["banner.margin_y_gu"] != tc.bannerY ||
			m["banner.margin_x_gu"] != 1.0 || m["banner.title.fontSize_gu"] != 2.0 || m["banner.subtitle.fontSize_gu"] != 1.4 {
			t.Fatalf("%+v: %v", tc, m)
		}
	}
	m := layoutOf(p.StreamLayout{OnAir: sessions(1)}).Params
	if m["videoSettings.showParticipantLabels"] != false || m["showBannerOverlay"] != false {
		t.Fatal(m)
	}
	for _, k := range []string{"videoSettings.labels.fontSize_pct", "banner.title"} {
		if _, ok := m[k]; ok {
			t.Fatal(k)
		}
	}
}
