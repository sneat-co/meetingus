package provider4meetingus

import (
	"context"
	"log/slog"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	c "github.com/sneat-co/meetingus/backend/contract4meetingus"
)

// Live streaming bounds.
const (
	// MaxStreamDestinations bounds the RTMP destinations of one stream.
	MaxStreamDestinations = 3
	// MaxStreamURLLen bounds a destination URL (without its key).
	MaxStreamURLLen = 512
	// MaxStreamKeyLen bounds a destination stream key.
	MaxStreamKeyLen = 512
	// MaxStreamOverlayLen bounds the on-stream text overlay, in characters.
	MaxStreamOverlayLen = 120
	// StreamMarkPrefix is the on-stream mark before the channel handle. It
	// is short so the whole mark fits one line of the footer band, portrait
	// included (the 2026-11-19 probe frames clip or wrap a ~42-character line
	// at 1.6 gu on a 1080-pixel-wide picture).
	StreamMarkPrefix = "AskStage.tv @"
	// MaxStreamMarkLen bounds StreamLayout.Mark (a contract4meetingus.ValidLine
	// line), in grapheme clusters: the prefix
	// plus a YouTube handle (at most 30 characters) with room to spare.
	MaxStreamMarkLen = c.MaxStreamMarkLen
	// MaxStreamBackgroundURLLen bounds StreamBackground.URL, in bytes.
	MaxStreamBackgroundURLLen = 1024
	// MinStreamVideoBitrate and MaxStreamVideoBitrate bound a non-zero
	// StreamStart.VideoBitrate, in kbps.
	MinStreamVideoBitrate = 6000
	MaxStreamVideoBitrate = 8000
	// MinStreamSide and MaxStreamSide bound a non-zero StreamStart.Width and
	// Height, in pixels (Daily composes at most 1920 on the long side).
	MinStreamSide = 320
	MaxStreamSide = 1920
	// DefaultStreamMaxDuration caps a stream whose StreamStart sets no
	// MaxDuration. It is an intended bound if a stop is lost or refused;
	// provider enforcement and the claimed Daily default of 15000 s remain
	// unverified. It covers a 70-minute show with ample margin.
	DefaultStreamMaxDuration = 3 * time.Hour
	// MinStreamMaxDuration and MaxStreamMaxDuration bound StreamStart.MaxDuration.
	// The cap holds a show's longest stream, its 4-hour live limit plus the
	// 2-minute wrap-up (askstage spec show-length-limit), with 3 minutes of
	// margin. It is below the UNVERIFIED assumed Daily default of 15000 s;
	// neither that default nor provider cutoff enforcement is proved here.
	// Whether Daily can lengthen a RUNNING stream is unconfirmed until the
	// provider test; until then a show starts its stream with its longest
	// allowed time and stops it
	// early (backstage docs/askstage/VIDEO_ROOM_BUILD_PLAN.md, open question 4;
	// a working default that awaits the owner).
	MinStreamMaxDuration = time.Minute
	MaxStreamMaxDuration = 4*time.Hour + 5*time.Minute
)

var streamChannelPattern = regexp.MustCompile(`^[A-Za-z0-9_.-]{1,64}$`)

// StreamMark is the short on-stream mark for a channel handle:
// "AskStage.tv @{channel}". A mark longer than MaxStreamMarkLen is refused.
// Put it in StreamLayout.Mark (or, for older callers, Overlay).
func StreamMark(channel string) (string, error) {
	m := StreamMarkPrefix + channel
	if !streamChannelPattern.MatchString(channel) || len(m) > MaxStreamMarkLen {
		return "", NewError(KindInvalidRequest, "stream_mark", 0)
	}
	return m, nil
}

// StreamOrientation picks the shape of a stream and, at the provider, its
// instance: a room may run one landscape and one portrait stream at once.
type StreamOrientation string

const (
	// StreamLandscape is the 16:9 stream ("" means the same). Its provider
	// instance is the one a room has always used.
	StreamLandscape StreamOrientation = "landscape"
	// StreamPortrait is the 9:16 (vertical) stream, run as a second instance.
	StreamPortrait StreamOrientation = "portrait"
)

// Portrait reports the portrait orientation; anything else is landscape.
func (o StreamOrientation) Portrait() bool { return o == StreamPortrait }

// Valid reports a known orientation ("" counts as landscape).
func (o StreamOrientation) Valid() bool {
	return o == "" || o == StreamLandscape || o == StreamPortrait
}

// StreamBackground is a full-picture image behind the participants' video,
// or (URL empty) only a canvas colour. A nil StreamLayout.Background sends
// neither: the provider's default canvas (Daily: black).
// The provider fetches URL itself when the stream starts, so it must be a
// public https image (PNG, JPEG or WebP; it need not have a file extension)
// that is already served: send only URLs known to answer 200.
//
// Color is the fallback canvas: a solid "#RRGGBB" colour the provider
// paints, without any fetch, wherever neither video nor image covers the
// picture. Empty means DefaultStreamBackgroundColor. Measured with Daily
// (daily4meetingus/testdata/README.md item 46): with no image the canvas is
// this colour; an image Daily cannot load (a 404) is NOT replaced by it, the
// background is then a flat grey-green, and the stream still runs.
type StreamBackground struct {
	URL   string
	Color string
}

// DefaultStreamBackgroundColor is the fallback canvas colour: Sunrise warm
// cream (CommittedMe/AskStage brand direction).
const DefaultStreamBackgroundColor = "#F6E3D3"

var streamColorPattern = regexp.MustCompile(`^#[0-9A-Fa-f]{6}$`)

// FallbackColor is Color, or DefaultStreamBackgroundColor when empty.
func (b StreamBackground) FallbackColor() string {
	if b.Color == "" {
		return DefaultStreamBackgroundColor
	}
	return b.Color
}

// Validate checks an absolute https URL with a host, no user info and no
// fragment, of visible ASCII and at most MaxStreamBackgroundURLLen bytes,
// and an empty or "#RRGGBB" colour. An empty URL is a colour-only
// background: no image, just the colour (the host's fallback after its own
// check of the image URL fails).
func (b StreamBackground) Validate() error {
	bad := NewError(KindInvalidRequest, "validate_stream_background", 0)
	if b.Color != "" && !streamColorPattern.MatchString(b.Color) {
		return bad
	}
	if b.URL == "" {
		return nil // colour only
	}
	if !printableASCII(b.URL, MaxStreamBackgroundURLLen) || strings.Contains(b.URL, "#") {
		return bad
	}
	u, err := url.Parse(b.URL)
	if err != nil || u.Scheme != "https" || u.Host == "" || u.User != nil || !validPort(u.Port()) {
		return bad
	}
	return nil
}

// StreamDestination is one RTMP output: the ingest URL and the stream key,
// passed through to the provider for one call. Both are secrets: they are
// never stored, never logged and never put into an error. Build it with
// NewStreamDestination at the request boundary and drop it after the call.
type StreamDestination struct {
	URL Secret // rtmp:// or rtmps:// ingest URL without the key
	Key Secret // the stream key
}

// NewStreamDestination wraps an ingest URL and a stream key.
func NewStreamDestination(ingestURL, key string) StreamDestination {
	return StreamDestination{URL: NewSecret(ingestURL), Key: NewSecret(key)}
}

// LogValue keeps both values out of log/slog output.
func (StreamDestination) LogValue() slog.Value { return slog.StringValue(redacted) }

// printableASCII reports a non-empty string of visible ASCII (no space, no control).
func printableASCII(s string, maxLen int) bool {
	if s == "" || len(s) > maxLen {
		return false
	}
	for i := 0; i < len(s); i++ {
		if s[i] <= ' ' || s[i] > '~' {
			return false
		}
	}
	return true
}

// Validate checks the destination: an rtmp/rtmps URL with a host (and a
// port in 1..65535 when given), no user info, query (not even a bare "?") or
// fragment, and a key of visible ASCII with no "#" and no leading "/". A key
// may carry "?" and "/" inside it (some services put parameters there); the
// assembled target must keep the URL's scheme and host and have no fragment.
// The error never carries either value.
func (d StreamDestination) Validate() error {
	raw, key := d.URL.Reveal(), d.Key.Reveal()
	bad := NewError(KindInvalidRequest, "validate_stream_destination", 0)
	if !printableASCII(raw, MaxStreamURLLen) || !printableASCII(key, MaxStreamKeyLen) ||
		strings.Contains(raw, "#") || strings.Contains(key, "#") || strings.HasPrefix(key, "/") {
		return bad
	}
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "rtmp" && u.Scheme != "rtmps") || u.Host == "" || u.User != nil ||
		u.RawQuery != "" || u.ForceQuery || !validPort(u.Port()) {
		return bad
	}
	t, err := url.Parse(d.Target().Reveal())
	if err != nil || t.Scheme != u.Scheme || t.Host != u.Host || t.Fragment != "" {
		return bad
	}
	return nil
}

func validPort(port string) bool {
	if port == "" {
		return true
	}
	n, err := strconv.Atoi(port)
	return err == nil && n >= 1 && n <= 65535
}

// Target is the full RTMP target "{url}/{key}" the provider publishes to. It is
// a Secret: reveal it only into the provider request body.
func (d StreamDestination) Target() Secret {
	return NewSecret(strings.TrimRight(d.URL.Reveal(), "/") + "/" + d.Key.Reveal())
}

// StreamLayout is what the stream shows. OnAir lists the provider session ids
// (as returned by Transport.Presence) whose video and audio go on air, in
// STAGE ORDER (host, co-host, guests): the provider places them in that
// order. It is input only and never stored.
//
// Mark is the short footer mark, for example StreamMark(channel), centred in
// the footer band. Overlay is the older free text, kept for compatibility:
// it is shown only when Mark is empty. FooterBand reserves a band at the
// bottom of the picture that no video covers, so the mark never covers a
// face. Orientation picks the provider instance (and shape) the layout is
// for. Background is the image behind the video; nil means none.
//
// PRIVACY: only the OnAir sessions are broadcast. For Daily this rests on
// layout.participants, which Daily's REST schema does not list; the
// 2026-11-19 rehearsal measured it on a real account
// (daily4meetingus/testdata/README.md item 44): a session added by an update
// appeared and one removed by an update left the received stream, and a
// person never selected was never broadcast.
type StreamLayout struct {
	OnAir       []string
	Overlay     string // deprecated: use Mark
	Mark        string
	FooterBand  bool
	Orientation StreamOrientation
	Preset      StreamLayoutPreset
	Question    string // approved on-air text for Question focus; empty clears the card
	Background  *StreamBackground
	// Labels is how participants are named on the picture (StreamLabels).
	Labels StreamLabels
	// Banner is the lower-third name banner; nil shows none.
	Banner *StreamBanner
}

// StreamLayoutPreset controls the composition of the already selected on-air sessions.
type StreamLayoutPreset string

const (
	StreamLayoutAutomatic  StreamLayoutPreset = ""
	StreamLayoutSideBySide StreamLayoutPreset = "side-by-side"
	StreamLayoutSpeaker    StreamLayoutPreset = "speaker-focus"
	StreamLayoutQuestion   StreamLayoutPreset = "question-focus"
)

// Valid reports whether the preset is supported.
func (p StreamLayoutPreset) Valid() bool {
	return p == StreamLayoutAutomatic || p == StreamLayoutSideBySide || p == StreamLayoutSpeaker || p == StreamLayoutQuestion
}

// StreamLabels is how a stream names its participants on the picture.
type StreamLabels string

const (
	// StreamLabelsNone: no participant labels on the picture.
	StreamLabelsNone StreamLabels = ""
	// StreamLabelsName: each tile shows the participant's token display
	// name (TokenRequest.DisplayName). The composed label keeps the name the
	// participant joined with: it changes only with a new token (rejoin).
	StreamLabelsName StreamLabels = "name"
)

// Valid reports a known label style.
func (s StreamLabels) Valid() bool { return s == StreamLabelsNone || s == StreamLabelsName }

// Banner bounds, in characters.
const (
	MaxStreamBannerTitleLen    = c.MaxStreamBannerTitleLen
	MaxStreamBannerSubtitleLen = c.MaxStreamBannerSubtitleLen
)

// StreamBanner is a lower-third banner: a title (for example a guest's
// name) and an optional subtitle, one line each. It is drawn over the
// picture (tiles included), above the footer band.
type StreamBanner struct {
	Title    string
	Subtitle string
}

// Validate checks a contract4meetingus.ValidLine title of at most
// MaxStreamBannerTitleLen grapheme clusters and an empty or valid subtitle of
// at most MaxStreamBannerSubtitleLen.
func (b StreamBanner) Validate() error {
	if !c.ValidLine(b.Title, MaxStreamBannerTitleLen) ||
		(b.Subtitle != "" && !c.ValidLine(b.Subtitle, MaxStreamBannerSubtitleLen)) {
		return NewError(KindInvalidRequest, "validate_stream_banner", 0)
	}
	return nil
}

// Validate checks 1..MaxGroupConnections distinct session ids, a single-line
// overlay of at most MaxStreamOverlayLen characters, a single-line mark of at
// most MaxStreamMarkLen characters, a known orientation and a valid
// background.
func (l StreamLayout) Validate() error {
	bad := NewError(KindInvalidRequest, "validate_stream_layout", 0)
	if len(l.OnAir) == 0 || len(l.OnAir) > MaxGroupConnections {
		return bad
	}
	seen := make(map[string]bool, len(l.OnAir))
	for _, id := range l.OnAir {
		if !ValidOpaqueID(id) || seen[id] {
			return bad
		}
		seen[id] = true
	}
	if !singleLine(l.Overlay, MaxStreamOverlayLen) || (l.Mark != "" && !c.ValidLine(l.Mark, MaxStreamMarkLen)) || !l.Orientation.Valid() ||
		!l.Labels.Valid() || !l.Preset.Valid() ||
		(l.Question != "" && (l.Preset != StreamLayoutQuestion || !c.ValidLine(l.Question, c.MaxStreamQuestionLen))) {
		return bad
	}
	if l.Banner != nil {
		if err := l.Banner.Validate(); err != nil {
			return err
		}
	}
	if l.Background != nil {
		return l.Background.Validate()
	}
	return nil
}

// singleLine: valid UTF-8, at most maxLen characters, no line break.
func singleLine(s string, maxLen int) bool {
	return utf8.ValidString(s) && utf8.RuneCountInString(s) <= maxLen && strings.IndexFunc(s, lineBreaking) < 0
}

// lineBreaking: control characters and the Unicode line/paragraph separators.
func lineBreaking(r rune) bool { return unicode.IsControl(r) || r == '\u2028' || r == '\u2029' }

// StreamStart starts the room's live stream to the given destinations.
type StreamStart struct {
	Room         string
	Destinations []StreamDestination
	Layout       StreamLayout
	// MaxDuration ends the stream at the provider after this long, even if
	// no stop arrives. Zero means DefaultStreamMaxDuration; otherwise it must
	// be whole seconds within MinStreamMaxDuration..MaxStreamMaxDuration.
	MaxDuration time.Duration
	// Width and Height are the picture size in pixels. Both zero means the
	// orientation's default (Size); otherwise both are set, even, within
	// MinStreamSide..MaxStreamSide and in the layout's orientation.
	Width, Height int
	// VideoBitrate is in kbps: zero means the provider default, otherwise
	// MinStreamVideoBitrate..MaxStreamVideoBitrate.
	VideoBitrate int
}

// Size is Width x Height, or the orientation's default when both are zero:
// 1920x1080 landscape, 1080x1920 portrait.
func (r StreamStart) Size() (width, height int) {
	if r.Width == 0 && r.Height == 0 {
		if r.Layout.Orientation.Portrait() {
			return 1080, 1920
		}
		return 1920, 1080
	}
	return r.Width, r.Height
}

// validPicture checks the size and the bitrate.
func (r StreamStart) validPicture() bool {
	if r.VideoBitrate != 0 && (r.VideoBitrate < MinStreamVideoBitrate || r.VideoBitrate > MaxStreamVideoBitrate) {
		return false
	}
	w, h := r.Size()
	side := func(n int) bool { return n >= MinStreamSide && n <= MaxStreamSide && n%2 == 0 }
	return side(w) && side(h) && r.Layout.Orientation.Portrait() == (h > w)
}

// EffectiveMaxDuration is MaxDuration, or DefaultStreamMaxDuration when unset.
func (r StreamStart) EffectiveMaxDuration() time.Duration {
	if r.MaxDuration == 0 {
		return DefaultStreamMaxDuration
	}
	return r.MaxDuration
}

// Validate checks the room name, 1..MaxStreamDestinations distinct valid
// destinations, the layout, the max duration, the size and the bitrate.
func (r StreamStart) Validate() error {
	bad := NewError(KindInvalidRequest, "validate_stream_start", 0)
	if !ValidRoomName(r.Room) || len(r.Destinations) == 0 || len(r.Destinations) > MaxStreamDestinations || !r.validPicture() {
		return bad
	}
	if d := r.EffectiveMaxDuration(); d < MinStreamMaxDuration || d > MaxStreamMaxDuration || d%time.Second != 0 {
		return bad
	}
	seen := make(map[string]bool, len(r.Destinations))
	for _, d := range r.Destinations {
		if err := d.Validate(); err != nil {
			return err
		}
		t := d.Target().Reveal()
		if seen[t] {
			return bad
		}
		seen[t] = true
	}
	return r.Layout.Validate()
}

// LogValue logs only a safe summary: the room, the orientation, how many
// destinations and on-air sessions, and whether an overlay or mark is set.
func (r StreamStart) LogValue() slog.Value {
	return slog.GroupValue(slog.String("room", r.Room), slog.String("orientation", string(r.Layout.Orientation)),
		slog.Int("destinations", len(r.Destinations)), slog.Int("on_air", len(r.Layout.OnAir)),
		slog.Bool("overlay", r.Layout.Overlay != "" || r.Layout.Mark != ""))
}

// StreamUpdate changes what a running stream shows (on-air sessions, mark,
// background). Layout.Orientation picks the instance it updates.
// Destinations cannot be changed by an update: stop and start again.
type StreamUpdate struct {
	Room   string
	Layout StreamLayout
}

// Validate checks the room name and the layout.
func (r StreamUpdate) Validate() error {
	if !ValidRoomName(r.Room) {
		return NewError(KindInvalidRequest, "validate_stream_update", 0)
	}
	return r.Layout.Validate()
}

// LiveStreamer is the provider-neutral live streaming port: the provider
// composes the room and publishes it to RTMP destinations. Nothing it is
// given is stored by the port or its implementations.
//
// Errors are *Error. Besides the Transport kinds:
//   - KindStreamingNotAllowed: the provider account cannot live stream
//     (plan or feature not enabled); nothing changed.
//   - KindBadStreamKey and KindDestinationDropped: reported ASYNCHRONOUSLY by
//     the provider (a start is accepted before any RTMP connection is made),
//     so implementations surface them from provider events, not from Start.
//   - KindNotFound: the room is absent or hosts no call.
//
// A provider acceptance means "sent", not "live": confirmation also arrives
// as a provider event.
//
// A StartStream with KindUnknownOutcome may have started the stream, and the
// port has no read-back: call StopStream (or wait for the provider's
// "stream started" event) BEFORE retrying StartStream. Implementations name
// one fixed stream instance per room and orientation, so a retry cannot
// start a second stream of that orientation, but a provider "already
// streaming" refusal after a lost start would still read as
// DefinitelyNotApplied.
type LiveStreamer interface {
	StartStream(ctx context.Context, req StreamStart) error
	UpdateStream(ctx context.Context, req StreamUpdate) error
	// StopStream stops the room's streams, landscape AND portrait. A room
	// with no call or no stream (of either orientation) is success. It is
	// idempotent in effect: callers may always retry it, and should on
	// KindUnknownOutcome. It tries both even when one fails.
	StopStream(ctx context.Context, room string) error
}

// OrientationStopper is an OPTIONAL LiveStreamer extension, found by type
// assertion: it stops only the room's stream of one orientation, with the
// same success rules as StopStream. A LiveStreamer without it can still run
// a portrait stream, but a portrait that must be stopped on its own can then
// only be stopped with StopStream, which stops landscape too.
type OrientationStopper interface {
	StopOrientation(ctx context.Context, room string, o StreamOrientation) error
}

// StreamInstanceNamer is an OPTIONAL provider capability, found by type
// assertion: the fixed stream instance id the provider uses for a room's
// stream of one orientation (every start, update and stop of that
// orientation names it). It is the single source of the id formula; a host
// reads it through room4meetingus.Service.StreamInstanceIDs, for example
// for a status line.
type StreamInstanceNamer interface {
	StreamInstanceID(room string, o StreamOrientation) string
}
