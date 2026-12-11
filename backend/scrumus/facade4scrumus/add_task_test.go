package facade4scrumus

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/dal-go/dalgo/dal"
	"github.com/dal-go/dalgo/mocks/mock_dal"
	"github.com/dal-go/record"
	"github.com/dal-go/record/update"
	"github.com/sneat-co/meetingus/backend/contactus4meetingus"
	"github.com/sneat-co/meetingus/backend/dbo4meetingus"
	"github.com/sneat-co/meetingus/backend/facade4meetingus"
	"github.com/sneat-co/meetingus/backend/scrumus/const4srumus"
	"github.com/sneat-co/meetingus/backend/scrumus/dbo4scrumus"
	"github.com/sneat-co/sneat-core-modules/spaceus/dto4spaceus"
	"github.com/sneat-co/sneat-ext-contracts/contactus/contactusmodels/briefs4contactus"
	"github.com/sneat-co/sneat-ext-contracts/contactus/contactusmodels/const4contactus"
	"github.com/sneat-co/sneat-go-core/facade"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/strongo/strongoapp/person"
	"go.uber.org/mock/gomock"
)

func TestAddTask(t *testing.T) {
	ctrl := gomock.NewController(t)
	defer ctrl.Finish()

	origRunMeetingWorker := runMeetingWorker
	origMeetingExists := meetingExists
	origUpdateLastScrum := updateLastScrumIDIfNeeded
	origAddTaskInTx := addTaskInTransaction

	t.Cleanup(func() {
		runMeetingWorker = origRunMeetingWorker
		meetingExists = origMeetingExists
		updateLastScrumIDIfNeeded = origUpdateLastScrum
		addTaskInTransaction = origAddTaskInTx
	})

	const (
		spaceID   = "space1"
		contactID = "c1"
	)

	// Keep the valid-path fixture inside the production seven-day age window.
	meetingID := time.Now().UTC().Format(time.DateOnly)

	validReq := AddTaskRequest{
		TaskRequest: TaskRequest{
			Request: facade4meetingus.Request{
				SpaceRequest: dto4spaceus.SpaceRequest{SpaceID: spaceID},
				MeetingID:    meetingID,
			},
			ContactID: contactID,
			Type:      "todo",
			Task:      "t1",
		},
		Title: "Task title",
	}

	t.Run("invalid_request", func(t *testing.T) {
		ctx := facade.NewContextWithUserID(context.Background(), "u1")
		_, err := AddTask(ctx, AddTaskRequest{})
		assert.Error(t, err)
	})

	t.Run("tx_get_multi_error", func(t *testing.T) {
		ctx := facade.NewContextWithUserID(context.Background(), "u1")
		mockTx := mock_dal.NewMockReadwriteTransaction(ctrl)
		mockTx.EXPECT().GetMulti(gomock.Any(), gomock.Any()).Return(errors.New("get multi error"))

		runMeetingWorker = func(ctx context.Context, userCtx facade.UserContext, request facade4meetingus.Request, recordFactory facade4meetingus.RecordFactory, worker facade4meetingus.Worker) error {
			key := dbo4meetingus.NewMeetingKey(spaceID, const4srumus.ExtensionID, meetingID)
			scrumRec := record.NewRecordWithData(key, &dbo4scrumus.Scrum{})
			return worker(ctx, mockTx, facade4meetingus.WorkerParams{
				SpaceWorkerParams: contactus4meetingus.NewSpaceWorkerParams(userCtx, spaceID),
				Meeting:           facade4meetingus.NewWorkerMeeting(key, scrumRec),
			})
		}

		_, err := AddTask(ctx, validReq)
		assert.EqualError(t, err, "get multi error")
	})

	t.Run("success_via_add_task", func(t *testing.T) {
		ctx := facade.NewContextWithUserID(context.Background(), "u1")
		mockTx := mock_dal.NewMockReadwriteTransaction(ctrl)
		mockTx.EXPECT().GetMulti(gomock.Any(), gomock.Any()).Return(nil)

		addTaskInTransaction = func(ctx context.Context, uid string, tx dal.ReadwriteTransaction, request AddTaskRequest, params facade4meetingus.WorkerParams) (*AddTaskResponse, error) {
			return &AddTaskResponse{}, nil
		}

		runMeetingWorker = func(ctx context.Context, userCtx facade.UserContext, request facade4meetingus.Request, recordFactory facade4meetingus.RecordFactory, worker facade4meetingus.Worker) error {
			key := dbo4meetingus.NewMeetingKey(spaceID, const4srumus.ExtensionID, meetingID)
			scrumRec := record.NewRecordWithData(key, &dbo4scrumus.Scrum{})
			return worker(ctx, mockTx, facade4meetingus.WorkerParams{
				SpaceWorkerParams: contactus4meetingus.NewSpaceWorkerParams(userCtx, spaceID),
				Meeting:           facade4meetingus.NewWorkerMeeting(key, scrumRec),
			})
		}

		resp, err := AddTask(ctx, validReq)
		assert.NoError(t, err)
		assert.NotNil(t, resp)
	})
}

func TestAddTaskInTransaction(t *testing.T) {
	ctrl := gomock.NewController(t)
	defer ctrl.Finish()

	origMeetingExists := meetingExists
	origUpdateLastScrum := updateLastScrumIDIfNeeded

	t.Cleanup(func() {
		meetingExists = origMeetingExists
		updateLastScrumIDIfNeeded = origUpdateLastScrum
	})

	const (
		spaceID   = "space1"
		meetingID = "2026-10-17"
		contactID = "c1"
	)

	setupParams := func(scrum *dbo4scrumus.Scrum, contacts map[string]*briefs4contactus.ContactBrief) facade4meetingus.WorkerParams {
		key := dbo4meetingus.NewMeetingKey(spaceID, const4srumus.ExtensionID, meetingID)
		scrumRec := record.NewRecordWithData(key, scrum)
		spaceParams := contactus4meetingus.NewSpaceWorkerParams(nil, spaceID)
		if contacts != nil {
			spaceParams.SpaceModuleEntry.Data.Contacts = contacts
		}
		return facade4meetingus.WorkerParams{
			SpaceWorkerParams: spaceParams,
			Meeting:           facade4meetingus.NewWorkerMeeting(key, scrumRec),
		}
	}

	t.Run("unknown_contact", func(t *testing.T) {
		params := setupParams(&dbo4scrumus.Scrum{}, nil)
		req := AddTaskRequest{
			TaskRequest: TaskRequest{ContactID: contactID},
		}
		_, err := addTaskInTransaction(context.Background(), "u1", nil, req, params)
		assert.EqualError(t, err, "unknown contact: c1")
	})

	t.Run("duplicate_task_id", func(t *testing.T) {
		scrum := &dbo4scrumus.Scrum{
			Statuses: dbo4scrumus.ScrumStatusByMember{
				contactID: &dbo4scrumus.MemberStatus{
					ByType: dbo4scrumus.TasksByType{
						"todo": dbo4scrumus.Tasks{{ID: "t1"}},
					},
				},
			},
		}
		params := setupParams(scrum, map[string]*briefs4contactus.ContactBrief{
			contactID: {Title: "Contact One", Type: briefs4contactus.ContactTypePerson},
		})
		req := AddTaskRequest{
			TaskRequest: TaskRequest{ContactID: contactID, Type: "todo", Task: "t1"},
		}
		resp, err := addTaskInTransaction(context.Background(), "u1", nil, req, params)
		assert.NoError(t, err)
		assert.Nil(t, resp)
	})

	t.Run("duplicate_task_empty_id_matching_title", func(t *testing.T) {
		scrum := &dbo4scrumus.Scrum{
			Statuses: dbo4scrumus.ScrumStatusByMember{
				contactID: &dbo4scrumus.MemberStatus{
					ByType: dbo4scrumus.TasksByType{
						"todo": dbo4scrumus.Tasks{{ID: "", Title: "Same Title"}},
					},
				},
			},
		}
		params := setupParams(scrum, map[string]*briefs4contactus.ContactBrief{
			contactID: {Title: "Contact One", Type: briefs4contactus.ContactTypePerson},
		})
		req := AddTaskRequest{
			TaskRequest: TaskRequest{ContactID: contactID, Type: "todo", Task: ""},
			Title:       "Same Title",
		}
		resp, err := addTaskInTransaction(context.Background(), "u1", nil, req, params)
		assert.NoError(t, err)
		assert.Nil(t, resp)
	})

	t.Run("meeting_exists_error", func(t *testing.T) {
		scrum := &dbo4scrumus.Scrum{}
		params := setupParams(scrum, map[string]*briefs4contactus.ContactBrief{
			contactID: {Title: "Contact One", Type: briefs4contactus.ContactTypePerson},
		})
		meetingExists = func(ctx context.Context, tx dal.ReadwriteTransaction, key *record.Key) (bool, error) {
			return false, errors.New("meeting exists error")
		}
		req := AddTaskRequest{
			TaskRequest: TaskRequest{ContactID: contactID, Type: "todo", Task: "t1"},
		}
		_, err := addTaskInTransaction(context.Background(), "u1", nil, req, params)
		assert.EqualError(t, err, "meeting exists error")
	})

	t.Run("update_last_scrum_id_error", func(t *testing.T) {
		scrum := &dbo4scrumus.Scrum{}
		params := setupParams(scrum, map[string]*briefs4contactus.ContactBrief{
			contactID: {Title: "Contact One", Type: briefs4contactus.ContactTypePerson},
		})
		meetingExists = func(ctx context.Context, tx dal.ReadwriteTransaction, key *record.Key) (bool, error) {
			return true, nil
		}
		updateLastScrumIDIfNeeded = func(ctx context.Context, tx dal.ReadwriteTransaction, params facade4meetingus.WorkerParams) error {
			return errors.New("update last scrum error")
		}
		req := AddTaskRequest{
			TaskRequest: TaskRequest{ContactID: contactID, Type: "todo", Task: "t1"},
		}
		_, err := addTaskInTransaction(context.Background(), "u1", nil, req, params)
		assert.EqualError(t, err, "update last scrum error")
	})

	t.Run("scrum_exists_update_risk_error", func(t *testing.T) {
		scrum := &dbo4scrumus.Scrum{}
		params := setupParams(scrum, map[string]*briefs4contactus.ContactBrief{
			contactID: {Title: "Contact One", Type: briefs4contactus.ContactTypePerson},
		})
		meetingExists = func(ctx context.Context, tx dal.ReadwriteTransaction, key *record.Key) (bool, error) {
			return true, nil
		}
		updateLastScrumIDIfNeeded = func(ctx context.Context, tx dal.ReadwriteTransaction, params facade4meetingus.WorkerParams) error {
			return nil
		}
		mockTx := mock_dal.NewMockReadwriteTransaction(ctrl)
		mockTx.EXPECT().Update(gomock.Any(), gomock.Any(), gomock.Any()).Return(errors.New("tx update error"))

		req := AddTaskRequest{
			TaskRequest: TaskRequest{ContactID: contactID, Type: "risk", Task: "t1"},
		}
		_, err := addTaskInTransaction(context.Background(), "u1", mockTx, req, params)
		assert.Error(t, err)
		assert.Contains(t, err.Error(), "failed to update scrum record")
	})

	t.Run("scrum_exists_update_qna_success", func(t *testing.T) {
		scrum := &dbo4scrumus.Scrum{}
		params := setupParams(scrum, map[string]*briefs4contactus.ContactBrief{
			contactID: {Title: "Contact One", Type: briefs4contactus.ContactTypePerson},
		})
		meetingExists = func(ctx context.Context, tx dal.ReadwriteTransaction, key *record.Key) (bool, error) {
			return true, nil
		}
		updateLastScrumIDIfNeeded = func(ctx context.Context, tx dal.ReadwriteTransaction, params facade4meetingus.WorkerParams) error {
			return nil
		}
		mockTx := mock_dal.NewMockReadwriteTransaction(ctrl)
		mockTx.EXPECT().Update(gomock.Any(), gomock.Any(), gomock.Any()).Return(nil)

		req := AddTaskRequest{
			TaskRequest: TaskRequest{ContactID: contactID, Type: "qna", Task: "t1"},
		}
		resp, err := addTaskInTransaction(context.Background(), "u1", mockTx, req, params)
		assert.NoError(t, err)
		assert.NotNil(t, resp)
	})

	t.Run("scrum_not_exists_validation_error", func(t *testing.T) {
		origRand := randInt31n
		t.Cleanup(func() { randInt31n = origRand })
		randInt31n = func(n int32) int32 { return 42 }

		scrum := &dbo4scrumus.Scrum{
			Statuses: dbo4scrumus.ScrumStatusByMember{
				contactID: &dbo4scrumus.MemberStatus{
					ByType: dbo4scrumus.TasksByType{
						"risk": dbo4scrumus.Tasks{{ID: "42", Title: "Different Title"}},
					},
				},
			},
			Meeting: dbo4meetingus.Meeting{
				Timer: &dbo4meetingus.Timer{
					Status: "bogus",
				},
			},
		}
		params := setupParams(scrum, map[string]*briefs4contactus.ContactBrief{
			contactID: {Title: "Contact One", Type: briefs4contactus.ContactTypePerson},
		})
		meetingExists = func(ctx context.Context, tx dal.ReadwriteTransaction, key *record.Key) (bool, error) {
			return false, nil
		}
		updateLastScrumIDIfNeeded = func(ctx context.Context, tx dal.ReadwriteTransaction, params facade4meetingus.WorkerParams) error {
			return nil
		}

		req := AddTaskRequest{
			TaskRequest: TaskRequest{ContactID: contactID, Type: "risk", Task: ""},
			Title:       "Valid title",
		}
		_, err := addTaskInTransaction(context.Background(), "u1", nil, req, params)
		assert.Error(t, err)
	})

	t.Run("scrum_not_exists_set_error", func(t *testing.T) {
		scrum := &dbo4scrumus.Scrum{}
		params := setupParams(scrum, map[string]*briefs4contactus.ContactBrief{
			contactID: {Title: "Contact One", Type: briefs4contactus.ContactTypePerson},
		})
		meetingExists = func(ctx context.Context, tx dal.ReadwriteTransaction, key *record.Key) (bool, error) {
			return false, nil
		}
		updateLastScrumIDIfNeeded = func(ctx context.Context, tx dal.ReadwriteTransaction, params facade4meetingus.WorkerParams) error {
			return nil
		}
		mockTx := mock_dal.NewMockReadwriteTransaction(ctrl)
		mockTx.EXPECT().Set(gomock.Any(), gomock.Any()).Return(errors.New("tx set error"))

		req := AddTaskRequest{
			TaskRequest: TaskRequest{ContactID: contactID, Type: "risk", Task: "t1"},
			Title:       "Valid title",
		}
		_, err := addTaskInTransaction(context.Background(), "u1", mockTx, req, params)
		assert.Error(t, err)
		assert.Contains(t, err.Error(), "failed to update scrum record")
	})

	t.Run("scrum_not_exists_set_success", func(t *testing.T) {
		scrum := &dbo4scrumus.Scrum{}
		params := setupParams(scrum, map[string]*briefs4contactus.ContactBrief{
			contactID: {Title: "Contact One", Type: briefs4contactus.ContactTypePerson},
		})
		meetingExists = func(ctx context.Context, tx dal.ReadwriteTransaction, key *record.Key) (bool, error) {
			return false, nil
		}
		updateLastScrumIDIfNeeded = func(ctx context.Context, tx dal.ReadwriteTransaction, params facade4meetingus.WorkerParams) error {
			return nil
		}
		mockTx := mock_dal.NewMockReadwriteTransaction(ctrl)
		mockTx.EXPECT().Set(gomock.Any(), gomock.Any()).Return(nil)

		req := AddTaskRequest{
			TaskRequest: TaskRequest{ContactID: contactID, Type: "todo", Task: "t1"},
			Title:       "Valid title",
		}
		resp, err := addTaskInTransaction(context.Background(), "u1", mockTx, req, params)
		assert.NoError(t, err)
		assert.NotNil(t, resp)
	})

	// The exact production failure (sneat.work, 2026-12-11): a company-space
	// member whose contactus brief has roles [member] posts the first task of
	// the day. The scrum materialised from the roster used to fail validation
	// with "user {id=...} is neither participant, spectator or excluded,
	// assigned roles: [member]"; the poster now takes part in the meeting.
	t.Run("member_only_roster_first_task_of_the_day", func(t *testing.T) {
		const posterUID = "mO4vbUKBOTd6F4FOLOpXyqhvg6W2"
		poster := &briefs4contactus.ContactBrief{Title: "Poster", Type: briefs4contactus.ContactTypePerson}
		poster.UserID = posterUID
		poster.Roles = []string{const4contactus.SpaceMemberRoleMember}

		scrum := &dbo4scrumus.Scrum{}
		scrum.UserIDs = []string{posterUID}
		scrum.AddContact(spaceID, contactID, &dbo4meetingus.MeetingMemberBrief{ContactBrief: *poster})
		require.ErrorContains(t, scrum.Validate(),
			"user {id=mO4vbUKBOTd6F4FOLOpXyqhvg6W2} is neither participant, spectator or excluded, assigned roles: [member]")

		params := setupParams(scrum, map[string]*briefs4contactus.ContactBrief{contactID: poster})
		meetingExists = func(ctx context.Context, tx dal.ReadwriteTransaction, key *record.Key) (bool, error) {
			return false, nil
		}
		updateLastScrumIDIfNeeded = func(ctx context.Context, tx dal.ReadwriteTransaction, params facade4meetingus.WorkerParams) error {
			return nil
		}
		mockTx := mock_dal.NewMockReadwriteTransaction(ctrl)
		mockTx.EXPECT().Set(gomock.Any(), gomock.Any()).Return(nil)

		req := AddTaskRequest{
			TaskRequest: TaskRequest{ContactID: contactID, Type: "done", Task: "t1"},
			Title:       "What has been done today",
		}
		resp, err := addTaskInTransaction(context.Background(), posterUID, mockTx, req, params)
		require.NoError(t, err)
		assert.NotNil(t, resp)
		_, m := scrum.GetContactBriefByID(spaceID, contactID)
		assert.True(t, m.HasRole(const4contactus.SpaceMemberRoleContributor))
		assert.Equal(t, []string{const4contactus.SpaceMemberRoleMember}, poster.Roles, "contactus brief untouched")
	})

	// Contactus writes a person contact with names and no title, as sneat.work's
	// did on 2026-12-11: the status member is titled from the names. (Fixtures
	// that set a Title hid this.)
	for _, tc := range []struct {
		name, wantTitle string
		names           *person.NameFields
	}{
		{name: "names_only_contact", wantTitle: "Standup Tester", names: &person.NameFields{FirstName: "Standup", LastName: "Tester"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			const posterUID = "u1"
			poster := &briefs4contactus.ContactBrief{Type: briefs4contactus.ContactTypePerson, Names: tc.names}
			poster.UserID = posterUID
			poster.Roles = []string{const4contactus.SpaceMemberRoleMember}

			scrum := &dbo4scrumus.Scrum{}
			params := setupParams(scrum, map[string]*briefs4contactus.ContactBrief{contactID: poster})
			meetingExists = func(ctx context.Context, tx dal.ReadwriteTransaction, key *record.Key) (bool, error) {
				return false, nil
			}
			updateLastScrumIDIfNeeded = func(ctx context.Context, tx dal.ReadwriteTransaction, params facade4meetingus.WorkerParams) error {
				return nil
			}
			mockTx := mock_dal.NewMockReadwriteTransaction(ctrl)
			mockTx.EXPECT().Set(gomock.Any(), gomock.Any()).Return(nil)

			req := AddTaskRequest{
				TaskRequest: TaskRequest{ContactID: contactID, Type: "done", Task: "t1"},
				Title:       "Shipped the standup fix",
			}
			_, err := addTaskInTransaction(context.Background(), posterUID, mockTx, req, params)
			require.NoError(t, err)
			assert.Equal(t, tc.wantTitle, scrum.Statuses[contactID].Member.Title)
		})
	}

	// A stored scrum: the poster, posting for another member, is not on its
	// roster yet; both become participants and the roster is written with the task.
	t.Run("scrum_exists_poster_joins_roster", func(t *testing.T) {
		const posterUID = "u2"
		member := &briefs4contactus.ContactBrief{Title: "Contact One", Type: briefs4contactus.ContactTypePerson}
		poster := &briefs4contactus.ContactBrief{Title: "Poster", Type: briefs4contactus.ContactTypePerson}
		poster.UserID = posterUID
		poster.Roles = []string{const4contactus.SpaceMemberRoleMember}

		scrum := &dbo4scrumus.Scrum{}
		params := setupParams(scrum, map[string]*briefs4contactus.ContactBrief{contactID: member, "c2": poster})
		meetingExists = func(ctx context.Context, tx dal.ReadwriteTransaction, key *record.Key) (bool, error) {
			return true, nil
		}
		updateLastScrumIDIfNeeded = func(ctx context.Context, tx dal.ReadwriteTransaction, params facade4meetingus.WorkerParams) error {
			return nil
		}
		var fields []string
		mockTx := mock_dal.NewMockReadwriteTransaction(ctrl)
		mockTx.EXPECT().Update(gomock.Any(), gomock.Any(), gomock.Any()).DoAndReturn(
			func(_ context.Context, _ *record.Key, updates []update.Update, _ ...dal.Precondition) error {
				for _, u := range updates {
					fields = append(fields, u.FieldName())
				}
				return nil
			})

		req := AddTaskRequest{
			TaskRequest: TaskRequest{ContactID: contactID, Type: "todo", Task: "t1"},
			Title:       "Plan",
		}
		_, err := addTaskInTransaction(context.Background(), posterUID, mockTx, req, params)
		require.NoError(t, err)
		assert.Subset(t, fields, []string{"userIDs", "contactIDs", "contacts"})
		assert.Equal(t, []string{posterUID}, scrum.UserIDs)
		for _, id := range []string{contactID, "c2"} {
			_, m := scrum.GetContactBriefByID(spaceID, id)
			require.NotNil(t, m, id)
			assert.True(t, m.HasRole(const4contactus.SpaceMemberRoleContributor), id)
		}
		require.NoError(t, scrum.Validate())
	})

}
