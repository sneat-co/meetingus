package room4meetingus

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/dal-go/dalgo/dal"
	"github.com/dal-go/record"

	c "github.com/sneat-co/meetingus/backend/contract4meetingus"
)

var _ c.AttendanceSource = (*Service)(nil)

// evidenceFault is a permanent evidence error: it matches errStorage and
// c.ErrAttendanceEvidence, so a product can tell it from a transient fault.
func evidenceFault(format string, args ...any) error {
	return fmt.Errorf("%w: %w: %s", errStorage, c.ErrAttendanceEvidence, fmt.Sprintf(format, args...))
}

// Attendance implements c.AttendanceSource: the room's connection evidence
// of the subject, read only through tx (nothing is written). Call it before
// any write of the transaction. It reads the room record, every epoch gate
// 1..CurrentEpoch (at most MaxEpochs), its provider locator, its blocking
// provider-inbox check, the connections document of every participant alias
// of each gate (the gate caps participants at MaxGateEntries) and, per
// attributed session, the credentials of its slot and their admissions.
// Mismatched identity (room, gate, locator, connections, credential and
// admission against the participant), an invalid stored record, duplicate
// session evidence within an epoch or an unattributable kind is a permanent
// evidence fault (errors.Is c.ErrAttendanceEvidence); a failed read is
// returned as it is.
//
// An unbound product or a malformed subject is ErrInvalidRequest. No room
// record: Entered and Final false, no intervals. Final means settle-ready on
// the evidence so far, not immutable: it needs every epoch closed for
// AttendanceSettleMargin plus AttendanceIngestSlack, no blocking provider
// event, no shown session without a leave and complete evidence (see
// complete and finalGate). A session first received after the close plus the
// settle margin is late (Final waits a further slack for such events to be stored): it is never an interval, it sets LateEvidence
// and it moves Revision, but it never changes Final (a consumer that settled
// would otherwise see attendance_pending instead of reconciling); a session
// received before that cutoff goes through every completeness check. Evidence stored after Final (a later leave report
// of a session, a duplicate, a new epoch) may still change intervals; every
// such change moves Revision, so the consumer compares Revision and
// reconciles. Intervals are the closed, attributed sessions of revealed
// admissions, each with the kind of its own admission (unattributed,
// unrevealed and late ones never count), sorted by c.CompareIntervals. Open
// evidence uses only the current epoch and never adds an interval or infers
// a leave. Revision sums the gates' Seq and, over every connections
// document, its sessions' Joins+Leaves, its OverflowEvents and the instant
// (ms) of its latest presence readback; it adds one when the settle margin
// has elapsed, one when the slack has, blockedRevision per gate with a
// blocking inbox event, scopeRevision when the service's provider account or
// mode is not the current epoch's and openKnownRevision when the open list is
// known, so the same records read through another configuration differ.
// A late session (see below) counts in the sums like any other and so moves it. Every input of the output moves it, but it is a
// change token to compare for inequality, not a counter to order.
func (s *Service) Attendance(ctx context.Context, tx c.ReadTx, sub c.Subject) (c.MeetingAttendance, error) {
	loc := subjectLocation(sub)
	if err := s.bound(loc); err != nil {
		return c.MeetingAttendance{}, err
	}
	out := c.MeetingAttendance{Subject: sub}
	room := &RoomRecord{}
	roomRec := record.NewRecordWithData(RoomKey(loc), room)
	if err := tx.GetMulti(ctx, []record.Record{roomRec}); err != nil {
		return c.MeetingAttendance{}, err
	}
	if !roomRec.Exists() {
		return out, nil
	}
	if room.CurrentEpoch < 1 || room.CurrentEpoch > MaxEpochs {
		return c.MeetingAttendance{}, evidenceFault("room epoch %d", room.CurrentEpoch)
	}
	if room.Product != string(loc.Product) || room.SpaceID != string(loc.SpaceID) || room.MeetingID != loc.MeetingID {
		return c.MeetingAttendance{}, evidenceFault("room subject")
	}
	gates := make([]*GateRecord, room.CurrentEpoch)
	gateRecs := make([]record.Record, room.CurrentEpoch)
	for i := range gates {
		gates[i] = &GateRecord{}
		gateRecs[i] = record.NewRecordWithData(EpochKey(loc, i+1), gates[i])
	}
	if err := tx.GetMulti(ctx, gateRecs); err != nil {
		return c.MeetingAttendance{}, err
	}
	type aliasDoc struct {
		epoch int
		pe    ParticipantEntry
		doc   *ConnectionsRecord
		rec   record.Record
	}
	var docs []aliasDoc
	var evidenceRecs []record.Record
	type epochEvidence struct {
		locator        LocatorRecord
		locatorRec     record.Record
		sessions       map[string]struct{}
		pendingMarkers map[string][]ConnectionEntry
		cutoff         time.Time // evidence first received after it is late
		aliasDocs      map[string]*ConnectionsRecord
	}
	evidence := make([]epochEvidence, len(gates))
	now := s.now()
	final := true
	for i, g := range gates {
		if !gateRecs[i].Exists() || g.Epoch != i+1 || g.Product != room.Product || g.SpaceID != room.SpaceID || g.MeetingID != room.MeetingID {
			return c.MeetingAttendance{}, evidenceFault("gate of epoch %d", i+1)
		}
		if err := g.validateLifecycle(); err != nil {
			return c.MeetingAttendance{}, evidenceFault("gate of epoch %d: %v", i+1, err)
		}
		epoch := &evidence[i]
		// The locator binds the subject and epoch to the provider scope that
		// created them, which may differ from the current configuration.
		epoch.locatorRec = record.NewRecordWithData(LocatorKey(g.Account, g.Mode, g.RoomName), &epoch.locator)
		evidenceRecs = append(evidenceRecs, epoch.locatorRec)
		epoch.sessions = make(map[string]struct{})
		epoch.pendingMarkers = make(map[string][]ConnectionEntry)
		epoch.aliasDocs = make(map[string]*ConnectionsRecord)
		for _, marker := range g.Connections {
			if !marker.Unresolved {
				epoch.pendingMarkers[marker.Alias] = append(epoch.pendingMarkers[marker.Alias], marker)
			}
		}
		out.Revision += int64(g.Seq)
		gateFinal := finalGate(g)
		if g.closedAtSet() {
			epoch.cutoff = g.ClosedAt.Add(AttendanceSettleMargin)
			if !now.Before(epoch.cutoff) {
				out.Revision++
			}
			if !now.Before(epoch.cutoff.Add(AttendanceIngestSlack)) {
				out.Revision++
			} else {
				gateFinal = false
			}
		}
		final = final && gateFinal
		blocked, err := blockingInbox(ctx, tx, g.RoomName)
		if err != nil {
			return c.MeetingAttendance{}, err
		}
		if blocked {
			final = false
			out.Revision += blockedRevision
		}
		for _, pe := range g.Participants {
			d := aliasDoc{epoch: i + 1, pe: pe, doc: &ConnectionsRecord{}}
			d.rec = record.NewRecordWithData(ConnectionsKey(loc, i+1, pe.Alias), d.doc)
			docs, evidenceRecs = append(docs, d), append(evidenceRecs, d.rec)
		}
	}
	if err := tx.GetMulti(ctx, evidenceRecs); err != nil {
		return c.MeetingAttendance{}, err
	}
	for i, g := range gates {
		epoch := &evidence[i]
		lr := &epoch.locator
		if !epoch.locatorRec.Exists() || lr.Account != g.Account || lr.Mode != g.Mode || lr.RoomName != g.RoomName ||
			lr.Epoch != g.Epoch || lr.Product != g.Product || lr.SpaceID != g.SpaceID || lr.MeetingID != g.MeetingID {
			return c.MeetingAttendance{}, evidenceFault("provider locator of epoch %d", i+1)
		}
	}
	current := gates[len(gates)-1]
	inScope := current.Account == s.cf.account && current.Mode == string(s.cf.mode)
	if !inScope { // the same records read through another provider scope are another observation
		out.Revision += scopeRevision
	}
	openKnown := current.State == GateOpen && current.ClosingAt == nil && current.ClosedAt == nil && inScope &&
		!current.HasUnresolvedConnections() && len(current.LiveSuperseded) == 0 && len(current.Ejections) == 0
	kinds := &kindResolver{ctx: ctx, tx: tx, loc: loc, slots: map[slotKey]slotCredentials{}, adms: map[string]*AdmissionRecord{}}
	var open []c.OpenConnection
	for _, d := range docs {
		if !d.rec.Exists() { // any stored marker for this alias remains pending
			continue
		}
		if d.doc.Epoch != d.epoch || d.doc.Alias != d.pe.Alias {
			return c.MeetingAttendance{}, evidenceFault("connections of epoch %d", d.epoch)
		}
		epoch := &evidence[d.epoch-1]
		epoch.aliasDocs[d.pe.Alias] = d.doc
		if err := d.doc.validateSessions(); err != nil {
			return c.MeetingAttendance{}, evidenceFault("connections of epoch %d: %v", d.epoch, err)
		}
		view, late := d.doc.withoutLate(epoch.cutoff)
		out.LateEvidence = out.LateEvidence || late
		final = final && view.complete()
		if markers := epoch.pendingMarkers[d.pe.Alias]; len(markers) != 0 && d.doc.matchesAttendanceMarkers(markers) {
			delete(epoch.pendingMarkers, d.pe.Alias)
		}
		kindOf := func(sf SessionFact) (c.ParticipantKind, bool, error) {
			if d.pe.Pending {
				return "", false, nil
			}
			return kinds.kindOf(d.epoch, gates[d.epoch-1], d.pe, sf)
		}
		if openKnown && d.epoch == current.Epoch {
			var err error
			if open, openKnown, err = view.appendOpenConnections(open, d.pe, kindOf); err != nil {
				return c.MeetingAttendance{}, err
			}
		}
		out.Revision += int64(d.doc.OverflowEvents)
		if d.doc.Readback != nil {
			out.Revision += d.doc.Readback.At.UnixMilli()
		}
		for _, sf := range d.doc.Sessions {
			if _, duplicate := epoch.sessions[sf.SessionID]; duplicate {
				return c.MeetingAttendance{}, evidenceFault("duplicate session in epoch %d", d.epoch)
			}
			epoch.sessions[sf.SessionID] = struct{}{}
			out.Revision += int64(sf.Joins + sf.Leaves)
		}
		for _, sf := range view.Sessions {
			if !sf.attended() || sf.LeaveAt == nil {
				continue
			}
			kind, revealed, err := kindOf(sf)
			if err != nil {
				return c.MeetingAttendance{}, err
			}
			if !revealed { // an unrevealed admission never yields an interval
				final = false
				continue
			}
			out.Intervals = append(out.Intervals, c.ConnectionInterval{Epoch: d.epoch, UserID: d.pe.UserID,
				ContactID: d.pe.ContactID, Kind: kind, SessionID: sf.SessionID,
				Start: *sf.JoinAt, End: *sf.LeaveAt})
		}
		if d.pe.Pending && len(view.Sessions) != 0 {
			final = false
		}
	}
	for i, g := range gates {
		epoch := &evidence[i]
		final = final && len(epoch.pendingMarkers) == 0
		for _, sh := range g.Shown { // a session a readback showed needs its leave
			if d := epoch.aliasDocs[sh.Alias]; d == nil || !d.leftSession(sh.SessionID) {
				final = false
			}
		}
	}
	slices.SortFunc(out.Intervals, c.CompareIntervals)
	out.Entered, out.Final = true, final
	if openKnown && len(evidence[current.Epoch-1].pendingMarkers) == 0 {
		slices.SortFunc(open, func(a, b c.OpenConnection) int { return strings.Compare(a.SessionID, b.SessionID) })
		out.OpenConnectionsKnown, out.OpenConnections = true, open
		out.Revision += openKnownRevision
	}
	if err := out.Validate(); err != nil { // stored evidence that breaks the port's invariants
		return c.MeetingAttendance{}, fmt.Errorf("%w: %w", errStorage, errors.Join(c.ErrAttendanceEvidence, err))
	}
	return out, nil
}

// scopeRevision and openKnownRevision are what the current epoch adds to
// Revision when the service's provider scope differs from the gate's, and
// when the open-connection list is known: observations of the same stored
// records through another service configuration differ and so move it. Far
// above every counter, like blockedRevision.
const (
	scopeRevision     = int64(1) << 52
	openKnownRevision = int64(1) << 53
)

// blockedRevision is what a gate with a blocking provider event adds to
// Revision: far above every counter, so an event that appears or is applied
// (which also raises the counters by at least one) never nets to no change.
const blockedRevision = int64(1) << 50

// blockingInbox reports a provider event stored for the room that keeps its
// facts incomplete (received, unmatched or malformed: see feed4meetingus).
func blockingInbox(ctx context.Context, tx dal.ReadTransaction, roomName string) (bool, error) {
	type blocker struct {
		BlocksRoom string `json:"blocksRoom" firestore:"blocksRoom"`
	}
	q := dal.From(dal.NewCollectionRef(ProviderInboxCollection, "", ExtKey())).NewQuery().
		WhereField("blocksRoom", dal.Equal, roomName).Limit(1).
		SelectIntoRecord(func() record.Record {
			return record.NewRecordWithData(record.NewKeyWithParentAndID(ExtKey(), ProviderInboxCollection, ""), &blocker{})
		})
	reader, err := tx.ExecuteQueryToRecordsReader(ctx, q)
	if err != nil {
		return false, err
	}
	defer func() { _ = reader.Close() }()
	if _, err = reader.Next(); errors.Is(err, dal.ErrNoMoreRecords) {
		return false, nil
	} else if err != nil {
		return false, err
	}
	return true, nil
}

// matchesAttendanceMarkers checks that each stored resolved marker describes
// a distinct connection the writer would derive from this alias's facts.
func (d ConnectionsRecord) matchesAttendanceMarkers(stored []ConnectionEntry) bool {
	derived := d.Markers()
	for _, marker := range stored {
		i := slices.IndexFunc(derived, func(candidate ConnectionEntry) bool { return sameMarker(marker, candidate) })
		if i < 0 {
			return false
		}
		derived = slices.Delete(derived, i, i+1)
	}
	return true
}

// appendOpenConnections extends the current epoch's observation list.
// Gaps includes readback-confirmed absence without a leave. A supersession
// may also cover an open session before any newer receipt proves a
// contradiction, so check the stored window directly. kindOf gives a
// session's own kind; an unrevealed admission makes the list unknown.
func (d ConnectionsRecord) appendOpenConnections(open []c.OpenConnection, pe ParticipantEntry,
	kindOf func(SessionFact) (c.ParticipantKind, bool, error)) ([]c.OpenConnection, bool, error) {
	if len(d.Gaps()) != 0 || len(d.OverflowJoins) != 0 {
		return nil, false, nil
	}
	for _, fact := range d.Sessions {
		if fact.Unattributed {
			return nil, false, nil
		}
		if !fact.Open() {
			continue
		}
		if pe.UserID == "" || fact.SessionID == "" || fact.JoinAt.IsZero() ||
			fact.JoinReceivedAt == nil || fact.JoinReceivedAt.IsZero() ||
			fact.Leaves != 0 || fact.LeaveAtMin != nil || fact.LeaveReceivedAt != nil ||
			slices.ContainsFunc(d.Supersessions, func(sp Supersession) bool {
				return sp.applies(fact.Slot) && !fact.JoinAt.After(sp.Through)
			}) {
			return nil, false, nil
		}
		kind, revealed, err := kindOf(fact)
		if err != nil {
			return nil, false, err
		}
		if !revealed {
			return nil, false, nil
		}
		open = append(open, c.OpenConnection{
			Epoch: d.Epoch, UserID: pe.UserID, ContactID: pe.ContactID, Kind: kind, SessionID: fact.SessionID,
			JoinedAt: *fact.JoinAt, JoinReceivedAt: *fact.JoinReceivedAt,
		})
	}
	return open, true, nil
}

// withoutLate returns the document without its late sessions (first join
// receipt after cutoff), and whether there were any. A zero cutoff (an epoch
// not closed) has none.
func (d ConnectionsRecord) withoutLate(cutoff time.Time) (ConnectionsRecord, bool) {
	if cutoff.IsZero() {
		return d, false
	}
	late := func(s SessionFact) bool { return s.JoinReceivedAt != nil && s.JoinReceivedAt.After(cutoff) }
	if !slices.ContainsFunc(d.Sessions, late) {
		return d, false
	}
	d.Sessions = slices.DeleteFunc(slices.Clone(d.Sessions), late)
	return d, true
}

// validateLifecycle checks the gate's stored lifecycle: a known state and
// consistent closing and closed instants. A closed-looking record with the
// wrong state or a missing or zero ClosedAt is not an error but never final
// (see finalGate).
func (g *GateRecord) validateLifecycle() error {
	switch g.State {
	case GateOpen, GateClosing, GateClosed:
	default:
		return fmt.Errorf("state %q", g.State)
	}
	if g.ClosingAt != nil && g.ClosedAt != nil && g.ClosedAt.Before(*g.ClosingAt) {
		return errors.New("closed before closing")
	}
	return nil
}

// validateSessions checks the invariants every session fact the writer
// produces keeps; a record that breaks one is partial or tampered with and
// is never settlement evidence. A leave-only delivery (a leave without a
// recorded join) stays valid.
func (d ConnectionsRecord) validateSessions() error {
	if d.OverflowEvents < 0 {
		return errors.New("negative overflow count")
	}
	for _, s := range d.Sessions {
		switch {
		case s.SessionID == "":
			return errors.New("session without an id")
		case s.Joins < 0 || s.Leaves < 0 || s.Joins+s.Leaves == 0:
			return fmt.Errorf("session %q: counters", s.SessionID)
		case s.JoinAt != nil && s.Slot < 1 || s.JoinAt != nil && s.SlotMax < s.Slot:
			return fmt.Errorf("session %q: slots", s.SessionID)
		case s.JoinAt != nil && s.JoinAt.IsZero():
			return fmt.Errorf("session %q: join time", s.SessionID)
		case s.LeaveAt != nil && (s.Leaves < 1 || s.LeaveAtMin == nil || s.LeaveReceivedAt == nil || s.LeaveReceivedAt.IsZero() ||
			s.LeaveAtMin.After(*s.LeaveAt)):
			return fmt.Errorf("session %q: leave evidence", s.SessionID)
		case s.JoinAt != nil && s.LeaveAt != nil && (s.JoinAtMax == nil || s.JoinAtMax.Before(*s.JoinAt) ||
			s.JoinReceivedAt == nil || s.JoinReceivedAt.IsZero() || s.LeaveAt.Before(*s.JoinAt)):
			return fmt.Errorf("session %q: join evidence", s.SessionID)
		}
	}
	return nil
}

// finalGate: the epoch is closed (state closed with a real ClosedAt) and its
// gate holds no unresolved connection marker (overflowed sessions) and no
// unresolved live contradiction (a device the room took for gone shown
// connected).
func finalGate(g *GateRecord) bool {
	return g.closedAtSet() && !g.HasUnresolvedConnections() && len(g.LiveSuperseded) == 0
}

// closedAtSet: the gate is in state closed with a real close instant.
func (g *GateRecord) closedAtSet() bool {
	return g.State == GateClosed && g.ClosedAt != nil && !g.ClosedAt.IsZero()
}

// complete: the alias's connection facts are complete enough to settle on:
// no gap (overflow, unknown join, unknown duration, conflict, lost leave,
// contradiction, anomaly), no overflowed join, and no open or unattributed
// session.
func (d ConnectionsRecord) complete() bool {
	return len(d.Gaps()) == 0 && len(d.OverflowJoins) == 0 &&
		!slices.ContainsFunc(d.Sessions, func(s SessionFact) bool { return s.Open() || s.Unattributed })
}
