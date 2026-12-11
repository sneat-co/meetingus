package facade4meetingus

import (
	"context"
	"fmt"

	"github.com/dal-go/dalgo/dal"
	"github.com/dal-go/record"
	"github.com/sneat-co/meetingus/backend/contactus4meetingus"
	"github.com/sneat-co/meetingus/backend/dbo4meetingus"
	"github.com/sneat-co/sneat-go-core/coretypes"
)

// RepairStoredRoster repairs the roster of a stored meeting (see
// dbo4meetingus.Meeting.RepairUserRoles) inside a transaction's read phase.
//
// A listed user with no roster contact is kept only if the space's contactus
// record has a contact for them (they are then made a participant); that record
// is read only when the meeting has such a user, so the common case costs no
// read. Records written before participant roles existed list space users,
// e.g. admins, whose contacts were never copied to the roster: dropping them
// without this check would lose them from userIDs for good.
func RepairStoredRoster(ctx context.Context, tx dal.ReadTransaction, spaceID coretypes.SpaceID, meeting *dbo4meetingus.Meeting) (changed bool, err error) {
	var lookup dbo4meetingus.ContactLookup
	if meeting.HasUnrosteredUser() {
		contactusSpace := contactus4meetingus.NewSpaceEntry(spaceID)
		if err = tx.Get(ctx, contactusSpace.Record); err != nil && !record.IsNotFound(err) {
			return false, fmt.Errorf("failed to get contactus space record: %w", err)
		}
		lookup = dbo4meetingus.ContactLookupFromBriefs(contactusSpace.Data.Contacts)
	}
	return meeting.RepairUserRoles(spaceID, lookup), nil
}
