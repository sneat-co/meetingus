package facade4retrospectus

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/dal-go/dalgo/dal"
	"github.com/dal-go/record"
	"github.com/dal-go/record/update"
	"github.com/sneat-co/meetingus/backend/facade4meetingus"
	"github.com/sneat-co/meetingus/backend/retrospectus/dbo4retrospectus"
	"github.com/sneat-co/sneat-core-modules/spaceus/dto4spaceus"
	"github.com/sneat-co/sneat-go-core/facade"
	"github.com/stretchr/testify/assert"
)

func TestFinishRetrospective(t *testing.T) {
	origRunRetroWorker := runRetroWorker
	origTxUpdateRetrospective := txUpdateRetrospective
	origNow := now
	t.Cleanup(func() {
		runRetroWorker = origRunRetroWorker
		txUpdateRetrospective = origTxUpdateRetrospective
		now = origNow
	})

	finishedAt := time.Date(2026, 12, 14, 11, 0, 0, 0, time.UTC)
	now = func() time.Time { return finishedAt }
	ctx := facade.NewContextWithUserID(context.Background(), "u1")
	req := RetroRequest{
		SpaceRequest: dto4spaceus.SpaceRequest{SpaceID: "s1"},
		MeetingID:    "2026-12-14",
	}
	withRetro := func(retro *dbo4retrospectus.Retrospective) {
		rec := record.NewRecordWithData(dbo4retrospectus.NewSpaceRetrospectiveKey("s1", "2026-12-14"), retro)
		runRetroWorker = func(ctx context.Context, userCtx facade.UserContext, request facade4meetingus.Request, worker facade4meetingus.Worker) error {
			return worker(ctx, nil, newTestWorkerParams(rec))
		}
	}
	started := time.Date(2026, 12, 14, 10, 0, 0, 0, time.UTC)

	t.Run("validation_error", func(t *testing.T) {
		_, err := FinishRetrospective(ctx, RetroRequest{})
		assert.Error(t, err)
	})

	t.Run("worker_error", func(t *testing.T) {
		runRetroWorker = func(ctx context.Context, userCtx facade.UserContext, request facade4meetingus.Request, worker facade4meetingus.Worker) error {
			return errors.New("worker error")
		}
		_, err := FinishRetrospective(ctx, req)
		assert.EqualError(t, err, "worker error")
	})

	t.Run("not_started", func(t *testing.T) {
		withRetro(&dbo4retrospectus.Retrospective{})
		_, err := FinishRetrospective(ctx, req)
		assert.ErrorContains(t, err, "has not started")
	})

	t.Run("already_finished_changes_nothing", func(t *testing.T) {
		earlier := started.Add(30 * time.Minute)
		withRetro(&dbo4retrospectus.Retrospective{TimeStarted: &started, TimeFinished: &earlier})
		txUpdateRetrospective = func(context.Context, dal.ReadwriteTransaction, *record.Key, *dbo4retrospectus.Retrospective, []update.Update, ...dal.Precondition) error {
			t.Fatal("unexpected write")
			return nil
		}
		resp, err := FinishRetrospective(ctx, req)
		assert.NoError(t, err)
		assert.Equal(t, earlier, *resp.Data.TimeFinished)
	})

	t.Run("sets_time_finished", func(t *testing.T) {
		withRetro(&dbo4retrospectus.Retrospective{TimeStarted: &started})
		var written []update.Update
		txUpdateRetrospective = func(ctx context.Context, tx dal.ReadwriteTransaction, key *record.Key, retro *dbo4retrospectus.Retrospective, updates []update.Update, opts ...dal.Precondition) error {
			assert.Equal(t, "2026-12-14", key.ID)
			written = updates
			return nil
		}
		resp, err := FinishRetrospective(ctx, req)
		assert.NoError(t, err)
		assert.Equal(t, "2026-12-14", resp.ID)
		assert.Equal(t, finishedAt, *resp.Data.TimeFinished)
		assert.Equal(t, finishedAt, *resp.Data.TimeLastAction)
		fields := make([]string, len(written))
		for i, u := range written {
			fields[i] = u.FieldName()
		}
		assert.Equal(t, []string{"timeFinished", "timeLastAction"}, fields)
	})

	t.Run("write_error", func(t *testing.T) {
		withRetro(&dbo4retrospectus.Retrospective{TimeStarted: &started})
		txUpdateRetrospective = func(context.Context, dal.ReadwriteTransaction, *record.Key, *dbo4retrospectus.Retrospective, []update.Update, ...dal.Precondition) error {
			return errors.New("write error")
		}
		_, err := FinishRetrospective(ctx, req)
		assert.EqualError(t, err, "write error")
	})
}

func TestPickNewRetroID(t *testing.T) {
	origTxGetRetrospective := txGetRetrospective
	t.Cleanup(func() { txGetRetrospective = origTxGetRetrospective })

	day := time.Date(2026, 12, 14, 9, 0, 0, 0, time.UTC)
	started := day
	finished := day.Add(time.Hour)

	// existing maps a meeting ID to its stored retro; absent IDs are not found.
	stub := func(existing map[string]*dbo4retrospectus.Retrospective, getErr error) *[]string {
		var read []string
		txGetRetrospective = func(ctx context.Context, tx dal.ReadwriteTransaction, rec record.Record) error {
			id := rec.Key().ID.(string)
			read = append(read, id)
			if getErr != nil {
				return getErr
			}
			retro, ok := existing[id]
			if !ok {
				return record.ErrRecordNotFound
			}
			*rec.Data().(*dbo4retrospectus.Retrospective) = *retro
			rec.SetError(nil)
			return nil
		}
		return &read
	}
	done := &dbo4retrospectus.Retrospective{TimeStarted: &started, TimeFinished: &finished}
	running := &dbo4retrospectus.Retrospective{TimeStarted: &started}

	t.Run("first_of_the_day", func(t *testing.T) {
		stub(nil, nil)
		id, err := pickNewRetroID(context.Background(), nil, "s1", day)
		assert.NoError(t, err)
		assert.Equal(t, "2026-12-14", id)
	})

	t.Run("resumes_an_unfinished_one", func(t *testing.T) {
		stub(map[string]*dbo4retrospectus.Retrospective{"2026-12-14": running}, nil)
		id, err := pickNewRetroID(context.Background(), nil, "s1", day)
		assert.NoError(t, err)
		assert.Equal(t, "2026-12-14", id)
	})

	t.Run("numbers_the_next_after_finished_ones", func(t *testing.T) {
		read := stub(map[string]*dbo4retrospectus.Retrospective{"2026-12-14": done, "2026-12-14-2": done}, nil)
		id, err := pickNewRetroID(context.Background(), nil, "s1", day)
		assert.NoError(t, err)
		assert.Equal(t, "2026-12-14-3", id)
		assert.Equal(t, []string{"2026-12-14", "2026-12-14-2", "2026-12-14-3"}, *read)
	})

	t.Run("treats_a_missing_record_as_free", func(t *testing.T) {
		txGetRetrospective = func(ctx context.Context, tx dal.ReadwriteTransaction, rec record.Record) error {
			rec.SetError(record.ErrRecordNotFound)
			return nil
		}
		id, err := pickNewRetroID(context.Background(), nil, "s1", day)
		assert.NoError(t, err)
		assert.Equal(t, "2026-12-14", id)
	})

	t.Run("read_error", func(t *testing.T) {
		stub(nil, errors.New("boom"))
		_, err := pickNewRetroID(context.Background(), nil, "s1", day)
		assert.ErrorContains(t, err, "boom")
	})

	t.Run("day_is_full", func(t *testing.T) {
		all := map[string]*dbo4retrospectus.Retrospective{"2026-12-14": done}
		for n := 2; n <= maxRetrosPerDay; n++ {
			all["2026-12-14-"+string(rune('0'+n))] = done
		}
		stub(all, nil)
		_, err := pickNewRetroID(context.Background(), nil, "s1", day)
		assert.ErrorContains(t, err, "already finished on 2026-12-14")
	})
}
