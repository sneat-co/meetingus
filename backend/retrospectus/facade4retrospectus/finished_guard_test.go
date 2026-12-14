package facade4retrospectus

import (
	"context"
	"testing"
	"time"

	"github.com/dal-go/dalgo/dal"
	"github.com/dal-go/dalgo/mocks/mock_dal"
	"github.com/dal-go/record"
	"github.com/sneat-co/meetingus/backend/facade4meetingus"
	"github.com/sneat-co/meetingus/backend/retrospectus/dbo4retrospectus"
	"github.com/sneat-co/sneat-core-modules/spaceus/dto4spaceus"
	"github.com/sneat-co/sneat-core-modules/userus/dbo4userus"
	"github.com/sneat-co/sneat-go-core/facade"
	"github.com/stretchr/testify/assert"
	"github.com/strongo/strongoapp/person"
	"go.uber.org/mock/gomock"
)

// A finished retrospective is read-only: every facade that changes a team
// meeting refuses before writing anything (no write stub is set, so a write
// would hit a nil transaction and fail differently).
func TestFinishedRetrospectiveIsReadOnly(t *testing.T) {
	origRunRetroWorker := runRetroWorker
	origRunTx := runReadwriteTransaction
	origTxGetRetrospective := txGetRetrospective
	origGetUser := getUser
	t.Cleanup(func() {
		runRetroWorker = origRunRetroWorker
		runReadwriteTransaction = origRunTx
		txGetRetrospective = origTxGetRetrospective
		getUser = origGetUser
	})

	started := time.Date(2026, 12, 14, 10, 0, 0, 0, time.UTC)
	finished := started.Add(time.Hour)
	newFinished := func() *dbo4retrospectus.Retrospective {
		return &dbo4retrospectus.Retrospective{TimeStarted: &started, TimeFinished: &finished}
	}
	ctx := facade.NewContextWithUserID(context.Background(), "u1")
	meeting := facade4meetingus.Request{SpaceRequest: dto4spaceus.SpaceRequest{SpaceID: "s1"}, MeetingID: "2026-12-14"}

	runRetroWorker = func(ctx context.Context, userCtx facade.UserContext, request facade4meetingus.Request, worker facade4meetingus.Worker) error {
		rec := record.NewRecordWithData(dbo4retrospectus.NewSpaceRetrospectiveKey("s1", "2026-12-14"), newFinished())
		return worker(ctx, nil, newTestWorkerParams(rec))
	}

	t.Run("start_review", func(t *testing.T) {
		_, err := StartRetroReview(ctx, meeting)
		assert.ErrorContains(t, err, "retrospective is finished")
	})

	t.Run("vote", func(t *testing.T) {
		err := VoteItem(ctx, VoteItemRequest{
			RetroItemRequest: RetroItemRequest{Request: meeting, Type: dbo4retrospectus.RetroItemTypeGood, Item: "i1"},
			Points:           1,
		})
		assert.ErrorContains(t, err, "retrospective is finished")
	})

	t.Run("move", func(t *testing.T) {
		ctrl := gomock.NewController(t)
		mockTx := mock_dal.NewMockReadwriteTransaction(ctrl)
		mockTx.EXPECT().Get(gomock.Any(), gomock.Any()).DoAndReturn(func(ctx context.Context, rec record.Record) error {
			*rec.Data().(*dbo4retrospectus.Retrospective) = *newFinished()
			rec.SetError(nil)
			return nil
		})
		runReadwriteTransaction = func(ctx context.Context, f func(context.Context, dal.ReadwriteTransaction) error, options ...dal.TransactionOption) error {
			return f(ctx, mockTx)
		}
		err := MoveRetroItem(ctx, MoveRetroItemRequest{
			Request: meeting,
			Item:    "i1",
			From:    dbo4retrospectus.TreePosition{Parent: "good", Index: 0},
			To:      dbo4retrospectus.TreePosition{Parent: "bad", Index: 0},
		})
		assert.ErrorContains(t, err, "retrospective is finished")
	})

	t.Run("add_to_team_meeting", func(t *testing.T) {
		getUser = func(ctx context.Context, tx dal.ReadSession, entry dbo4userus.UserEntry) error {
			entry.Data.Names = &person.NameFields{FirstName: "Alice"}
			return nil
		}
		runReadwriteTransaction = func(ctx context.Context, f func(context.Context, dal.ReadwriteTransaction) error, options ...dal.TransactionOption) error {
			return f(ctx, nil)
		}
		txGetRetrospective = func(ctx context.Context, tx dal.ReadwriteTransaction, rec record.Record) error {
			*rec.Data().(*dbo4retrospectus.Retrospective) = *newFinished()
			rec.SetError(nil)
			return nil
		}
		_, err := AddRetroItem(ctx, AddRetroItemRequest{
			RetroItemRequest: RetroItemRequest{Request: meeting, Type: "good"},
			Title:            "Late thought",
		})
		assert.ErrorContains(t, err, "retrospective is finished")
	})
}
