// Package dispatch4meetingus is the product-neutral Daily webhook
// dispatcher: ONE webhook URL for a Daily account, routed to products by
// room-name prefix (founder rulings 2026-11-20: "as-" for AskStage,
// "cm-" later, everything else to the default handler, CommittedMe).
//
// Per delivery:
//  1. the body is read once (at most MaxBody; larger 413, unreadable 400);
//  2. it is verified against every configured secret; the secret that
//     verifies decides the mode (test or live), never the URL path;
//  3. the signed verification envelope {"test":"test"} gets 200 here and
//     goes nowhere; any unverified body gets 401 and goes nowhere (every
//     product, the default handler included, only ever sees verified
//     deliveries; a default handler that verifies itself still does, on
//     the same bytes);
//  4. a room name under a registered prefix goes to that product's
//     handler, with the verified mode; when the product answers that the
//     room is not its own (ServeDaily returns false, nothing written), and
//     for every name under no registered prefix, the default handler
//     serves the request.
//
// Every handler gets the original request as received: the same method,
// URL and headers (X-Webhook-Signature and X-Webhook-Timestamp included)
// and a byte-identical body, so a handler that verifies itself works
// unchanged.
//
// Host routes: the dispatcher is mounted at POST /v0/webhooks/daily; the
// older POST /v0/commitius/webhook/daily/{mode} is routed into the SAME
// dispatcher (its {mode} is ignored) and stays until Daily is repointed at
// the new URL.
package dispatch4meetingus

import (
	"bytes"
	"errors"
	"io"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/strongo/logus"

	"github.com/sneat-co/meetingus/backend/daily4meetingus"
	p "github.com/sneat-co/meetingus/backend/provider4meetingus"
)

// MaxBody is the largest delivery accepted (64 KiB, the feed's bound).
const MaxBody = 64 << 10

// ErrInvalidConfig is returned by New for a missing or invalid setting.
var ErrInvalidConfig = errors.New("dispatch4meetingus: invalid configuration")

// Secret is one Daily webhook signing secret (standard base64 of at least 32
// bytes, as Daily issues it) and the mode of the deliveries it signs.
type Secret struct {
	Mode   p.Mode
	Secret p.Secret
}

// Delivery is what a product handler learns about a verified delivery
// besides the request itself.
type Delivery struct {
	Mode p.Mode // decided by the secret that verified the signature
	Room string // the room name the route was chosen by
	Body []byte // the body as received (the request's body has the same bytes)
}

// ProductHandler serves the verified deliveries of one product's rooms.
// ServeDaily returns false, having written NOTHING to w, when the room is
// not the product's (for example a CommittedMe room whose random name
// happens to start with the product's prefix): the dispatcher then has the
// default handler serve the original request. Otherwise it writes the
// response and returns true. r is the original request with its body
// unread.
type ProductHandler interface {
	ServeDaily(w http.ResponseWriter, r *http.Request, d Delivery) (handled bool)
}

// ProductHandlerFunc adapts a function to ProductHandler.
type ProductHandlerFunc func(w http.ResponseWriter, r *http.Request, d Delivery) bool

// ServeDaily implements ProductHandler.
func (f ProductHandlerFunc) ServeDaily(w http.ResponseWriter, r *http.Request, d Delivery) bool {
	return f(w, r, d)
}

// Route registers a product: the room-name prefix of its rooms (non-empty,
// configuration, for example room4meetingus.Service.RoomNamePrefix) and
// its handler.
type Route struct {
	Prefix  string
	Handler ProductHandler
}

// Config configures a Dispatcher. Now, at least one secret and Default are
// required.
type Config struct {
	Now func() time.Time
	// Secrets: every secret Daily signs this URL's deliveries with, each
	// tagged with its mode (during a rotation, old and new side by side). A
	// secret may be configured once, for one mode.
	Secrets []Secret
	// Tolerance of the signature timestamp: zero is
	// daily4meetingus.DefaultWebhookTolerance, at most MaxWebhookTolerance.
	Tolerance time.Duration
	// Products are matched by room-name prefix. A duplicate prefix, or one
	// that is a prefix of another (an overlap), is refused: every name has
	// at most one product.
	Products []Route
	// Default serves every verified delivery no product takes: unregistered
	// room names, deliveries naming no room, and those a product declined.
	Default http.Handler
}

// Dispatcher is the http.Handler of the shared Daily webhook URL.
type Dispatcher struct {
	now      func() time.Time
	verifier *daily4meetingus.WebhookVerifier
	routes   []Route // longest prefix first
	fallback http.Handler
}

var _ http.Handler = (*Dispatcher)(nil)

// New validates cfg and builds a Dispatcher.
func New(cfg Config) (*Dispatcher, error) {
	if cfg.Now == nil || cfg.Default == nil || len(cfg.Secrets) == 0 {
		return nil, ErrInvalidConfig
	}
	secrets := make([]daily4meetingus.WebhookSecret, 0, len(cfg.Secrets))
	for _, s := range cfg.Secrets {
		if s.Mode != p.ModeLive && s.Mode != p.ModeTest {
			return nil, ErrInvalidConfig
		}
		// the account a secret verifies for is its mode; a repeated secret is refused
		secrets = append(secrets, daily4meetingus.WebhookSecret{Account: string(s.Mode), Secret: s.Secret})
	}
	v, err := daily4meetingus.NewWebhookVerifier(secrets, cfg.Tolerance)
	if err != nil {
		return nil, ErrInvalidConfig
	}
	routes := slices.Clone(cfg.Products)
	for i, r := range routes {
		if r.Prefix == "" || r.Handler == nil {
			return nil, ErrInvalidConfig
		}
		for _, o := range routes[:i] {
			if strings.HasPrefix(r.Prefix, o.Prefix) || strings.HasPrefix(o.Prefix, r.Prefix) {
				return nil, ErrInvalidConfig // a duplicate or an overlap
			}
		}
	}
	slices.SortStableFunc(routes, func(a, b Route) int { return len(b.Prefix) - len(a.Prefix) })
	return &Dispatcher{now: cfg.Now, verifier: v, routes: routes, fallback: cfg.Default}, nil
}

// route is the product handler of room (nil: the default handler).
func (d *Dispatcher) route(room string) ProductHandler {
	for _, r := range d.routes {
		if strings.HasPrefix(room, r.Prefix) {
			return r.Handler
		}
	}
	return nil
}

// ServeHTTP implements http.Handler (see the package documentation).
func (d *Dispatcher) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	body, err := io.ReadAll(io.LimitReader(r.Body, MaxBody+1))
	switch {
	case err != nil:
		writeJSON(w, http.StatusBadRequest, `{"error":"invalid_request"}`)
		return
	case len(body) > MaxBody:
		writeJSON(w, http.StatusRequestEntityTooLarge, `{"error":"too_large"}`)
		return
	}
	account, verr := d.verifier.Verify(body, r.Header, d.now())
	if verr != nil {
		writeJSON(w, http.StatusUnauthorized, `{"error":"unauthenticated"}`)
		return
	}
	ev := daily4meetingus.WebhookParser{}.ParseEvent(body)
	if ev.Kind == p.EventVerification {
		writeJSON(w, http.StatusOK, `{"result":"verified"}`)
		return
	}
	if h := d.route(ev.Room); h != nil {
		tw := &trackingWriter{ResponseWriter: w}
		if h.ServeDaily(tw, replay(r, body), Delivery{Mode: p.Mode(account), Room: ev.Room, Body: body}) {
			return
		}
		if tw.wrote {
			// it declined after answering: the answer stands, nothing is forwarded
			logus.Errorf(r.Context(), "meetingus daily dispatch: a product handler wrote a response and declined the delivery; not forwarded: room=%s", ev.Room)
			return
		}
	}
	d.fallback.ServeHTTP(w, replay(r, body))
}

// replay is the original request with a fresh, byte-identical body.
func replay(r *http.Request, body []byte) *http.Request {
	out := r.Clone(r.Context())
	out.Body = io.NopCloser(bytes.NewReader(body))
	out.ContentLength = int64(len(body))
	out.GetBody = func() (io.ReadCloser, error) { return io.NopCloser(bytes.NewReader(body)), nil }
	return out
}

// trackingWriter records whether anything was written.
type trackingWriter struct {
	http.ResponseWriter
	wrote bool
}

func (t *trackingWriter) WriteHeader(code int) {
	t.wrote = true
	t.ResponseWriter.WriteHeader(code)
}

func (t *trackingWriter) Write(b []byte) (int, error) {
	t.wrote = true
	return t.ResponseWriter.Write(b)
}

func writeJSON(w http.ResponseWriter, status int, body string) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_, _ = io.WriteString(w, body)
}
