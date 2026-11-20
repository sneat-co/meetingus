package meetingusext

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"path"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/dal-go/dalgo/adapters/dalgo2memory"
	"github.com/sneat-co/sneat-go-core/facade"

	c "github.com/sneat-co/meetingus/backend/contract4meetingus"
	"github.com/sneat-co/meetingus/backend/contract4meetingus/roomtest"
	"github.com/sneat-co/meetingus/backend/daily4meetingus"
	"github.com/sneat-co/meetingus/backend/dispatch4meetingus"
	"github.com/sneat-co/meetingus/backend/internal/dailyfake"
	p "github.com/sneat-co/meetingus/backend/provider4meetingus"
	"github.com/sneat-co/meetingus/backend/room4meetingus"
)

type cmRecorder struct {
	method, url string
	header      http.Header
	body        []byte
	calls       int
}

func (h *cmRecorder) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	h.calls++
	h.method, h.url, h.header = r.Method, r.URL.String(), r.Header.Clone()
	h.body, _ = io.ReadAll(r.Body)
	w.WriteHeader(http.StatusOK)
}

// The room module's DailyRoute behind the shared dispatcher: a meetingus
// room's event reaches the feed; a random CommittedMe-style name that
// happens to start with the prefix, and an unknown name, reach the default
// (CommittedMe) handler byte-identical.
func TestDailyRouteBehindDispatcher(t *testing.T) {
	now := func() time.Time { return time.Unix(1800003600, 0).UTC() }
	key := []byte("fixture-hook-key-0123456789abcdef")
	fake := dailyfake.New(now, dailyfake.WithWebhooks(key))
	transport, err := daily4meetingus.New(daily4meetingus.Config{Mode: p.ModeTest, RoomHost: "fake.daily.test",
		APIKey: p.NewSecret(fake.APIKey()), HTTPClient: fake.Client(), Now: now})
	if err != nil {
		t.Fatal(err)
	}
	secret := p.NewSecret(base64.StdEncoding.EncodeToString(key))
	verifier, _ := daily4meetingus.NewWebhookVerifier([]daily4meetingus.WebhookSecret{{Account: "acct1", Secret: secret}}, time.Minute)
	loc := room4meetingus.Location{Product: "commitius", SpaceID: "space1", MeetingID: "meeting1"}
	ctx := facade.WithSneatDB(t.Context(), dalgo2memory.New(dalgo2memory.FirestoreProfile()))
	m, err := NewRoomModule(room4meetingus.WithClock(now), room4meetingus.WithTransport("acct1", p.ModeTest, transport),
		room4meetingus.WithAliasKey(p.NewSecret("0123456789abcdef0123456789abcdef")), room4meetingus.WithIntentRecovery(recovery{}),
		room4meetingus.WithProduct(room4meetingus.ProductBinding{Product: loc.Product, Meetings: factory{},
			Authority: roomtest.NewAuthority(c.EntryDecision{Allowed: true, DecisionID: "decision1", ValidUntil: now().Add(time.Minute),
				SpaceID: loc.SpaceID, ContactID: "contact1", Kind: c.KindMember, MaxDevices: 1}),
			Schedule: roomtest.NewSchedule(c.Schedule{MeetingID: loc.MeetingID, OccurrenceRevision: "rev1", Kind: c.SessionGroup, SeriesID: "series1",
				OpensAt: now().Add(-5 * time.Minute), StartsAt: now(), EndsAt: now().Add(20 * time.Minute)})}),
		room4meetingus.WithProviderFeed(room4meetingus.ProviderFeed{Verifier: verifier, Parser: daily4meetingus.WebhookParser{}, Retry: &moduleFeedRetry{}}))
	if err != nil {
		t.Fatal(err)
	}
	if m.DailyRoute == nil || m.DailyRoute.Prefix != p.DefaultRoomNamePrefix {
		t.Fatal("no daily route", m.DailyRoute)
	}
	cm := &cmRecorder{}
	d, err := dispatch4meetingus.New(dispatch4meetingus.Config{Now: now, Default: cm, Products: []dispatch4meetingus.Route{*m.DailyRoute},
		Secrets: []dispatch4meetingus.Secret{{Mode: p.ModeTest, Secret: secret}}})
	if err != nil {
		t.Fatal(err)
	}
	admitted, err := m.Room.Enter(ctx, room4meetingus.EnterRequest{Location: loc, UserID: "member1", RequestID: "room-request-001", Role: c.RoleParticipant})
	if err != nil || admitted.Outcome != room4meetingus.OutcomeAdmitted || !strings.HasPrefix(path.Base(admitted.RoomURL), "as-grpt-") {
		t.Fatal(admitted.Outcome, admitted.RoomURL, err)
	}
	if _, err := fake.Join(path.Base(admitted.RoomURL), admitted.Credential.Reveal()); err != nil {
		t.Fatal(err)
	}
	ev := fake.TakeWebhooks()[0]
	deliver := func(body []byte, header http.Header) *httptest.ResponseRecorder {
		r := httptest.NewRequest(http.MethodPost, "/v0/webhooks/daily", bytes.NewReader(body)).WithContext(ctx)
		r.Header = header
		w := httptest.NewRecorder()
		d.ServeHTTP(w, r)
		return w
	}
	if w := deliver(ev.Body, ev.Header); w.Code != http.StatusOK || w.Body.String() != `{"result":"accepted"}` || cm.calls != 0 {
		t.Fatal("meetingus event:", w.Code, w.Body.String(), cm.calls)
	}
	sign := func(body string) http.Header {
		ts := strconv.FormatInt(now().UnixMilli(), 10)
		var compact bytes.Buffer
		_ = json.Compact(&compact, []byte(body))
		h := http.Header{}
		h.Set(daily4meetingus.WebhookTimestampHeader, ts)
		h.Set(daily4meetingus.WebhookSignatureHeader, base64.StdEncoding.EncodeToString(daily4meetingus.SignWebhook(key, ts, compact.Bytes())))
		h.Set("X-Extra", "kept")
		return h
	}
	for _, room := range []string{"as-" + base64.RawURLEncoding.EncodeToString(bytes.Repeat([]byte{0xa7}, 22))[:29], strings.Repeat("Q", 32)} {
		body := `{"id": "cm-1", "type": "participant.joined",  "payload": {"room": "` + room + `", "user_id": "x"}}`
		h := sign(body)
		before := cm.calls
		if w := deliver([]byte(body), h); w.Code != http.StatusOK || cm.calls != before+1 || string(cm.body) != body ||
			cm.method != http.MethodPost || cm.header.Get(daily4meetingus.WebhookSignatureHeader) != h.Get(daily4meetingus.WebhookSignatureHeader) || cm.header.Get("X-Extra") != "kept" {
			t.Fatal(room, w.Code, cm.calls, string(cm.body))
		}
	}
}
