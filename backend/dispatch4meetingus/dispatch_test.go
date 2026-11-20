package dispatch4meetingus

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/strongo/logus"

	"github.com/sneat-co/meetingus/backend/daily4meetingus"
	p "github.com/sneat-co/meetingus/backend/provider4meetingus"
)

var (
	testKey = bytes.Repeat([]byte{1}, 32)
	liveKey = bytes.Repeat([]byte{2}, 32)
	cmKey   = bytes.Repeat([]byte{3}, 32) // a key no dispatcher secret holds
	now     = time.Unix(1_800_000_000, 0)
)

type logSink struct {
	mu      sync.Mutex
	entries []string
}

func (l *logSink) Log(_ context.Context, e logus.LogEntry) error {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.entries = append(l.entries, fmt.Sprintf(e.MessageFormat, e.MessageArgs...))
	return nil
}

func (l *logSink) all() string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return strings.Join(l.entries, "\n")
}

var logs = &logSink{}

func init() { logus.AddLogEntryHandler(logs) }

func secret(k []byte) p.Secret { return p.NewSecret(base64.StdEncoding.EncodeToString(k)) }

// signed is a POST of body signed with key, as Daily sends it.
func signed(key []byte, body string) *http.Request {
	r := httptest.NewRequest(http.MethodPost, "https://api.example.test/v0/commitius/webhook/daily/test?x=1", strings.NewReader(body))
	ts := strconv.FormatInt(now.UnixMilli(), 10)
	var compact bytes.Buffer
	if err := jsonCompact(&compact, body); err != nil {
		panic(err)
	}
	r.Header.Set(daily4meetingus.WebhookTimestampHeader, ts)
	r.Header.Set(daily4meetingus.WebhookSignatureHeader, base64.StdEncoding.EncodeToString(daily4meetingus.SignWebhook(key, ts, compact.Bytes())))
	r.Header.Set("Content-Type", "application/json")
	r.Header.Set("X-Extra", "kept")
	return r
}

func event(room string) string {
	// deliberately not compact: forwarding must keep the exact bytes
	return `{"id": "ev-1", "type": "participant.joined", "event_ts": 1800000000.5,  "payload": {"room": "` + room + `", "user_id": "u-1", "session_id": "s-1", "joined_at": 1800000000}}`
}

// seen is what a handler received.
type seen struct {
	method, url string
	header      http.Header
	body        []byte
	mode        p.Mode
	room        string
}

type recorder struct {
	mu   sync.Mutex
	got  []seen
	code int
}

func (h *recorder) record(r *http.Request, d Delivery) {
	b, _ := io.ReadAll(r.Body)
	h.mu.Lock()
	defer h.mu.Unlock()
	h.got = append(h.got, seen{method: r.Method, url: r.URL.String(), header: r.Header.Clone(), body: b, mode: d.Mode, room: d.Room})
}

func (h *recorder) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	h.record(r, Delivery{})
	w.WriteHeader(cmp(h.code, http.StatusNoContent))
}

func cmp(a, b int) int {
	if a != 0 {
		return a
	}
	return b
}

// product records and handles (or declines with decline set).
type product struct {
	recorder
	decline, writeThenDecline bool
}

func (h *product) ServeDaily(w http.ResponseWriter, r *http.Request, d Delivery) bool {
	h.record(r, d)
	if h.writeThenDecline {
		w.WriteHeader(http.StatusTeapot)
		return false
	}
	if h.decline {
		return false
	}
	w.WriteHeader(http.StatusAccepted)
	return true
}

func newDispatcher(t *testing.T, def http.Handler, routes ...Route) *Dispatcher {
	t.Helper()
	d, err := New(Config{Now: func() time.Time { return now }, Default: def, Products: routes,
		Secrets: []Secret{{Mode: p.ModeTest, Secret: secret(testKey)}, {Mode: p.ModeLive, Secret: secret(liveKey)}}})
	if err != nil {
		t.Fatal(err)
	}
	return d
}

func serve(d http.Handler, r *http.Request) *httptest.ResponseRecorder {
	w := httptest.NewRecorder()
	d.ServeHTTP(w, r)
	return w
}

func TestNewRefusesBadConfig(t *testing.T) {
	h := &product{}
	ok := Config{Now: time.Now, Default: &recorder{}, Secrets: []Secret{{Mode: p.ModeTest, Secret: secret(testKey)}}}
	for name, mut := range map[string]func(*Config){
		"no clock":       func(c *Config) { c.Now = nil },
		"no default":     func(c *Config) { c.Default = nil },
		"no secrets":     func(c *Config) { c.Secrets = nil },
		"bad mode":       func(c *Config) { c.Secrets = []Secret{{Mode: "prod", Secret: secret(testKey)}} },
		"short secret":   func(c *Config) { c.Secrets = []Secret{{Mode: p.ModeTest, Secret: p.NewSecret("c2hvcnQ=")}} },
		"secret twice":   func(c *Config) { c.Secrets = append(c.Secrets, Secret{Mode: p.ModeLive, Secret: secret(testKey)}) },
		"empty prefix":   func(c *Config) { c.Products = []Route{{Prefix: "", Handler: h}} },
		"no handler":     func(c *Config) { c.Products = []Route{{Prefix: "as-"}} },
		"duplicate":      func(c *Config) { c.Products = []Route{{Prefix: "as-", Handler: h}, {Prefix: "as-", Handler: h}} },
		"overlap":        func(c *Config) { c.Products = []Route{{Prefix: "as-", Handler: h}, {Prefix: "as-grpt-", Handler: h}} },
		"overlap before": func(c *Config) { c.Products = []Route{{Prefix: "as-grpt-", Handler: h}, {Prefix: "as", Handler: h}} },
	} {
		cfg := ok
		mut(&cfg)
		if _, err := New(cfg); !errors.Is(err, ErrInvalidConfig) {
			t.Error(name, err)
		}
	}
	if _, err := New(ok); err != nil {
		t.Fatal(err)
	}
}

// A registered prefix goes to its product (the longest registered prefix,
// when several match); everything else goes to the default handler.
func TestRegistryRouting(t *testing.T) {
	as, cm, def := &product{}, &product{}, &recorder{}
	d := newDispatcher(t, def, Route{Prefix: "cm-", Handler: cm}, Route{Prefix: "as-", Handler: as}, Route{Prefix: "b", Handler: &product{}})
	if w := serve(d, signed(testKey, event("as-grpt-"+strings.Repeat("A", 40)))); w.Code != http.StatusAccepted || len(as.got) != 1 || len(def.got) != 0 {
		t.Fatal(w.Code, as.got, def.got)
	}
	if w := serve(d, signed(testKey, event("cm-grpt-"+strings.Repeat("A", 40)))); w.Code != http.StatusAccepted || len(cm.got) != 1 {
		t.Fatal(w.Code)
	}
	unregistered := strings.Repeat("Z", 32)
	if w := serve(d, signed(testKey, event(unregistered))); w.Code != http.StatusNoContent || len(def.got) != 1 || len(as.got) != 1 || len(cm.got) != 1 {
		t.Fatal(w.Code, def.got)
	}
	// no room at all: the default handler
	if w := serve(d, signed(testKey, `{"type":"meeting.started","payload":{}}`)); w.Code != http.StatusNoContent || len(def.got) != 2 {
		t.Fatal(w.Code)
	}
	if got := d.routes; got[0].Prefix != "cm-" && got[0].Prefix != "as-" || got[2].Prefix != "b" {
		t.Fatal("routes not longest first", got)
	}
}

// The mode is the mode of the secret that verified, whatever the URL says.
func TestModeFromSecret(t *testing.T) {
	as := &product{}
	d := newDispatcher(t, &recorder{}, Route{Prefix: "as-", Handler: as})
	room := "as-grpl-" + strings.Repeat("A", 40)
	serve(d, signed(liveKey, event(room))) // the URL path says .../daily/test
	serve(d, signed(testKey, event(room)))
	if len(as.got) != 2 || as.got[0].mode != p.ModeLive || as.got[1].mode != p.ModeTest || as.got[0].room != room {
		t.Fatalf("%+v", as.got)
	}
}

// The default handler, and a product, get the original request: method,
// URL, every header and the exact body bytes.
func TestPassThroughIsByteIdentical(t *testing.T) {
	for name, room := range map[string]string{
		"unregistered name":                  strings.Repeat("q", 32),
		"declined by the registered product": "as-" + base64.RawURLEncoding.EncodeToString(bytes.Repeat([]byte{0x7d}, 22))[:29], // a random CommittedMe-style 32-char name
	} {
		t.Run(name, func(t *testing.T) {
			as, def := &product{decline: true}, &recorder{}
			d := newDispatcher(t, def, Route{Prefix: "as-", Handler: as})
			body := event(room)
			r := signed(testKey, body)
			want := r.Header.Clone()
			serve(d, r)
			if len(def.got) != 1 {
				t.Fatal("not forwarded")
			}
			g := def.got[0]
			if g.method != http.MethodPost || g.url != r.URL.String() || string(g.body) != body || fmt.Sprint(g.header) != fmt.Sprint(want) {
				t.Fatalf("%+v", g)
			}
			if strings.HasPrefix(room, "as-") && (len(as.got) != 1 || string(as.got[0].body) != body || len(room) != 32) {
				t.Fatal("the product did not see it first", room)
			}
		})
	}
}

func TestVerificationEnvelope(t *testing.T) {
	def := &recorder{}
	d := newDispatcher(t, def)
	if w := serve(d, signed(testKey, `{"test":"test"}`)); w.Code != http.StatusOK || !strings.Contains(w.Body.String(), "verified") || len(def.got) != 0 {
		t.Fatal(w.Code, w.Body.String())
	}
	r := httptest.NewRequest(http.MethodPost, "/v0/webhooks/daily", strings.NewReader(`{"test":"test"}`))
	if w := serve(d, r); w.Code != http.StatusUnauthorized {
		t.Fatal("unsigned envelope", w.Code)
	}
}

// An unverified body gets 401 and reaches no handler.
func TestUnverifiedReachesNoHandler(t *testing.T) {
	as, def := &product{}, &recorder{}
	d := newDispatcher(t, def, Route{Prefix: "as-", Handler: as})
	for _, r := range []*http.Request{
		signed(cmKey, event("as-grpt-"+strings.Repeat("A", 40))),
		signed(cmKey, event(strings.Repeat("q", 32))),
		httptest.NewRequest(http.MethodPost, "/v0/webhooks/daily", strings.NewReader(event(strings.Repeat("q", 32)))),
	} {
		if w := serve(d, r); w.Code != http.StatusUnauthorized {
			t.Fatal(w.Code)
		}
	}
	if len(as.got)+len(def.got) != 0 {
		t.Fatal("an unverified body was routed")
	}
}

type failingBody struct{}

func (failingBody) Read([]byte) (int, error) { return 0, errors.New("broken") }

func TestBodyBounds(t *testing.T) {
	def := &recorder{}
	d := newDispatcher(t, def)
	big := httptest.NewRequest(http.MethodPost, "/v0/webhooks/daily", strings.NewReader(strings.Repeat(" ", MaxBody+1)))
	if w := serve(d, big); w.Code != http.StatusRequestEntityTooLarge {
		t.Fatal(w.Code)
	}
	broken := httptest.NewRequest(http.MethodPost, "/v0/webhooks/daily", failingBody{})
	if w := serve(d, broken); w.Code != http.StatusBadRequest {
		t.Fatal(w.Code)
	}
	if len(def.got) != 0 {
		t.Fatal("routed")
	}
}

// A product that writes and then declines keeps its answer; nothing is
// forwarded (the response cannot be written twice).
func TestProductWritesThenDeclines(t *testing.T) {
	as, def := &product{writeThenDecline: true}, &recorder{}
	d := newDispatcher(t, def, Route{Prefix: "as-", Handler: as})
	if w := serve(d, signed(testKey, event("as-grpt-"+strings.Repeat("A", 40)))); w.Code != http.StatusTeapot || len(def.got) != 0 ||
		!strings.Contains(logs.all(), "declined the delivery; not forwarded") {
		t.Fatal(w.Code)
	}
}

// selfVerifying is a CommittedMe-style handler: it reads the body itself
// and verifies the signature with its own key.
type selfVerifying struct {
	recorder
	key []byte
}

func (h *selfVerifying) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	body, _ := io.ReadAll(r.Body)
	r.Body = io.NopCloser(bytes.NewReader(body))
	h.record(r, Delivery{})
	ts := r.Header.Get(daily4meetingus.WebhookTimestampHeader)
	var compact bytes.Buffer
	sig, _ := base64.StdEncoding.DecodeString(r.Header.Get(daily4meetingus.WebhookSignatureHeader))
	if jsonCompact(&compact, string(body)) != nil || !bytes.Equal(sig, daily4meetingus.SignWebhook(h.key, ts, compact.Bytes())) {
		w.WriteHeader(http.StatusUnauthorized)
		return
	}
	w.WriteHeader(http.StatusOK)
	_, _ = io.WriteString(w, "cm ok")
}

// Regression: the CommittedMe handler behind the dispatcher sees exactly
// the request it sees without it, and answers the same.
func TestCommittedMeRegression(t *testing.T) {
	body := event(strings.Repeat("c", 32))
	direct := &selfVerifying{key: testKey}
	wd := serve(direct, signed(testKey, body))
	behind := &selfVerifying{key: testKey}
	wb := serve(newDispatcher(t, behind, Route{Prefix: "as-", Handler: &product{}}), signed(testKey, body))
	a, b := direct.got[0], behind.got[0]
	if wd.Code != http.StatusOK || wb.Code != wd.Code || wb.Body.String() != wd.Body.String() ||
		a.method != b.method || a.url != b.url || !bytes.Equal(a.body, b.body) || fmt.Sprint(a.header) != fmt.Sprint(b.header) {
		t.Fatalf("direct %+v %d, behind %+v %d", a, wd.Code, b, wb.Code)
	}
}

func jsonCompact(dst *bytes.Buffer, s string) error { return json.Compact(dst, []byte(s)) }

// A ProductHandlerFunc writes through the dispatcher; the replayed request
// can be re-read (GetBody).
func TestProductHandlerFunc(t *testing.T) {
	body := event("as-grpt-" + strings.Repeat("A", 40))
	h := ProductHandlerFunc(func(w http.ResponseWriter, r *http.Request, d Delivery) bool {
		rc, err := r.GetBody()
		again, _ := io.ReadAll(rc)
		if err != nil || string(again) != body || string(d.Body) != body {
			t.Error("body not replayable")
		}
		_, _ = io.WriteString(w, "ok")
		return true
	})
	if w := serve(newDispatcher(t, &recorder{}, Route{Prefix: "as-", Handler: h}), signed(testKey, body)); w.Code != http.StatusOK || w.Body.String() != "ok" {
		t.Fatal(w.Code, w.Body.String())
	}
}
