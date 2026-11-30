package provider4meetingus

// StreamEventKind is what a provider's live-stream event reports.
type StreamEventKind string

const (
	StreamEventStarted StreamEventKind = "started"
	StreamEventUpdated StreamEventKind = "updated"
	StreamEventEnded   StreamEventKind = "ended"
	StreamEventWarning StreamEventKind = "warning"
	StreamEventError   StreamEventKind = "error"
)

// StreamEvent is one provider live-stream event, reduced to what a product
// may store or relay: no destination URL, key or provider text.
type StreamEvent struct {
	Kind StreamEventKind
	// Room is the event's room name when it is a valid one, else "".
	Room string
	// Orientation is the instance the event names: landscape or portrait
	// when the event carries a known instance id of Room. "" means UNKNOWN
	// (no instance id, or another instance), never landscape: do not
	// attribute such an event to either feed. (daily-js client events carry
	// instanceId; the webhook payload shape is not yet captured.)
	Orientation StreamOrientation
	// Destinations is how many destinations a warning names (the provider
	// reduces each to scheme://host, so they cannot be told apart or matched
	// to a StreamStart destination index); 0 when it names none.
	Destinations int
	// Err is the typed problem of a warning or error event (KindBadStreamKey,
	// KindDestinationDropped, KindStreamUpdateRejected, KindStreamFailed);
	// nil for started, updated and ended.
	Err error
}
