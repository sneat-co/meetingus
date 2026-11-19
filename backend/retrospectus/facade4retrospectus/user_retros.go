package facade4retrospectus

import (
	"github.com/dal-go/record"
	"github.com/sneat-co/meetingus/backend/retrospectus/dbo4retrospectus"
	"github.com/sneat-co/sneat-go-core/coretypes"
)

func getUserRetroRecord(uid string, spaceID coretypes.SpaceID, data interface{}) record.Record {
	key := dbo4retrospectus.NewUserRetrospectiveKey(uid, spaceID)
	return record.NewRecordWithData(key, data)
}
