package room4meetingus

import (
	"context"
	"errors"
	"strconv"
	"time"

	"github.com/dal-go/dalgo/dal"
	"github.com/dal-go/record"

	c "github.com/sneat-co/meetingus/backend/contract4meetingus"
	p "github.com/sneat-co/meetingus/backend/provider4meetingus"
)

// slotKey identifies the credentials of one device slot of an alias.
type slotKey struct {
	epoch int
	alias string
	slot  int
}

// slotCredentials are the credentials of one slot: the live ones on the gate
// in gate order, the retired ones of the credential log, and whether the log
// scan reached its end.
type slotCredentials struct {
	gate, log []CredentialEntry
	complete  bool
}

// kindResolver gives an attributed session the kind of its own admission:
// the participant entry keeps only the first admission's kind (and the
// latest when it differs), so a person re-admitted under another kind has
// sessions of both. It reads, through tx and once each, the credentials of a
// slot (live on the gate, retired in the credential log) and their
// admissions.
type kindResolver struct {
	ctx   context.Context
	tx    dal.ReadTransaction
	loc   Location
	slots map[slotKey]slotCredentials
	adms  map[string]*AdmissionRecord // by epoch/admission id
}

// credentials: the credentials of the slot of the epoch. Each must belong to
// the participant (user, alias and slot); a retired one must also be stored
// under its own admission id. The log scan reads one record more than
// maxCredentialLogScan, so a longer history is reported as incomplete
// instead of being cut silently.
func (k *kindResolver) credentials(epoch int, gate *GateRecord, userID, alias string, slot int) (slotCredentials, error) {
	key := slotKey{epoch, alias, slot}
	if sc, ok := k.slots[key]; ok {
		return sc, nil
	}
	var sc slotCredentials
	for _, cr := range gate.Credentials {
		if cr.Alias == alias && cr.Slot == slot {
			if cr.UserID != userID {
				return sc, evidenceFault("credential %q of epoch %d belongs to another participant", cr.AdmissionID, epoch)
			}
			sc.gate = append(sc.gate, cr)
		}
	}
	q := dal.From(dal.NewCollectionRef(credentialLogCollection, "", EpochKey(k.loc, epoch))).NewQuery().
		WhereField("alias", dal.Equal, alias).WhereField("slot", dal.Equal, slot).Limit(maxCredentialLogScan + 1).
		SelectIntoRecord(func() record.Record {
			return record.NewRecordWithData(CredentialLogKey(k.loc, epoch, ""), &CredentialEntry{})
		})
	reader, err := k.tx.ExecuteQueryToRecordsReader(k.ctx, q)
	if err != nil {
		return sc, err
	}
	defer func() { _ = reader.Close() }()
	for {
		r, err := reader.Next()
		if errors.Is(err, dal.ErrNoMoreRecords) {
			break
		}
		if err != nil {
			return sc, err
		}
		cr := *r.Data().(*CredentialEntry)
		if r.Key().ID != cr.AdmissionID || cr.Alias != alias || cr.Slot != slot || cr.UserID != userID {
			return sc, evidenceFault("credential %q of epoch %d does not match its record or participant", cr.AdmissionID, epoch)
		}
		sc.log = append(sc.log, cr)
	}
	if sc.complete = len(sc.log) <= maxCredentialLogScan; !sc.complete {
		sc.log = sc.log[:maxCredentialLogScan]
	}
	k.slots[key] = sc
	return sc, nil
}

// candidates are the credentials that may explain a join, chosen as the
// writer's attribute chooses (see connections.go): of the gate's live
// credentials the first that covers the join, an active one winning over a
// superseded one (fromGate), together with every other covering credential
// of the same standing, so credentials of different kinds that the writer
// could not order are a tie (see kindOf). Only when the gate has none, the
// retired credentials of the log that cover it; the writer takes the first in
// the order its query happens to return, which is not stored, so those are a
// tie too. A credential retired as not issued explains nothing. eligible
// excludes a credential that did not exist when the session's join was
// received: it cannot have admitted that join.
func (sc slotCredentials) candidates(joined time.Time, eligible func(CredentialEntry) (bool, error)) (list []CredentialEntry, fromGate bool, err error) {
	found, ok := CredentialEntry{}, false
	var covering []CredentialEntry
	for _, cr := range sc.gate {
		if !covers(cr, joined) {
			continue
		}
		if good, err := eligible(cr); err != nil {
			return nil, false, err
		} else if !good {
			continue
		}
		covering = append(covering, cr)
		if !ok || cr.active() && !found.active() {
			found, ok = cr, true
		}
	}
	if ok {
		if found.RetiredBy == retiredNotIssued {
			return nil, true, nil
		}
		for _, cr := range covering {
			if cr.active() == found.active() && cr.RetiredBy != retiredNotIssued {
				list = append(list, cr)
			}
		}
		return list, true, nil
	}
	for _, cr := range sc.log {
		if cr.RetiredBy == retiredNotIssued || !covers(cr, joined) {
			continue
		}
		if good, err := eligible(cr); err != nil {
			return nil, false, err
		} else if good {
			list = append(list, cr)
		}
	}
	return list, false, nil
}

// kindOf resolves the kind of the session's own admission. revealed is false
// when the evidence cannot name it yet, so the session is no attendance and
// the room is not final: an admission that may explain the session was never
// revealed; the credential history was longer than one scan, so the writer's
// choice may lie beyond it; or credentials of different kinds that the writer
// could not order cover the join, retired or live (a viewer and a speaker
// credential of one slot overlap around a kind switch). An admission created
// after the session's join receipt cannot explain it, so a person re-admitted
// under another kind later keeps the earlier session's kind. A session no
// credential explains, an identity that disagrees with the participant and an
// unknown kind are permanent evidence faults: the kind is never guessed.
func (k *kindResolver) kindOf(epoch int, gate *GateRecord, pe ParticipantEntry, sf SessionFact) (c.ParticipantKind, bool, error) {
	sc, err := k.credentials(epoch, gate, pe.UserID, pe.Alias, sf.Slot)
	if err != nil {
		return "", false, err
	}
	skewed := false // a credential created within the token skew after the join receipt
	cands, fromGate, err := sc.candidates(*sf.JoinAt, func(cr CredentialEntry) (bool, error) {
		adm, err := k.admission(epoch, cr.AdmissionID)
		if err != nil {
			return false, err
		}
		if adm == nil {
			return true, nil
		}
		// an interval's session has a join receipt (validateSessions) and so has an open one (appendOpenConnections)
		received := *sf.JoinReceivedAt
		if adm.CreatedAt.After(received.Add(p.TokenSkew)) {
			return false, nil // revealed after the join, beyond the clock tolerance
		}
		skewed = skewed || adm.CreatedAt.After(received)
		return true, nil
	})
	if err != nil {
		return "", false, err
	}
	if skewed { // the order of admission and join is within the clock tolerance: ambiguous, never a permanent fault
		return "", false, nil
	}
	if !fromGate && !sc.complete {
		return "", false, nil
	}
	if len(cands) == 0 {
		return "", false, evidenceFault("no credential explains session %q of epoch %d", sf.SessionID, epoch)
	}
	var kind c.ParticipantKind
	for _, cr := range cands {
		adm := k.adms[strconv.Itoa(epoch)+"/"+cr.AdmissionID] // candidates read it
		if adm == nil || !joinedState(adm.State) {
			return "", false, nil
		}
		if adm.ID != cr.AdmissionID || adm.Epoch != epoch || adm.UserID != pe.UserID || adm.Alias != pe.Alias || adm.Slot != cr.Slot {
			return "", false, evidenceFault("admission %q of epoch %d does not match its credential or participant", cr.AdmissionID, epoch)
		}
		if adm.Kind.Validate() != nil {
			return "", false, evidenceFault("kind of session %q of epoch %d", sf.SessionID, epoch)
		}
		if kind != "" && kind != adm.Kind {
			return "", false, nil
		}
		kind = adm.Kind
	}
	return kind, true, nil
}

// admission reads the admission once; nil when it does not exist.
func (k *kindResolver) admission(epoch int, id string) (*AdmissionRecord, error) {
	key := strconv.Itoa(epoch) + "/" + id
	if adm, ok := k.adms[key]; ok {
		return adm, nil
	}
	adm := &AdmissionRecord{}
	rec := record.NewRecordWithData(AdmissionKey(k.loc, epoch, id), adm)
	if err := k.tx.GetMulti(k.ctx, []record.Record{rec}); err != nil {
		return nil, err
	}
	if !rec.Exists() {
		adm = nil
	}
	k.adms[key] = adm
	return adm, nil
}
