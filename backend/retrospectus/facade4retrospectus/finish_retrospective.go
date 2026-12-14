package facade4retrospectus

import (
	"context"
	"time"

	"github.com/dal-go/dalgo/dal"
	"github.com/dal-go/record/update"
	"github.com/sneat-co/meetingus/backend/facade4meetingus"
	"github.com/sneat-co/meetingus/backend/retrospectus/dbo4retrospectus"
	"github.com/sneat-co/sneat-go-core/facade"
	"github.com/strongo/validation"
)

var now = time.Now

// FinishRetrospective ends a started retrospective by setting its meeting's
// timeFinished; clients show a retrospective with timeFinished as finished,
// and the next start on that day gets a new meeting ID (see pickNewRetroID).
// Finishing a finished retrospective changes nothing.
func FinishRetrospective(ctx facade.ContextWithUser, request RetroRequest) (response RetrospectiveResponse, err error) {
	if err = request.Validate(); err != nil {
		return
	}
	err = runRetroWorker(ctx, ctx.User(), request,
		func(ctx context.Context, tx dal.ReadwriteTransaction, params facade4meetingus.WorkerParams) error {
			retrospective := params.Meeting.Record.Data().(*dbo4retrospectus.Retrospective)
			response.ID = request.MeetingID
			response.Data = retrospective
			if retrospective.TimeFinished != nil && !retrospective.TimeFinished.IsZero() {
				return nil
			}
			if retrospective.TimeStarted == nil || retrospective.TimeStarted.IsZero() {
				return validation.NewErrBadRequestFieldValue("meetingID", "retrospective has not started")
			}
			finished := now()
			retrospective.TimeFinished = &finished
			retrospective.TimeLastAction = &finished
			return txUpdateRetrospective(ctx, tx, params.Meeting.Key, retrospective, []update.Update{
				update.ByFieldName("timeFinished", finished),
				update.ByFieldName("timeLastAction", finished),
			})
		})
	return
}

// errIfFinished refuses a change to a finished retrospective: its board is
// read-only, and StartRetroReview would otherwise pull members' new personal
// drafts into it (and clear them from their personal documents).
func errIfFinished(retrospective *dbo4retrospectus.Retrospective) error {
	if retrospective.TimeFinished != nil && !retrospective.TimeFinished.IsZero() {
		return validation.NewErrBadRequestFieldValue("meetingID", "retrospective is finished")
	}
	return nil
}
