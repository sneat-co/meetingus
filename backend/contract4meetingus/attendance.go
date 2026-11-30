package contract4meetingus

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"strings"
	"time"
)

// ConnectionInterval is one closed, attributed provider connection (one
// device session) of a room participant in one epoch: the provider's join
// and leave instants. A product settles paid time from these, never from
// client clocks.
type ConnectionInterval struct {
	Epoch     int
	UserID    string
	ContactID string
	Kind      ParticipantKind
	SessionID string    // provider session id (one device connection)
	Start     time.Time // provider join time
	End       time.Time // provider leave time
}

// OpenConnection is an attributed provider join in the current epoch for
// which stored evidence has no leave. These are private transaction facts
// for the calling product. They prove neither current presence nor grants
// of access or billable time.
type OpenConnection struct {
	Epoch          int
	UserID         string
	ContactID      string
	Kind           ParticipantKind
	SessionID      string
	JoinedAt       time.Time // provider join time
	JoinReceivedAt time.Time // when Meetingus first received the evidence
}

// MeetingAttendance is the room's connection evidence of one occurrence, as
// read by AttendanceSource.
//
//   - Entered: a room record exists for the subject (someone was admitted).
//   - Final: settle-ready on the evidence stored so far. It is NOT a promise
//     that the evidence is immutable. Every epoch of the room has been closed
//     for the settle margin plus an ingest slack (room4meetingus
//     AttendanceSettleMargin, 15 minutes, and AttendanceIngestSlack, 2
//     minutes, both fixed constants), no provider event for the room is
//     stored but unapplied (pending, unmatched or malformed), no session a
//     presence readback showed lacks its leave, and no connection is open,
//     unresolved, conflicting, overflowed, of unknown duration, unattributed,
//     unrevealed or otherwise anomalous. Only a Final attendance may settle
//     money; a non-final one may still change.
//   - After Final, late evidence may still change Intervals: a later or
//     duplicate leave report of a session moves its End (within the one-second
//     tolerance; a larger difference makes the attendance non-final again) and
//     a stored provider event can turn Final off. A session first received
//     after the epoch's ClosedAt plus AttendanceSettleMargin never becomes an
//     interval, sets LateEvidence, and changes Revision. It does not change
//     Final, except when its ingestion leaves evidence the reader cannot
//     attribute to a session: a stored anomaly (join_after_close,
//     join_unattributed, join_unrevealed); session overflow (OverflowEvents or
//     OverflowJoins, more than 256 sessions of one alias; LateEvidence may stay
//     false, as the overflowed session is not stored); or a leave with no join
//     instant (join_unknown; LateEvidence stays false, as it has no join
//     receipt). Then Final turns false and stays false (fail-safe). The
//     occurrence needs manual reconciliation, and a consumer must treat a
//     settled occurrence that reads non-final as "needs a manual check". These
//     cases need a provider or clock anomaly, or more than 256 sessions of one
//     person. Otherwise Final is read as if the late session were not stored
//     (the Revision change is what makes a consumer that settled reconcile):
//     contradictions its join wrote (a device shown connected after its slot
//     was confirmed absent) do not count, those of on-time sessions and of
//     presence readbacks do. A session first received
//     before that cutoff goes through every completeness check, a missing
//     leave included. Every change of the output moves Revision, so a
//     consumer that settled on a Revision compares it on its next read and
//     reconciles when it differs (Commitius answers a later, different figure
//     with usage_reconciliation_required). The port keeps no snapshot: that
//     would be new storage.
//   - Known limitation: a session a presence readback showed but whose
//     webhooks never arrived, and which a later readback replaced, is not
//     counted. Only the latest readback of an alias is stored, so such a
//     session leaves no trace once its credential retires.
//   - Retention: the provider inbox must not delete the blocking rows
//     (blocksRoom) of a room whose occurrence is not yet settled, or the
//     room would read Final without the event.
//   - Revision is a change token, a 64-bit hash (never negative) over every
//     input term, never an ordered counter: it differs whenever any input of
//     the output changed (a gate write, an event delivery of any session including a
//     later leave, an overflowed event, a presence readback, a blocking
//     provider event appearing or clearing, the settle margin or the slack
//     elapsing, a late session, the service's provider scope and the
//     resulting open-connections observation). Compare it for inequality; do not order it. It
//     also differs when the service's provider scope or mode changes, on a
//     settled closed room whose Intervals and Final are the same. A provider
//     event that is stored but not yet applied can only turn Final off.
//   - Known limitation: attribution compares an admission's creation with a
//     session's join receipt, not with its join instant, so a delayed viewer
//     webhook received after a speaker admission was created, beyond the token
//     skew, can read as that speaker. Within the skew (a single admission
//     created 1 ms to 5 s after the join receipt) the session is ambiguous: no
//     interval is produced and Final is false, even with one candidate. That is
//     a deliberate fail-safe; beyond the skew the admission cannot have
//     admitted the session, and the stored evidence is an evidence fault.
//     Commitius fixes one kind per user, so it is not a CommittedMe case.
//   - Intervals: the closed, attributed connections only, sorted by (Epoch,
//     Start, SessionID). A connection no credential explains, or whose
//     credential was never revealed, is never an interval. Present (partial)
//     even when not Final. Intervals are unclipped (an End may lie after the
//     close or the occurrence's end) and may overlap, also within one user
//     (two devices); the product clips and merges them.
//   - OpenConnectionsKnown: the current open epoch's stored evidence supports
//     an enumeration of attributed joins with no observed leave. False means
//     unknown and OpenConnections is empty. True with an empty list means no
//     such join was recorded; it does not establish nobody is connected.
//   - OpenConnections: separate from Intervals, sorted by SessionID. Read
//     fresh observations in the caller's transaction. Optional: a consumer
//     that settles on Intervals and Final alone may ignore it.
//
// Call Attendance before any write in the transaction (a datastore may
// reject a read after a write). Read cost per call: the room, every epoch gate
// (at most 8), per gate one provider locator and one blocking-event query,
// one connections document per participant of each gate (up to 800) and, per
// distinct slot with an attributed session, one credential-log query and one
// admission read per credential, all sequential: a few reads for a 1:1 call,
// several hundred for a full gate. The tests run on an in-memory database,
// which cannot show how Firestore fences an empty blocking-event query (a
// document inserted into the range of a query that returned no rows); that
// fencing by the product's transaction is unverified.
type MeetingAttendance struct {
	Subject
	Entered bool // a room record exists for the subject
	Final   bool // complete evidence: see above
	// LateEvidence: a session was first reported after the close plus the
	// settle margin and was left out of Intervals. It does not change Final,
	// except for the fail-safe cases listed above (a stored anomaly, session
	// overflow, a leave with no join instant): those turn Final false, and an
	// overflowed or join-less late session leaves LateEvidence false.
	LateEvidence bool
	Revision     int64                // change token: differs whenever the evidence changed (do not order)
	Intervals    []ConnectionInterval // closed, attributed connections only, sorted

	OpenConnectionsKnown bool
	OpenConnections      []OpenConnection
}

// ErrInvalidAttendance: a MeetingAttendance that breaks its own invariants.
var ErrInvalidAttendance = errors.New("meetingus: invalid attendance")

// ErrAttendanceEvidence marks an error of AttendanceSource.Attendance caused
// by stored evidence that is permanently inconsistent (a record that breaks
// an invariant, a mismatched identity, an unattributable kind). Retrying
// never helps: the product should route the occurrence to a manual
// disposition. Any other error (a failed read, for instance) is transient.
var ErrAttendanceEvidence = errors.New("meetingus: attendance evidence is inconsistent")

func invalidAttendance(format string, args ...any) error {
	return fmt.Errorf("%w: %s", ErrInvalidAttendance, fmt.Sprintf(format, args...))
}

// Validate checks the self-contained invariants: Final and intervals need
// Entered, Revision is not negative, and every interval has an epoch (>= 1),
// a user, a session, a known kind, a start and an end not before it, in
// (Epoch, Start, SessionID) order without repeats. Open evidence is only
// available for an entered, non-final room and must name a single epoch.
func (a MeetingAttendance) Validate() error {
	if !a.Entered && (a.Final || len(a.Intervals) > 0) {
		return invalidAttendance("final or intervals without a room")
	}
	if a.Revision < 0 {
		return invalidAttendance("negative revision")
	}
	for i, iv := range a.Intervals {
		switch {
		case iv.Epoch < 1:
			return invalidAttendance("interval %d: epoch", i)
		case iv.UserID == "" || iv.SessionID == "":
			return invalidAttendance("interval %d: user or session missing", i)
		case iv.Kind.Validate() != nil:
			return invalidAttendance("interval %d: kind", i)
		case iv.Start.IsZero() || iv.End.Before(iv.Start):
			return invalidAttendance("interval %d: times", i)
		}
		if i > 0 && CompareIntervals(a.Intervals[i-1], iv) >= 0 {
			return invalidAttendance("interval %d: order", i)
		}
	}
	if (a.OpenConnectionsKnown && (!a.Entered || a.Final)) || (!a.OpenConnectionsKnown && len(a.OpenConnections) != 0) {
		return invalidAttendance("open connection evidence is inconsistent")
	}
	seen := make(map[sessionKey]struct{}, len(a.Intervals)+len(a.OpenConnections))
	for _, iv := range a.Intervals {
		if _, dup := seen[sessionKey{iv.Epoch, iv.SessionID}]; dup {
			return invalidAttendance("session %q repeated in epoch %d", iv.SessionID, iv.Epoch)
		}
		seen[sessionKey{iv.Epoch, iv.SessionID}] = struct{}{}
	}
	for i, cn := range a.OpenConnections {
		if _, dup := seen[sessionKey{cn.Epoch, cn.SessionID}]; dup {
			return invalidAttendance("open connection %d: session repeated", i)
		}
		seen[sessionKey{cn.Epoch, cn.SessionID}] = struct{}{}
		switch {
		case cn.Epoch < 1 || cn.Epoch != a.OpenConnections[0].Epoch:
			return invalidAttendance("open connection %d: epoch", i)
		case cn.UserID == "" || cn.SessionID == "" || cn.Kind.Validate() != nil:
			return invalidAttendance("open connection %d: user, session or kind", i)
		case cn.JoinedAt.IsZero() || cn.JoinReceivedAt.IsZero():
			return invalidAttendance("open connection %d: times", i)
		case i > 0 && a.OpenConnections[i-1].SessionID >= cn.SessionID:
			return invalidAttendance("open connection %d: order", i)
		}
	}
	return nil
}

type sessionKey struct {
	epoch   int
	session string
}

// CompareIntervals orders intervals by (Epoch, Start, SessionID), the order
// of MeetingAttendance.Intervals (for slices.SortFunc).
func CompareIntervals(a, b ConnectionInterval) int {
	if a.Epoch != b.Epoch {
		return cmp.Compare(a.Epoch, b.Epoch)
	}
	if c := a.Start.Compare(b.Start); c != 0 {
		return c
	}
	return strings.Compare(a.SessionID, b.SessionID)
}

// AttendanceSource is the room's READ-ONLY attendance port (implemented by
// room4meetingus.Service). A product (for example CommittedMe paid-minute
// settlement) reads it through its own transaction: it performs every read
// through tx and writes nothing, so the product's transaction fences the
// evidence it settles on. A returned error grants nothing; an unbound
// product or a malformed subject is an error.
type AttendanceSource interface {
	Attendance(ctx context.Context, tx ReadTx, s Subject) (MeetingAttendance, error)
}
