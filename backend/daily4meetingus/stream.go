package daily4meetingus

// Live streaming (RTMP) for a group room via Daily's REST API:
//
//	start   POST /rooms/{name}/live-streaming/start   {instanceId, rtmpUrl, width, height, [videoBitrate], layout, maxDuration}
//	update  POST /rooms/{name}/live-streaming/update  {instanceId, layout}
//	stop    POST /rooms/{name}/live-streaming/stop    {instanceId}
//
// A room runs up to two instances at once: landscape (streamInstanceID, the
// id rooms have always used) and portrait (portraitInstanceID). Start and
// update pick one by StreamLayout.Orientation; StopStream stops both.
//
// Each answers 200 {"status":"sent"} (live capture 2026-11-19; Daily's docs
// show {"sent":"true"}; the body is not interpreted, so either is accepted)
// when the request was forwarded to the media server, NOT when the stream is
// live: a bad stream key or a dropped destination arrives later as a
// streaming.error / streaming.warning webhook (see ClassifyStreamEvent).
// PROVISIONAL (testdata/README.md, live streaming; probe script
// testdata/live-stream-probe.sh): 403 as "account cannot stream", 404 as "no
// call" and the wording of the stop-with-no-stream answer are taken from
// Daily's public documentation or inferred, not from live captures.
//
// Destinations ("{url}/{key}") are passed per start in `rtmpUrl`: a string
// for one destination, an array of strings for several (the same layout goes
// to each). They are never stored, never sent as a room property
// (streaming_endpoints) and never logged. The direct `endpoints` field is NOT
// usable for this: Daily's REST start reads each `endpoints[].endpoint` as the
// NAME of an entry in the room's streaming_endpoints property, and answers 400
// "... endpoints are not found on the streaming_endpoints field on room
// properties" for a URL (live capture 2026-11-19). Daily's daily-js docs
// advise against sensitive values in `rtmpUrl` because a client-side call
// exposes them; here the call is server-to-server over TLS with the API key,
// so the key travels only in that one request body.

import (
	"context"
	"crypto/sha1"
	"encoding/hex"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"regexp"
	"strings"
	"time"

	p "github.com/sneat-co/meetingus/backend/provider4meetingus"
)

var (
	_ p.LiveStreamer        = (*Client)(nil)
	_ p.OrientationStopper  = (*Client)(nil)
	_ p.StreamInstanceNamer = (*Client)(nil)
)

const streamComposition = "daily:baseline"

// streamNamespace is the RFC 4122 URL namespace, used for instance ids.
var streamNamespace = [16]byte{0x6b, 0xa7, 0xb8, 0x11, 0x9d, 0xad, 0x11, 0xd1, 0x80, 0xb4, 0x00, 0xc0, 0x4f, 0xd4, 0x30, 0xc8}

// streamInstanceID is the room's one fixed landscape stream instance:
// UUIDv5(URL namespace, "meetingus-live-stream:"+room). Every start, update
// and stop names it, so a start retried after an unknown outcome addresses
// the same instance instead of opening a second stream. It must not change:
// streams already running are stopped by it.
func streamInstanceID(room string) string { return uuid5("meetingus-live-stream:" + room) }

// portraitInstanceID is the room's one fixed portrait (vertical) stream
// instance: UUIDv5(URL namespace, "meetingus-live-stream:"+room+"/portrait").
// Daily runs it beside the landscape instance (probe 2026-11-19: two
// instances started 0.6 s apart, both 200, both on air, updated and stopped
// independently).
func portraitInstanceID(room string) string {
	return uuid5("meetingus-live-stream:" + room + "/portrait")
}

// instanceFor names the room's instance for an orientation.
func instanceFor(room string, o p.StreamOrientation) string {
	if o.Portrait() {
		return portraitInstanceID(room)
	}
	return streamInstanceID(room)
}

// StreamInstanceID implements p.StreamInstanceNamer: the instance every
// start, update and stop of the room's stream in orientation o names
// (streamInstanceID or portraitInstanceID).
func (c *Client) StreamInstanceID(room string, o p.StreamOrientation) string {
	return instanceFor(room, o)
}

func uuid5(name string) string {
	h := sha1.New()
	h.Write(streamNamespace[:])
	h.Write([]byte(name))
	b := h.Sum(nil)[:16]
	b[6] = b[6]&0x0f | 0x50
	b[8] = b[8]&0x3f | 0x80
	x := hex.EncodeToString(b)
	return x[:8] + "-" + x[8:12] + "-" + x[12:16] + "-" + x[16:20] + "-" + x[20:]
}

// providerSelectors are participant selector words Daily reads as groups,
// not session ids ("*" already fails ValidOpaqueID).
var providerSelectors = map[string]bool{"owners": true, "local": true}

// sessionsOnly refuses any on-air id Daily would read as a group selector.
func sessionsOnly(ids []string) bool {
	for _, id := range ids {
		if providerSelectors[strings.ToLower(id)] {
			return false
		}
	}
	return true
}

type streamParticipants struct {
	Video []string `json:"video"`
	Audio []string `json:"audio"`
}

type streamLayout struct {
	Preset        string             `json:"preset"`
	CompositionID string             `json:"composition_id,omitempty"` // start only (item 44)
	Params        map[string]any     `json:"composition_params"`
	Participants  streamParticipants `json:"participants"`
	// SessionAssets: start only. The probe's updates never sent them and
	// kept the start's images; an asset is fetched once, at start.
	SessionAssets map[string]string `json:"session_assets,omitempty"`
}

// Background image: always declared under this fixed .png name, whatever
// the URL's format or extension. Daily rendered WebP bytes declared as
// "images/webp.png" (probe 2026-11-19, phase 2), and the media edge serves
// custom backgrounds as extension-less WebP URLs.
const (
	backgroundAsset     = "bg.png"
	backgroundAssetPath = "images/" + backgroundAsset
)

// Footer band height and mark placement, in Daily grid units (gu; 1 gu =
// 30 px on a 1080-pixel short side). Measured on the RTMP receiver
// (testdata/README.md items 45 and 46): a 3 gu band (landscape) and a 4 gu band
// (portrait) keep every tile above it; with the text bottom-aligned, a
// POSITIVE text.offset_y_gu moves it up and a negative one down (-1 clipped
// the descenders, -3 pushed it out of the picture), and offset 0 centres a
// 1.6 gu line in a 3 gu band. Portrait uses a 1.2 gu font (a ~42-character
// line at 1.6 gu overflowed 1080 px) lifted 1 gu into its 4 gu band.
const (
	footerBandLandscapeGu = 3.0
	footerBandPortraitGu  = 4.0
	markFontLandscapeGu   = 1.6
	markFontPortraitGu    = 1.2
	markOffsetLandscapeGu = 0.0
	markOffsetPortraitGu  = 1.0
)

// Participant labels and the lower-third banner (daily-vcs baseline params;
// testdata/README.md item 47). Labels: font size in percent of the default
// per orientation (narrow portrait chiclets ellipsize long names). Banner:
// bottom-left, no icon (Daily otherwise draws a default emoji), lifted
// banner.margin_y_gu above the bottom edge: 0.5 gu above the footer band
// when there is one (measured: 3.5 gu landscape and 4.5 gu portrait sat
// just above the 3 and 4 gu bands), else Daily's default 1 gu.
const (
	labelFontLandscapePct = 100
	labelFontPortraitPct  = 90
	bannerMarginXGu       = 1.0
	bannerMarginYGu       = 1.0
	bannerAboveBandGu     = 0.5
	bannerTitleFontGu     = 2.0
	bannerSubtitleFontGu  = 1.4
)

// hasImage: the layout has a background image (a colour-only background
// has none).
func hasImage(l p.StreamLayout) bool { return l.Background != nil && l.Background.URL != "" }

// With the automatic preset, layoutOf renders the layout for its orientation:
//
//	on air   landscape                 portrait
//	1        single                    single
//	2        split, side by side       split, stacked (auto-by-viewport)
//	3+       grid                      dominant top: the first over a row of n-1
//
// Side-by-side keeps split for two and uses equal tiles with more. Speaker
// focus gives the first on-air participant the large tile, with everyone
// else in smaller tiles. A single participant fills the picture in any preset.
//
// Every layout sends exactly the on-air sessions (video and audio), their
// stage order as videoSettings.preferredParticipantIds, no dominant-speaker
// highlight, the footer band when asked, the mark or overlay, and the
// background switch. It names no composition and no session assets: Daily
// accepts both only on start (StartStream sets them) and refuses a
// composition on update (testdata/README.md item 44). Daily resets the
// participant selection when an update omits it, so every update sends the
// participants and params in full.
func layoutOf(l p.StreamLayout) streamLayout {
	ids := append([]string(nil), l.OnAir...)
	portrait := l.Orientation.Portrait()
	params := map[string]any{
		"videoSettings.preferredParticipantIds": strings.Join(ids, ","),
		"videoSettings.grid.highlightDominant":  false,
		"showImageOverlay":                      hasImage(l),
	}
	n := len(ids)
	switch {
	case n <= 1:
		params["mode"] = "single"
	case l.Preset == p.StreamLayoutSpeaker || (n > 2 && portrait && l.Preset == p.StreamLayoutAutomatic):
		params["mode"] = "dominant"
		params["videoSettings.dominant.position"] = "top"
		params["videoSettings.dominant.splitPos"] = 0.5
		params["videoSettings.dominant.followDomFlag"] = false
		params["videoSettings.dominant.numChiclets"] = n - 1
	case n == 2:
		params["mode"] = "split"
		params["videoSettings.split.direction"] = "auto-by-viewport"
	default:
		params["mode"] = "grid"
	}
	// Sent in full, off included: Daily resets params an update omits.
	params["videoSettings.margin.bottom_gu"] = 0.0
	if l.FooterBand {
		params["videoSettings.margin.bottom_gu"] = footerBandLandscapeGu
		if portrait {
			params["videoSettings.margin.bottom_gu"] = footerBandPortraitGu
		}
	}
	switch {
	case l.Mark != "":
		params["showTextOverlay"] = true
		params["text.content"] = l.Mark
		params["text.align_vertical"] = "bottom"
		params["text.align_horizontal"] = "center"
		params["text.offset_y_gu"] = markOffsetLandscapeGu
		params["text.fontSize_gu"] = markFontLandscapeGu
		if portrait {
			params["text.offset_y_gu"] = markOffsetPortraitGu
			params["text.fontSize_gu"] = markFontPortraitGu
		}
	case l.Overlay != "":
		params["showTextOverlay"] = true
		params["text.content"] = l.Overlay
		params["text.align_vertical"] = "bottom"
	default:
		params["showTextOverlay"] = false
	}
	// Labels and banner are sent in full, off included.
	params["videoSettings.showParticipantLabels"] = l.Labels == p.StreamLabelsName
	if l.Labels == p.StreamLabelsName {
		params["videoSettings.labels.fontSize_pct"] = labelFontLandscapePct
		if portrait {
			params["videoSettings.labels.fontSize_pct"] = labelFontPortraitPct
		}
	}
	questionCard := l.Preset == p.StreamLayoutQuestion && l.Question != ""
	params["showBannerOverlay"] = questionCard || l.Banner != nil
	if questionCard {
		params["videoSettings.margin.top_gu"] = 9.0
		params["banner.title"] = "On air"
		params["banner.subtitle"] = l.Question
		params["banner.position"] = "top-left"
		params["banner.showIcon"] = false
		params["banner.alwaysUseMaxW"] = true
		params["banner.maxW_pct_default"] = 94.0
		params["banner.maxW_pct_portrait"] = 94.0
		params["banner.margin_x_gu"] = bannerMarginXGu
		params["banner.margin_y_gu"] = bannerMarginYGu
		params["banner.padding_gu"] = 1.0
		params["banner.title.fontSize_gu"] = bannerSubtitleFontGu
		params["banner.subtitle.fontSize_gu"] = bannerTitleFontGu
	} else if b := l.Banner; b != nil {
		params["banner.title"] = b.Title
		params["banner.subtitle"] = b.Subtitle
		params["banner.position"] = "bottom-left"
		params["banner.showIcon"] = false
		params["banner.margin_x_gu"] = bannerMarginXGu
		params["banner.margin_y_gu"] = bannerMarginYGu
		if l.FooterBand {
			params["banner.margin_y_gu"] = params["videoSettings.margin.bottom_gu"].(float64) + bannerAboveBandGu
		}
		params["banner.title.fontSize_gu"] = bannerTitleFontGu
		params["banner.subtitle.fontSize_gu"] = bannerSubtitleFontGu
	}
	if hasImage(l) {
		params["image.assetName"] = backgroundAsset
		params["image.zPosition"] = "background"
		params["image.fullScreen"] = true
		params["image.fullScreenScaleMode"] = "fill"
	}
	return streamLayout{Preset: "custom", Params: params,
		Participants: streamParticipants{Video: ids, Audio: ids}}
}

// streamCall posts one live-streaming action. It is a mutation: never retried,
// and a lost answer is KindUnknownOutcome. 403 (the key is valid but the
// account may not use the feature) is KindStreamingNotAllowed. When errBody is
// set, a refused call's provider body is kept there (never logged or returned).
func (c *Client) streamCall(ctx context.Context, op, room, action string, body any, errBody *[]byte) error {
	payload, _ := json.Marshal(body) // fixed, always-encodable request types
	var out json.RawMessage
	e := c.once(ctx, op, http.MethodPost, "/rooms/"+room+"/live-streaming/"+action, payload, &out, true, errBody)
	if e == nil {
		return nil
	}
	if e.Status == http.StatusForbidden {
		return p.NewError(p.KindStreamingNotAllowed, op, http.StatusForbidden)
	}
	return e
}

// notStreaming matches the `info` of Daily's 400 answer to a stop when the
// room has no stream to stop. Daily's wording, captured 2026-11-19, is "room X
// does not have an active live stream" (with " with instance id Y" when the
// stop names one); the other alternatives match the same meaning in other
// phrasings, in case Daily rewords it.
var notStreaming = regexp.MustCompile(`(?i)\b(not|isn't|no longer)( currently)? (live[- ]?)?streaming\b` +
	`|\bno (active |running |ongoing |current )?(live[- ]?)?(stream|streaming|streams)\b` +
	`|\binstance(id)?\b[^."]{0,60}\bnot (found|running|active|started|live)\b` +
	// Daily's real answer (captured 2026-11-19): "room X does not have an
	// active live stream[ with instance id Y]".
	`|\bdoes not have an? (active|running) (live[- ]?)?stream\b`)

// stoppedAlready: a 400 whose provider body is exactly an
// invalid-request-error saying nothing is streaming. Any other 400 (a
// malformed body, a missing field, an unknown answer) stays KindInvalidRequest.
func stoppedAlready(err error, body []byte) bool {
	if p.KindOf(err) != p.KindInvalidRequest || p.StatusOf(err) != http.StatusBadRequest {
		return false
	}
	var b struct {
		Error string `json:"error"`
		Info  string `json:"info"`
	}
	return json.Unmarshal(body, &b) == nil && b.Error == "invalid-request-error" && notStreaming.MatchString(b.Info)
}

// streamLog is the safe summary of one call: scalars only, so no handler ever
// receives an object that holds a destination.
type streamLog struct {
	room         string // set only once the room name is validated
	orientation  string // "" for a stop of both
	dests, onAir int
	overlay      bool
}

// logStream writes one summary line.
func (c *Client) logStream(ctx context.Context, op string, err error, l streamLog) {
	if c.log == nil {
		return
	}
	level := slog.LevelInfo
	if err != nil {
		level = slog.LevelWarn
	}
	c.log.LogAttrs(ctx, level, "meetingus live stream", slog.String("room", l.room),
		slog.String("orientation", l.orientation), slog.Int("destinations", l.dests),
		slog.Int("on_air", l.onAir), slog.Bool("overlay", l.overlay),
		slog.String("op", op), slog.String("kind", string(p.KindOf(err))), slog.Int("status", p.StatusOf(err)))
}

// rtmpURLs is Daily's `rtmpUrl`: a plain string for one destination (the
// form the 2026-11-19 live capture started), an array for several.
type rtmpURLs []string

func (u rtmpURLs) MarshalJSON() ([]byte, error) {
	if len(u) == 1 {
		return json.Marshal(u[0])
	}
	return json.Marshal([]string(u))
}

// orientationOf names an orientation for logs.
func orientationOf(o p.StreamOrientation) string {
	if o.Portrait() {
		return string(p.StreamPortrait)
	}
	return string(p.StreamLandscape)
}

// StartStream starts the room's stream instance of the layout's orientation
// to every destination ("{url}/{key}"), at StreamStart.Size. A background
// image is declared as a session asset here, and only here, together with
// its fallback canvas colour (`backgroundColor`, start only): the colour
// shows wherever no video or image covers the picture. Measured
// (testdata/README.md item 46): with no image the canvas is the colour; an
// image Daily cannot load (a 404) did NOT show the colour but a flat
// grey-green, and the stream kept running. A colour-only background (URL
// empty) sends the colour and no image params or assets: the host's
// fallback after its own check of the image URL fails. After
// KindUnknownOutcome, stop before retrying (see
// provider4meetingus.LiveStreamer).
func (c *Client) StartStream(ctx context.Context, req p.StreamStart) (err error) {
	const op = "start_stream"
	l := streamLog{orientation: orientationOf(req.Layout.Orientation), dests: len(req.Destinations),
		onAir: len(req.Layout.OnAir), overlay: req.Layout.Overlay != "" || req.Layout.Mark != ""}
	defer func() { c.logStream(ctx, op, err, l) }()
	if !c.group(req.Room) {
		return p.NewError(p.KindInvalidRequest, op, 0)
	}
	l.room = req.Room
	if err := req.Validate(); err != nil {
		return err
	}
	if !sessionsOnly(req.Layout.OnAir) {
		return p.NewError(p.KindInvalidRequest, op, 0)
	}
	urls := make(rtmpURLs, len(req.Destinations))
	for i, d := range req.Destinations {
		urls[i] = d.Target().Reveal()
	}
	layout := layoutOf(req.Layout)
	layout.CompositionID = streamComposition
	if hasImage(req.Layout) {
		layout.SessionAssets = map[string]string{backgroundAssetPath: req.Layout.Background.URL}
	}
	var color string
	if req.Layout.Background != nil {
		color = req.Layout.Background.FallbackColor()
	}
	w, h := req.Size()
	return c.streamCall(ctx, op, req.Room, "start", struct {
		InstanceID      string       `json:"instanceId"`
		RTMPURL         rtmpURLs     `json:"rtmpUrl"`
		Width           int          `json:"width"`
		Height          int          `json:"height"`
		VideoBitrate    int          `json:"videoBitrate,omitempty"`    // kbps; accepted (200), effect not measurable on the probe
		BackgroundColor string       `json:"backgroundColor,omitempty"` // "#RRGGBB"
		Layout          streamLayout `json:"layout"`
		MaxDuration     int64        `json:"maxDuration"` // seconds
	}{instanceFor(req.Room, req.Layout.Orientation), urls, w, h, req.VideoBitrate, color, layout,
		int64(req.EffectiveMaxDuration() / time.Second)}, nil)
}

// UpdateStream changes what the layout's orientation instance shows. It never
// sends session assets: the start's background stays declared, and
// Layout.Background only switches it on or off (its URL is not re-read).
func (c *Client) UpdateStream(ctx context.Context, req p.StreamUpdate) (err error) {
	const op = "update_stream"
	l := streamLog{orientation: orientationOf(req.Layout.Orientation), onAir: len(req.Layout.OnAir),
		overlay: req.Layout.Overlay != "" || req.Layout.Mark != ""}
	defer func() { c.logStream(ctx, op, err, l) }()
	if !c.group(req.Room) {
		return p.NewError(p.KindInvalidRequest, op, 0)
	}
	l.room = req.Room
	if err := req.Validate(); err != nil {
		return err
	}
	if !sessionsOnly(req.Layout.OnAir) {
		return p.NewError(p.KindInvalidRequest, op, 0)
	}
	// No composition: the running stream keeps the start's (item 44).
	return c.streamCall(ctx, op, req.Room, "update", struct {
		InstanceID string       `json:"instanceId"`
		Layout     streamLayout `json:"layout"`
	}{instanceFor(req.Room, req.Layout.Orientation), layoutOf(req.Layout)}, nil)
}

// StopStream stops the room's landscape AND portrait streams. It tries both
// even when the first fails, and returns the failures joined (nil when both
// stopped or had nothing to stop); when one is KindUnknownOutcome it comes
// first, so KindOf and DefinitelyNotApplied read the riskier answer. A stop
// of a portrait instance that never started, with landscape live, answers
// the same 400 "does not have an active live stream with instance id <id>"
// (probe 2026-11-19, testdata/README.md item 46), and the landscape stream
// kept running. Per instance it is idempotent: 404 (no
// room or no call, hence no stream) is success, and so is Daily's 400
// invalid-request-error saying no stream is running (stoppedAlready; the
// 2026-11-19 rehearsal, testdata/README.md question 40). Any other 400 stays
// KindInvalidRequest. Callers may retry it safely, and should on
// KindUnknownOutcome so a lost answer does not leave a stream running.
func (c *Client) StopStream(ctx context.Context, room string) (err error) {
	const op = "stop_stream"
	var l streamLog
	defer func() { c.logStream(ctx, op, err, l) }()
	if !c.group(room) {
		return p.NewError(p.KindInvalidRequest, op, 0)
	}
	l.room = room
	landscape := c.stopInstance(ctx, op, room, p.StreamLandscape)
	portrait := c.stopInstance(ctx, op, room, p.StreamPortrait)
	switch {
	case landscape == nil:
		return portrait
	case portrait == nil:
		return landscape
	case p.KindOf(portrait) == p.KindUnknownOutcome:
		// KindOf reads the first *Error: put an unknown outcome first, so a
		// caller never reads "definitely not applied" while one may have.
		return errors.Join(portrait, landscape)
	}
	return errors.Join(landscape, portrait)
}

// StopOrientation stops only the room's stream of one orientation, with the
// same success rules as StopStream.
func (c *Client) StopOrientation(ctx context.Context, room string, o p.StreamOrientation) (err error) {
	const op = "stop_stream"
	l := streamLog{orientation: orientationOf(o)}
	defer func() { c.logStream(ctx, op, err, l) }()
	if !c.group(room) || !o.Valid() {
		return p.NewError(p.KindInvalidRequest, op, 0)
	}
	l.room = room
	return c.stopInstance(ctx, op, room, o)
}

func (c *Client) stopInstance(ctx context.Context, op, room string, o p.StreamOrientation) error {
	body := struct {
		InstanceID string `json:"instanceId"`
	}{instanceFor(room, o)}
	var refusal []byte
	err := c.streamCall(ctx, op, room, "stop", body, &refusal)
	if errors.Is(err, p.ErrNotFound) || stoppedAlready(err, refusal) {
		return nil
	}
	return err
}
