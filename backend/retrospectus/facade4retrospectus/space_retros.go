package facade4retrospectus

import (
	"github.com/dal-go/record"
	"github.com/sneat-co/meetingus/backend/retrospectus/dbo4retrospectus"
	"github.com/sneat-co/sneat-go-core/coretypes"
)

func getSpaceRetroDocKey(spaceID coretypes.SpaceID, meetingID string) *record.Key {
	return dbo4retrospectus.NewSpaceRetrospectiveKey(spaceID, meetingID)
}
