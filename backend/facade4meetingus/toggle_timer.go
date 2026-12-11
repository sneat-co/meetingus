package facade4meetingus

import (
	"context"
	"errors"
	"fmt"
	"math"
	"strings"
	"time"

	"github.com/dal-go/dalgo/dal"
	"github.com/dal-go/record/update"
	"github.com/sneat-co/meetingus/backend/dbo4meetingus"
	"github.com/sneat-co/sneat-go-core/facade"
	"github.com/sneat-co/sneat-go-core/models/dbmodels"
	"github.com/strongo/validation"
)

const (
	// TimerOpStart "start"
	TimerOpStart = "start"

	// TimerOpStop "stop"
	TimerOpStop = "stop"

	// TimerOpPause "pause"
	TimerOpPause = "pause"
)

const (
	// TimerStatusActive "active"
	TimerStatusActive = "active"

	// TimerStatusStopped "stopped"
	TimerStatusStopped = "stopped"

	// TimerStatusPaused "paused"
	TimerStatusPaused = "paused"
)

//var timerActivationOps = [2]string{TimerOpStart, TimerOpResume}
//var timerSuspendingOps = [2]string{TimerOpStop, TimerOpPause}

// Params record
type Params struct {
	RecordFactory RecordFactory
	BeforeSafe    func(ctx context.Context, tx dal.ReadwriteTransaction, workerParams WorkerParams) error
}

// ToggleParams record
type ToggleParams struct {
	Params
	Request ToggleTimerRequest
}

// ToggleTimer toggles timer
func ToggleTimer(ctx facade.ContextWithUser, params ToggleParams) (response ToggleTimerResponse, err error) {
	userCtx := ctx.User()
	if userCtx == nil {
		err = errors.New("required parameter userCtx == nil")
		return
	}
	if err = params.Request.Validate(); err != nil {
		err = fmt.Errorf("validation of MemberTimerRequest request failed: %w", err)
		return
	}

	uid := userCtx.GetUserID()

	request := params.Request

	err = RunMeetingWorker(ctx, userCtx, request.Request, params.RecordFactory,
		func(ctx context.Context, tx dal.ReadwriteTransaction, workerParams WorkerParams) (err error) {
			now := time.Now()

			meeting := workerParams.Meeting.Data()
			// A meeting whose timer never ran has none: it reads as stopped, and
			// the response carries no timer until an operation creates one.
			response.Timer = meeting.Timer
			timer := meeting.Timer
			if timer == nil {
				timer = &dbo4meetingus.Timer{}
			}

			isActive := timer.Status == TimerStatusActive

			setMemberDuration := func(seconds int) {
				if timer.SecondsByMember == nil {
					timer.SecondsByMember = make(map[string]int, 1)
				}
				timer.SecondsByMember[timer.ActiveMemberID] += seconds
			}

			getElapsedSeconds := func() int {
				elapsedSeconds := int(math.Round(now.Sub(timer.At).Seconds()))
				if elapsedSeconds == 0 {
					elapsedSeconds = 1
				}
				return elapsedSeconds
			}

			switch request.Operation {
			case TimerOpStart:
				if isActive && (request.Member == "" || timer.ActiveMemberID == request.Member) {
					return nil
				}
				timer.Status = TimerStatusActive
				if timer.ActiveMemberID != "" && request.Member != "" && timer.ActiveMemberID != request.Member {
					elapsedSeconds := getElapsedSeconds()
					setMemberDuration(elapsedSeconds)
				}
				timer.ActiveMemberID = strings.TrimSpace(request.Member)
			case TimerOpStop, TimerOpPause:
				if !isActive {
					return nil
				}
				if request.Operation == TimerOpStop {
					timer.Status = TimerStatusStopped
				} else {
					timer.Status = TimerStatusPaused
				}
				elapsedSeconds := getElapsedSeconds()

				timer.ElapsedSeconds += elapsedSeconds
				if timer.ActiveMemberID != "" {
					setMemberDuration(elapsedSeconds)
				}
				timer.ActiveMemberID = ""
			default:
				return validation.NewErrBadRequestFieldValue("operation",
					fmt.Sprintf("unknown timer operation: %v", request.Operation))
			}

			timer.At = now
			timer.By = dbmodels.ByUser{UID: uid}
			meeting.Timer = timer
			response.Timer = timer

			// A stored meeting may predate participant roles; repair it so it
			// validates, and persist the repair with the timer.
			rosterRepaired, err := RepairStoredRoster(ctx, tx, request.SpaceID, meeting)
			if err != nil {
				return err
			}

			if params.BeforeSafe != nil {
				if err = params.BeforeSafe(ctx, tx, workerParams); err != nil {
					return err
				}
			}

			// Validate the meeting fields this worker writes: timer and roster.
			// (This used to assert Validate on the record envelope, which has
			// none, so nothing was validated. The extension record as a whole is
			// not validated here: a not-yet-started retrospective has no stage.)
			if err = meeting.Validate(); err != nil {
				return fmt.Errorf("meeting record validation failed: %w", err)
			}

			if workerParams.Meeting.Record.Exists() {
				updates := []update.Update{update.ByFieldName("timer", timer)}
				if rosterRepaired {
					updates = append(updates, meeting.RosterUpdates()...)
				}
				err = tx.Update(ctx, workerParams.Meeting.Key, updates)
				if err != nil {
					return fmt.Errorf("failed to update meeting record: %w", err)
				}
			} else if err = tx.Insert(ctx, workerParams.Meeting.Record); err != nil {
				return fmt.Errorf("failed to create scrum record: %w", err)
			}
			return
		})
	return
}
