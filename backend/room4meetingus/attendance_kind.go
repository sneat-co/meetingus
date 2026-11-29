package room4meetingus

import (
	"context"
	"errors"
	"slices"
	"strconv"

	"github.com/dal-go/dalgo/dal"
	"github.com/dal-go/record"

	c "github.com/sneat-co/meetingus/backend/contract4meetingus"
)

// slotKey identifies the credentials of one device slot of an alias.
type slotKey struct {
	epoch int
	alias string
	slot  int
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
	slots map[slotKey][]CredentialEntry
	adms  map[string]*AdmissionRecord // by epoch/admission id
}

// credentials: the credentials of the slot of the epoch, live first.
func (k *kindResolver) credentials(epoch int, gate *GateRecord, alias string, slot int) ([]CredentialEntry, error) {
	key := slotKey{epoch, alias, slot}
	if list, ok := k.slots[key]; ok {
		return list, nil
	}
	var list []CredentialEntry
	for _, cr := range gate.Credentials {
		if cr.Alias == alias && cr.Slot == slot {
			list = append(list, cr)
		}
	}
	q := dal.From(dal.NewCollectionRef(credentialLogCollection, "", EpochKey(k.loc, epoch))).NewQuery().
		WhereField("alias", dal.Equal, alias).WhereField("slot", dal.Equal, slot).Limit(maxCredentialLogScan).
		SelectIntoRecord(func() record.Record {
			return record.NewRecordWithData(CredentialLogKey(k.loc, epoch, ""), &CredentialEntry{})
		})
	reader, err := k.tx.ExecuteQueryToRecordsReader(k.ctx, q)
	if err != nil {
		return nil, err
	}
	defer func() { _ = reader.Close() }()
	for {
		r, err := reader.Next()
		if errors.Is(err, dal.ErrNoMoreRecords) {
			break
		}
		if err != nil {
			return nil, err
		}
		list = append(list, *r.Data().(*CredentialEntry))
	}
	k.slots[key] = list
	return list, nil
}

// kindOf resolves the kind of the session's own admission. revealed is false
// when an admission that may explain the session was never revealed (the
// session is then no attendance and the evidence is not final). A session no
// credential explains, or whose credentials belong to admissions of
// different kinds, is a permanent evidence fault: the kind is never guessed.
func (k *kindResolver) kindOf(epoch int, gate *GateRecord, alias string, sf SessionFact) (c.ParticipantKind, bool, error) {
	creds, err := k.credentials(epoch, gate, alias, sf.Slot)
	if err != nil {
		return "", false, err
	}
	var cands []CredentialEntry
	for _, cr := range creds {
		if cr.RetiredBy != retiredNotIssued && covers(cr, *sf.JoinAt) {
			cands = append(cands, cr)
		}
	}
	// A credential replaced by a newer one of the slot before the join
	// cannot explain it while another one can.
	if live := slices.DeleteFunc(slices.Clone(cands), func(cr CredentialEntry) bool {
		return cr.SupersededAt != nil && !sf.JoinAt.Before(*cr.SupersededAt)
	}); len(live) != 0 {
		cands = live
	}
	if len(cands) == 0 {
		return "", false, evidenceFault("no credential explains session %q of epoch %d", sf.SessionID, epoch)
	}
	var kind c.ParticipantKind
	for _, cr := range cands {
		adm, err := k.admission(epoch, cr.AdmissionID)
		if err != nil {
			return "", false, err
		}
		if adm == nil || !joinedState(adm.State) {
			return "", false, nil
		}
		if adm.Kind.Validate() != nil || kind != "" && kind != adm.Kind {
			return "", false, evidenceFault("kind of session %q of epoch %d is ambiguous", sf.SessionID, epoch)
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
