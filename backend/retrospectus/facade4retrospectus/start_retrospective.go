package facade4retrospectus

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/dal-go/dalgo/dal"
	"github.com/dal-go/record"
	"github.com/dal-go/record/update"
	"github.com/sneat-co/meetingus/backend/contactus4meetingus"
	"github.com/sneat-co/meetingus/backend/dbo4meetingus"
	"github.com/sneat-co/meetingus/backend/retrospectus/dal4retrospectus"
	"github.com/sneat-co/meetingus/backend/retrospectus/dbo4retrospectus"
	dbo4spaceus2 "github.com/sneat-co/sneat-core-modules/spaceus/dbo4spaceus"
	dbo4userus2 "github.com/sneat-co/sneat-core-modules/userus/dbo4userus"
	"github.com/sneat-co/sneat-ext-contracts/contactus/contactusmodels/const4contactus"
	"github.com/sneat-co/sneat-go-core/coretypes"
	"github.com/sneat-co/sneat-go-core/facade"
	"github.com/sneat-co/sneat-go-core/models/dbmodels"
	"github.com/strongo/validation"
)

// StartRetrospective starts retro
func StartRetrospective(ctx facade.ContextWithUser, request StartRetrospectiveRequest) (response *RetrospectiveResponse, isNewRetrospective bool, err error) {
	userCtx := ctx.User()
	uid := userCtx.GetUserID()

	retrospective := new(dbo4retrospectus.Retrospective)

	err = runSpaceWorker(ctx, request.SpaceID,
		func(ctx context.Context, tx dal.ReadwriteTransaction, params *contactus4meetingus.SpaceWorkerParams) (err error) {
			team := params.Space

			if err := tx.GetMulti(ctx, []record.Record{params.Space.Record, params.SpaceModuleEntry.Record}); err != nil {
				return err
			}

			if !params.Space.Data.HasUserID(uid) {
				return errors.New("current user does not belong to team (uid is missing in team.userIDs)")
			}
			if !params.SpaceModuleEntry.Data.HasUserID(uid) {
				return errors.New("current user does not belong to team (uid is missing in contactusSpace.userIDs)")
			}
			if _, b := params.SpaceModuleEntry.Data.GetContactBriefByUserID(uid); b == nil {
				return errors.New("current user does not have contact brief in contactusSpace.Data.Contacts")
			}

			var retroSpace dal4retrospectus.RetroSpaceEntry
			retroSpace, err = getRetroSpaceEntry(ctx, tx, request.SpaceID)
			if err != nil && !record.IsNotFound(err) {
				return err
			}

			teamChanged := false // All reads should be before any write in transaction
			if request.MeetingID == UpcomingRetrospectiveID {
				var activeRetroID string
				if retroSpace.Data.Active != nil {
					activeRetroID = retroSpace.Data.Active.ID
				}
				if activeRetroID == "" {
					if request.MeetingID, err = pickNewRetroID(ctx, tx, request.SpaceID, params.Started); err != nil {
						return err
					}

					retroSpace.Data.Active = &dbo4spaceus2.SpaceMeetingInfo{
						ID:      request.MeetingID,
						Started: &params.Started,
					}
					retroSpace.Data.UpcomingRetro = nil
					teamChanged = true
				} else {
					request.MeetingID = activeRetroID
				}
			} else if activeRetrospective := retroSpace.Data.ActiveRetro(); activeRetrospective.ID == request.MeetingID {
				return nil
			} else if activeRetrospective.ID == "" {
				retroSpace.Data.Active = &dbo4spaceus2.SpaceMeetingInfo{
					ID:      request.MeetingID,
					Started: &params.Started,
				}
				teamChanged = true
			} else {
				return fmt.Errorf("an attempt to start a new retrospective while another one in progress (new: %v, active: %v)", request.MeetingID, activeRetrospective.ID)
			}

			byUser := dbmodels.ByUser{UID: uid}
			timer := dbo4meetingus.Timer{
				By:     byUser,
				At:     params.Started,
				Status: dbo4meetingus.TimerStatusActive,
			}

			retrospectiveKey := dbo4retrospectus.NewSpaceRetrospectiveKey(request.SpaceID, request.MeetingID)
			retrospectiveRecord := record.NewRecordWithData(retrospectiveKey, retrospective)
			if err = tx.Get(ctx, retrospectiveRecord); err != nil {
				if record.IsNotFound(err) {
					isNewRetrospective = true
				} else {
					return fmt.Errorf("failed to check retrospetive record for existence: %w", err)
				}
			} else if err = retrospectiveRecord.Error(); err != nil {
				return fmt.Errorf("retrospectiveRecord.Error(): %w", err)
			} else if !retrospectiveRecord.Exists() {
				isNewRetrospective = true
			}

			var usersWithRetroItems map[string]userRetroItems

			if isNewRetrospective && retroSpace.Data.UpcomingRetro != nil {
				if usersWithRetroItems, err = getUsersWithRetroItems(ctx, tx, team, retroSpace); err != nil {
					return err
				}
			}

			if teamChanged { // All reads should be before any write in transaction
				if err = txUpdateSpace(ctx, tx, params.Started, team, []update.Update{
					update.ByFieldName("activeMeetings.retrospective", request.MeetingID),
				}); err != nil {
					return err
				}
			}

			var retrospectiveUpdates []update.Update

			if isNewRetrospective {
				retrospective = &dbo4retrospectus.Retrospective{
					Stage:          dbo4retrospectus.StageFeedback,
					StartedBy:      &byUser,
					TimeStarted:    &params.Started,
					TimeLastAction: &params.Started,
					Meeting: dbo4meetingus.Meeting{
						Version: 1,
						WithUserIDs: dbmodels.WithUserIDs{
							UserIDs: team.Data.UserIDs,
						},
						Timer: &timer,
					},
					Settings: dbo4retrospectus.RetrospectiveSettings{
						MaxVotesPerUser: dbo4retrospectus.DefaultMaxVotesPerUser,
					},
				}
				// Space members take part; contactus briefs carry space roles only,
				// so each is given the participant meeting role.
				for contactID, contact := range params.SpaceModuleEntry.Data.GetContactBriefsByRoles(const4contactus.SpaceMemberRoleMember) {
					retrospective.EnsureParticipant(team.ID, contactID, contact)
				}
				retrospective.RepairUserRoles(team.ID, dbo4meetingus.ContactLookupFromBriefs(params.SpaceModuleEntry.Data.Contacts))
			} else {
				if retrospective.TimeStarted != nil { // Already started
					return nil
				}
				retrospective.Timer = &timer
				retrospective.StartedBy = &byUser
				retrospective.Stage = dbo4retrospectus.StageFeedback

				retrospectiveUpdates = []update.Update{
					update.ByFieldName("stage", retrospective.Stage),
					update.ByFieldName("timer", retrospective.Timer),
					update.ByFieldName("startedBy", retrospective.StartedBy),
				}
			}

			if len(usersWithRetroItems) > 0 {
				for userID, userRetroItems := range usersWithRetroItems { // TODO: use go routine to run in parallel?
					if len(userRetroItems.byType) == 0 {
						continue
					}
					retroUserCounts := retrospective.CountsByMemberAndType[userID]
					if retroUserCounts == nil {
						retroUserCounts = make(map[string]int, len(userRetroItems.byType))
					}
					memberID, _ := retrospective.GetContactBriefByUserID(userID)
					for itemType, items := range userRetroItems.byType {
						itemsCount := len(items)
						retroUserCounts[itemType] = itemsCount
						retrospectiveUpdates = append(retrospectiveUpdates, update.ByFieldName(
							fmt.Sprintf("countsByMemberAndType.%v.%v", memberID, itemType),
							itemsCount,
						))
					}
				}
			}

			if isNewRetrospective {
				if err = txCreateRetrospective(ctx, tx, retrospectiveKey, retrospective); err != nil {
					return err
				}
			} else {
				if err = txUpdateRetrospective(ctx, tx, retrospectiveKey, retrospective, retrospectiveUpdates); err != nil {
					return err
				}
			}
			return nil
		})
	if err != nil {
		return
	}
	return &RetrospectiveResponse{ID: request.MeetingID, Data: retrospective}, isNewRetrospective, err
}

// maxRetrosPerDay bounds the meeting IDs pickNewRetroID tries for one day:
// <date>, <date>-2 … <date>-9 (so IDs still sort by date, then by number).
const maxRetrosPerDay = 9

// pickNewRetroID returns the meeting ID for a retrospective started on the
// given day: the first of <date>, <date>-2, … that has no meeting yet or whose
// meeting has not finished (that one is resumed, as before finishing existed).
var pickNewRetroID = func(ctx context.Context, tx dal.ReadwriteTransaction, spaceID coretypes.SpaceID, started time.Time) (string, error) {
	date := started.Format("2006-01-02")
	for n := 1; n <= maxRetrosPerDay; n++ {
		id := date
		if n > 1 {
			id = fmt.Sprintf("%s-%d", date, n)
		}
		retro := new(dbo4retrospectus.Retrospective)
		rec := record.NewRecordWithData(dbo4retrospectus.NewSpaceRetrospectiveKey(spaceID, id), retro)
		if err := txGetRetrospective(ctx, tx, rec); err != nil {
			if record.IsNotFound(err) {
				return id, nil
			}
			return "", fmt.Errorf("failed to check retrospective %s: %w", id, err)
		}
		if !rec.Exists() || retro.TimeFinished == nil || retro.TimeFinished.IsZero() {
			return id, nil
		}
	}
	return "", validation.NewErrBadRequestFieldValue("meetingID", fmt.Sprintf("%d retrospectives already finished on %s", maxRetrosPerDay, date))
}

type userRetroItems struct {
	//user   *dbo4userus.UserDbo
	byType dbo4retrospectus.RetroItemsByType
}

var getUsersWithRetroItems = func(ctx context.Context, tx dal.ReadwriteTransaction, team dbo4spaceus2.SpaceEntry, retroSpace dal4retrospectus.RetroSpaceEntry) (usersWithRetroItemByUserID map[string]userRetroItems, err error) {
	teamUsersCount := len(team.Data.UserIDs)
	usersWithRetroItemByUserID = make(map[string]userRetroItems, teamUsersCount)
	userIDs := make([]string, 0, teamUsersCount)
	for userID := range retroSpace.Data.UpcomingRetro.ItemsByUserAndType {
		userIDs = append(userIDs, userID)
	}
	userKeys := dbo4userus2.NewUserKeys(userIDs)
	usersRecords := make([]record.Record, len(userKeys))
	users := make([]*dbo4userus2.UserDbo, len(userKeys))
	for i, userKey := range userKeys {
		users[i] = new(dbo4userus2.UserDbo)
		usersRecords[i] = record.NewRecordWithData(userKey, users[i])
	}
	err = txGetUsers(ctx, tx, usersRecords)
	if err != nil {
		return nil, err
	}
	for i, userRecord := range usersRecords {
		if !userRecord.Exists() {
			continue
		}
		teamInfo := users[i].GetUserSpaceInfoByID(team.ID)
		if teamInfo == nil {
			continue
		}

		//if len(teamInfo.RetroItems) == 0 {
		//	continue
		//}
		//usersWithRetroItemByUserID[userIDs[i]] = userRetroItems{user: users[i], byType: teamInfo.RetroItems}
	}
	return usersWithRetroItemByUserID, err
}
