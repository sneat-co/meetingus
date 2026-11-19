package daily4meetingus

import (
	"encoding/json"
	"strings"

	p "github.com/sneat-co/meetingus/backend/provider4meetingus"
)

// ClassifyStreamEvent reads an AUTHENTICATED webhook body (verify it with
// WebhookVerifier first) and reports a live-stream problem as a typed error:
//
//   - streaming.error with Daily's refused-publish signature
//     ("'publish' cmd failed"): KindBadStreamKey. PROVISIONAL: Daily documents
//     no distinct bad-key code, and an ingest that is down may give the same
//     text, so callers should word it as "the destination refused the stream
//     (check the key)", not "your key is wrong";
//   - any other streaming.error: KindStreamFailed (op stream_event.error);
//   - streaming.warning that is a refused change ("cannot remove", "layout",
//     "update"; Daily's documented example names endpoints too):
//     KindStreamUpdateRejected;
//   - any other streaming.warning naming a destination: KindDestinationDropped;
//   - any other streaming.warning: KindStreamFailed (op stream_event.warning).
//
// Other types and unreadable bodies are a nil error. room is the event's room
// name when it is a valid room name, else "". The error carries no provider
// text: Daily reduces RTMP URLs in events to scheme://host, and even that is
// not kept.
func ClassifyStreamEvent(body []byte) (room string, err error) {
	ev, ok := ParseStreamEvent(body)
	if !ok || ev.Err == nil {
		return "", nil
	}
	return ev.Room, ev.Err
}

// streamEventKinds maps Daily's streaming webhook types (Daily's webhook
// documentation; only streaming.error and streaming.warning have been seen
// in a rehearsal) to the port's kinds.
var streamEventKinds = map[string]p.StreamEventKind{
	"streaming.started": p.StreamEventStarted,
	"streaming.updated": p.StreamEventUpdated,
	"streaming.ended":   p.StreamEventEnded,
	"streaming.warning": p.StreamEventWarning,
	"streaming.error":   p.StreamEventError,
}

// ParseStreamEvent reads an AUTHENTICATED webhook body (verify it with
// WebhookVerifier first) into a p.StreamEvent; ok is false for any other
// event type or an unreadable body. Err is set for warning and error events
// as ClassifyStreamEvent describes. Orientation comes from the payload's
// instance id compared with the room's two fixed instance ids
// (`instance_id`, or `instanceId`; PROVISIONAL: Daily's webhook payload has
// not been captured with an instance id, so an event without one has no
// Orientation). Destinations counts `details.endpoints` of a warning.
func ParseStreamEvent(body []byte) (ev p.StreamEvent, ok bool) {
	var raw struct {
		Type    string `json:"type"`
		Payload struct {
			Room       string `json:"room_name"`
			Instance   string `json:"instance_id"`
			InstanceJS string `json:"instanceId"`
			Error      string `json:"error_message"`
			Warning    string `json:"warning_message"`
			Details    struct {
				Endpoints []string `json:"endpoints"`
			} `json:"details"`
		} `json:"payload"`
	}
	if json.Unmarshal(body, &raw) != nil {
		return ev, false
	}
	if ev.Kind, ok = streamEventKinds[raw.Type]; !ok {
		return ev, false
	}
	if p.ValidRoomName(raw.Payload.Room) {
		ev.Room = raw.Payload.Room
		id := raw.Payload.Instance
		if id == "" {
			id = raw.Payload.InstanceJS
		}
		switch id {
		case streamInstanceID(ev.Room):
			ev.Orientation = p.StreamLandscape
		case portraitInstanceID(ev.Room):
			ev.Orientation = p.StreamPortrait
		}
	}
	switch ev.Kind {
	case p.StreamEventError:
		const op = "stream_event.error"
		ev.Err = p.NewError(p.KindStreamFailed, op, 0)
		if strings.Contains(raw.Payload.Error, "'publish' cmd failed") {
			ev.Err = p.NewError(p.KindBadStreamKey, op, 0)
		}
	case p.StreamEventWarning:
		const op = "stream_event.warning"
		ev.Destinations = len(raw.Payload.Details.Endpoints)
		msg := strings.ToLower(raw.Payload.Warning)
		switch {
		case strings.Contains(msg, "cannot remove") || strings.Contains(msg, "layout") || strings.Contains(msg, "update"):
			ev.Err = p.NewError(p.KindStreamUpdateRejected, op, 0)
		case ev.Destinations > 0:
			ev.Err = p.NewError(p.KindDestinationDropped, op, 0)
		default:
			ev.Err = p.NewError(p.KindStreamFailed, op, 0)
		}
	}
	return ev, true
}
