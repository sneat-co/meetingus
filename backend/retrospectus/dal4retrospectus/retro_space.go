package dal4retrospectus

import (
	"context"

	"github.com/dal-go/dalgo/dal"
	"github.com/dal-go/record"
	"github.com/sneat-co/meetingus/backend/retrospectus/const4retrospectus"
	"github.com/sneat-co/meetingus/backend/retrospectus/dbo4retrospectus"
	dbo4spaceus2 "github.com/sneat-co/sneat-core-modules/spaceus/dbo4spaceus"
	"github.com/sneat-co/sneat-go-core/coretypes"
)

type RetroSpaceEntry = record.DataWithID[string, *dbo4retrospectus.RetroSpaceDbo]

func NewRetroSpaceKey(id coretypes.SpaceID) *record.Key {
	key := dbo4spaceus2.NewSpaceKey(id)
	return record.NewKeyWithParentAndID(key, dbo4spaceus2.SpaceModulesCollection, const4retrospectus.ExtensionID)
}

func NewRetroSpaceEntry(spaceID coretypes.SpaceID) RetroSpaceEntry {
	key := NewRetroSpaceKey(spaceID)
	return record.NewDataWithID(const4retrospectus.ExtensionID, key, new(dbo4retrospectus.RetroSpaceDbo))
}

func GetRetroSpaceEntry(ctx context.Context, tx dal.ReadTransaction, spaceID coretypes.SpaceID) (RetroSpaceEntry, error) {
	v := NewRetroSpaceEntry(spaceID)
	return v, tx.Get(ctx, v.Record)
}
