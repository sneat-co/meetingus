package facade4meetingus

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/dal-go/dalgo/dal"
	"github.com/dal-go/dalgo/mocks/mock_dal"
	"github.com/dal-go/record"
	"github.com/dal-go/record/update"
	"github.com/sneat-co/meetingus/backend/const4meetingus"
	"github.com/sneat-co/meetingus/backend/dbo4meetingus"
	"github.com/sneat-co/sneat-core-modules/spaceus/dto4spaceus"
	"github.com/sneat-co/sneat-ext-contracts/contactus/contactusmodels/briefs4contactus"
	"github.com/sneat-co/sneat-ext-contracts/contactus/contactusmodels/const4contactus"
	"github.com/sneat-co/sneat-go-core/coretypes"
	"github.com/sneat-co/sneat-go-core/facade"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.uber.org/mock/gomock"
)

type recordFactory struct{}

func (recordFactory) ExtensionID() coretypes.ExtID {
	return const4meetingus.ExtensionID
}

func (recordFactory) NewRecordData() dbo4meetingus.MeetingInstance {
	return &dbo4meetingus.Meeting{}
}

type mockContextNoUser struct {
	facade.ContextWithUser
	ctx context.Context
}

func (m mockContextNoUser) User() facade.UserContext {
	return nil
}

func (m mockContextNoUser) Value(key any) any {
	return m.ctx.Value(key)
}

func TestToggleTimer_ValidationAndNilUser(t *testing.T) {
	ctx := facade.NewContextWithUserID(context.Background(), "user1")
	rf := recordFactory{}

	t.Run("nil_user", func(t *testing.T) {
		c := mockContextNoUser{ctx: context.Background()}
		_, err := ToggleTimer(c, ToggleParams{Params: Params{RecordFactory: rf}})
		assert.EqualError(t, err, "required parameter userCtx == nil")
	})

	t.Run("invalid_request", func(t *testing.T) {
		_, err := ToggleTimer(ctx, ToggleParams{
			Params:  Params{RecordFactory: rf},
			Request: ToggleTimerRequest{},
		})
		assert.Error(t, err)
		assert.Contains(t, err.Error(), "validation of MemberTimerRequest request failed")
	})
}

func TestToggleTimer_Operations(t *testing.T) {
	const (
		uid       = "user1"
		spaceID   = "space1"
		meetingID = "2026-10-17"
	)

	rf := recordFactory{}

	setupMockDB := func(t *testing.T, ctrl *gomock.Controller) (*mock_dal.MockBackend, *mock_dal.MockReadwriteTransaction) {
		db := mock_dal.NewMockBackend(ctrl)
		db.EXPECT().Adapter().Return(dal.NewAdapter("memory", "0")).AnyTimes()
		tx := mock_dal.NewMockReadwriteTransaction(ctrl)
		db.EXPECT().
			RunReadwriteTransaction(gomock.Any(), gomock.Any(), gomock.Any()).
			DoAndReturn(func(ctx context.Context, f func(context.Context, dal.ReadwriteTransaction) error, _ ...dal.TransactionOption) error {
				return f(ctx, tx)
			}).AnyTimes()
		return db, tx
	}

	t.Run("start_timer_new_meeting_insert_success", func(t *testing.T) {
		ctrl := gomock.NewController(t)
		defer ctrl.Finish()
		db, tx := setupMockDB(t, ctrl)

		meeting := &dbo4meetingus.Meeting{}
		origGetMeetingAndSpace := GetMeetingAndSpace
		t.Cleanup(func() { GetMeetingAndSpace = origGetMeetingAndSpace })

		meetingKey := dbo4meetingus.NewMeetingKey(spaceID, rf.ExtensionID(), meetingID)
		meetingRec := record.NewRecordWithData(meetingKey, meeting)
		meetingRec.SetError(record.ErrRecordNotFound) // not exists

		GetMeetingAndSpace = func(ctx context.Context, tx dal.ReadwriteTransaction, userCtx facade.UserContext, sID coretypes.SpaceID, mID string, rf RecordFactory) (WorkerParams, error) {
			return WorkerParams{
				SpaceWorkerParams: nil,
				Meeting: WorkerMeeting{
					workerItem: workerItem{
						Key:    meetingKey,
						Record: meetingRec,
					},
				},
			}, nil
		}

		tx.EXPECT().Insert(gomock.Any(), gomock.Any()).Return(nil)

		ctx := facade.NewContextWithUserID(facade.WithSneatDB(context.Background(), dal.NewDB(db)), uid)
		resp, err := ToggleTimer(ctx, ToggleParams{
			Params: Params{RecordFactory: rf},
			Request: ToggleTimerRequest{
				Operation: TimerOpStart,
				Member:    "member1",
				Request: Request{
					SpaceRequest: dto4spaceus.SpaceRequest{SpaceID: spaceID},
					MeetingID:    meetingID,
				},
			},
		})
		require.NoError(t, err)
		assert.Equal(t, TimerStatusActive, resp.Timer.Status)
		assert.Equal(t, "member1", resp.Timer.ActiveMemberID)
	})

	t.Run("start_timer_insert_error", func(t *testing.T) {
		ctrl := gomock.NewController(t)
		defer ctrl.Finish()
		db, tx := setupMockDB(t, ctrl)

		meeting := &dbo4meetingus.Meeting{}
		origGetMeetingAndSpace := GetMeetingAndSpace
		t.Cleanup(func() { GetMeetingAndSpace = origGetMeetingAndSpace })

		meetingKey := dbo4meetingus.NewMeetingKey(spaceID, rf.ExtensionID(), meetingID)
		meetingRec := record.NewRecordWithData(meetingKey, meeting)
		meetingRec.SetError(record.ErrRecordNotFound)

		GetMeetingAndSpace = func(ctx context.Context, tx dal.ReadwriteTransaction, userCtx facade.UserContext, sID coretypes.SpaceID, mID string, rf RecordFactory) (WorkerParams, error) {
			return WorkerParams{
				Meeting: WorkerMeeting{
					workerItem: workerItem{
						Key:    meetingKey,
						Record: meetingRec,
					},
				},
			}, nil
		}

		tx.EXPECT().Insert(gomock.Any(), gomock.Any()).Return(errors.New("insert error"))

		ctx := facade.NewContextWithUserID(facade.WithSneatDB(context.Background(), dal.NewDB(db)), uid)
		_, err := ToggleTimer(ctx, ToggleParams{
			Params: Params{RecordFactory: rf},
			Request: ToggleTimerRequest{
				Operation: TimerOpStart,
				Request: Request{
					SpaceRequest: dto4spaceus.SpaceRequest{SpaceID: spaceID},
					MeetingID:    meetingID,
				},
			},
		})
		assert.Error(t, err)
		assert.Contains(t, err.Error(), "failed to create scrum record")
	})

	t.Run("start_timer_already_active_same_member", func(t *testing.T) {
		ctrl := gomock.NewController(t)
		defer ctrl.Finish()
		db, _ := setupMockDB(t, ctrl)

		meeting := &dbo4meetingus.Meeting{
			Timer: &dbo4meetingus.Timer{
				Status:         TimerStatusActive,
				ActiveMemberID: "member1",
				At:             time.Now().Add(-10 * time.Second),
			},
		}
		origGetMeetingAndSpace := GetMeetingAndSpace
		t.Cleanup(func() { GetMeetingAndSpace = origGetMeetingAndSpace })

		meetingKey := dbo4meetingus.NewMeetingKey(spaceID, rf.ExtensionID(), meetingID)
		meetingRec := record.NewRecordWithData(meetingKey, meeting)
		meetingRec.SetError(nil)

		GetMeetingAndSpace = func(ctx context.Context, tx dal.ReadwriteTransaction, userCtx facade.UserContext, sID coretypes.SpaceID, mID string, rf RecordFactory) (WorkerParams, error) {
			return WorkerParams{
				Meeting: WorkerMeeting{
					workerItem: workerItem{
						Key:    meetingKey,
						Record: meetingRec,
					},
				},
			}, nil
		}

		ctx := facade.NewContextWithUserID(facade.WithSneatDB(context.Background(), dal.NewDB(db)), uid)
		resp, err := ToggleTimer(ctx, ToggleParams{
			Params: Params{RecordFactory: rf},
			Request: ToggleTimerRequest{
				Operation: TimerOpStart,
				Member:    "member1",
				Request: Request{
					SpaceRequest: dto4spaceus.SpaceRequest{SpaceID: spaceID},
					MeetingID:    meetingID,
				},
			},
		})
		require.NoError(t, err)
		assert.Equal(t, TimerStatusActive, resp.Timer.Status)
	})

	t.Run("start_timer_switch_member", func(t *testing.T) {
		ctrl := gomock.NewController(t)
		defer ctrl.Finish()
		db, tx := setupMockDB(t, ctrl)

		meeting := &dbo4meetingus.Meeting{
			Timer: &dbo4meetingus.Timer{
				Status:         TimerStatusActive,
				ActiveMemberID: "member1",
				At:             time.Now().Add(-10 * time.Second),
			},
		}
		origGetMeetingAndSpace := GetMeetingAndSpace
		t.Cleanup(func() { GetMeetingAndSpace = origGetMeetingAndSpace })

		meetingKey := dbo4meetingus.NewMeetingKey(spaceID, rf.ExtensionID(), meetingID)
		meetingRec := record.NewRecordWithData(meetingKey, meeting)
		meetingRec.SetError(nil)

		GetMeetingAndSpace = func(ctx context.Context, tx dal.ReadwriteTransaction, userCtx facade.UserContext, sID coretypes.SpaceID, mID string, rf RecordFactory) (WorkerParams, error) {
			return WorkerParams{
				Meeting: WorkerMeeting{
					workerItem: workerItem{
						Key:    meetingKey,
						Record: meetingRec,
					},
				},
			}, nil
		}

		tx.EXPECT().Update(gomock.Any(), gomock.Any(), gomock.Any()).Return(nil)

		ctx := facade.NewContextWithUserID(facade.WithSneatDB(context.Background(), dal.NewDB(db)), uid)
		resp, err := ToggleTimer(ctx, ToggleParams{
			Params: Params{RecordFactory: rf},
			Request: ToggleTimerRequest{
				Operation: TimerOpStart,
				Member:    "member2",
				Request: Request{
					SpaceRequest: dto4spaceus.SpaceRequest{SpaceID: spaceID},
					MeetingID:    meetingID,
				},
			},
		})
		require.NoError(t, err)
		assert.Equal(t, "member2", resp.Timer.ActiveMemberID)
		assert.True(t, resp.Timer.SecondsByMember["member1"] > 0)
	})

	t.Run("pause_timer_active", func(t *testing.T) {
		ctrl := gomock.NewController(t)
		defer ctrl.Finish()
		db, tx := setupMockDB(t, ctrl)

		meeting := &dbo4meetingus.Meeting{
			Timer: &dbo4meetingus.Timer{
				Status:         TimerStatusActive,
				ActiveMemberID: "member1",
				At:             time.Now().Add(-5 * time.Second),
			},
		}
		origGetMeetingAndSpace := GetMeetingAndSpace
		t.Cleanup(func() { GetMeetingAndSpace = origGetMeetingAndSpace })

		meetingKey := dbo4meetingus.NewMeetingKey(spaceID, rf.ExtensionID(), meetingID)
		meetingRec := record.NewRecordWithData(meetingKey, meeting)
		meetingRec.SetError(nil)

		GetMeetingAndSpace = func(ctx context.Context, tx dal.ReadwriteTransaction, userCtx facade.UserContext, sID coretypes.SpaceID, mID string, rf RecordFactory) (WorkerParams, error) {
			return WorkerParams{
				Meeting: WorkerMeeting{
					workerItem: workerItem{
						Key:    meetingKey,
						Record: meetingRec,
					},
				},
			}, nil
		}

		tx.EXPECT().Update(gomock.Any(), gomock.Any(), gomock.Any()).Return(nil)

		ctx := facade.NewContextWithUserID(facade.WithSneatDB(context.Background(), dal.NewDB(db)), uid)
		resp, err := ToggleTimer(ctx, ToggleParams{
			Params: Params{RecordFactory: rf},
			Request: ToggleTimerRequest{
				Operation: TimerOpPause,
				Request: Request{
					SpaceRequest: dto4spaceus.SpaceRequest{SpaceID: spaceID},
					MeetingID:    meetingID,
				},
			},
		})
		require.NoError(t, err)
		assert.Equal(t, TimerStatusPaused, resp.Timer.Status)
		assert.Equal(t, "", resp.Timer.ActiveMemberID)
		assert.True(t, resp.Timer.ElapsedSeconds > 0)
	})

	t.Run("stop_timer_active", func(t *testing.T) {
		ctrl := gomock.NewController(t)
		defer ctrl.Finish()
		db, tx := setupMockDB(t, ctrl)

		meeting := &dbo4meetingus.Meeting{
			Timer: &dbo4meetingus.Timer{
				Status:         TimerStatusActive,
				ActiveMemberID: "",
				At:             time.Now(),
			},
		}
		origGetMeetingAndSpace := GetMeetingAndSpace
		t.Cleanup(func() { GetMeetingAndSpace = origGetMeetingAndSpace })

		meetingKey := dbo4meetingus.NewMeetingKey(spaceID, rf.ExtensionID(), meetingID)
		meetingRec := record.NewRecordWithData(meetingKey, meeting)
		meetingRec.SetError(nil)

		GetMeetingAndSpace = func(ctx context.Context, tx dal.ReadwriteTransaction, userCtx facade.UserContext, sID coretypes.SpaceID, mID string, rf RecordFactory) (WorkerParams, error) {
			return WorkerParams{
				Meeting: WorkerMeeting{
					workerItem: workerItem{
						Key:    meetingKey,
						Record: meetingRec,
					},
				},
			}, nil
		}

		tx.EXPECT().Update(gomock.Any(), gomock.Any(), gomock.Any()).Return(nil)

		ctx := facade.NewContextWithUserID(facade.WithSneatDB(context.Background(), dal.NewDB(db)), uid)
		resp, err := ToggleTimer(ctx, ToggleParams{
			Params: Params{RecordFactory: rf},
			Request: ToggleTimerRequest{
				Operation: TimerOpStop,
				Request: Request{
					SpaceRequest: dto4spaceus.SpaceRequest{SpaceID: spaceID},
					MeetingID:    meetingID,
				},
			},
		})
		require.NoError(t, err)
		assert.Equal(t, TimerStatusStopped, resp.Timer.Status)
	})

	t.Run("stop_timer_not_active", func(t *testing.T) {
		ctrl := gomock.NewController(t)
		defer ctrl.Finish()
		db, _ := setupMockDB(t, ctrl)

		meeting := &dbo4meetingus.Meeting{
			Timer: &dbo4meetingus.Timer{
				Status: TimerStatusStopped,
			},
		}
		origGetMeetingAndSpace := GetMeetingAndSpace
		t.Cleanup(func() { GetMeetingAndSpace = origGetMeetingAndSpace })

		meetingKey := dbo4meetingus.NewMeetingKey(spaceID, rf.ExtensionID(), meetingID)
		meetingRec := record.NewRecordWithData(meetingKey, meeting)
		meetingRec.SetError(nil)

		GetMeetingAndSpace = func(ctx context.Context, tx dal.ReadwriteTransaction, userCtx facade.UserContext, sID coretypes.SpaceID, mID string, rf RecordFactory) (WorkerParams, error) {
			return WorkerParams{
				Meeting: WorkerMeeting{
					workerItem: workerItem{
						Key:    meetingKey,
						Record: meetingRec,
					},
				},
			}, nil
		}

		ctx := facade.NewContextWithUserID(facade.WithSneatDB(context.Background(), dal.NewDB(db)), uid)
		resp, err := ToggleTimer(ctx, ToggleParams{
			Params: Params{RecordFactory: rf},
			Request: ToggleTimerRequest{
				Operation: TimerOpStop,
				Request: Request{
					SpaceRequest: dto4spaceus.SpaceRequest{SpaceID: spaceID},
					MeetingID:    meetingID,
				},
			},
		})
		require.NoError(t, err)
		assert.Equal(t, TimerStatusStopped, resp.Timer.Status)
	})

	// A meeting whose timer never ran: stopping it changes nothing and the
	// response carries no timer (it used to carry an empty one, which failed
	// the response validation).
	t.Run("stop_timer_never_started", func(t *testing.T) {
		ctrl := gomock.NewController(t)
		defer ctrl.Finish()
		db, _ := setupMockDB(t, ctrl)

		meetingKey := dbo4meetingus.NewMeetingKey(spaceID, rf.ExtensionID(), meetingID)
		meetingRec := record.NewRecordWithData(meetingKey, &dbo4meetingus.Meeting{})
		meetingRec.SetError(nil)
		origGetMeetingAndSpace := GetMeetingAndSpace
		t.Cleanup(func() { GetMeetingAndSpace = origGetMeetingAndSpace })
		GetMeetingAndSpace = func(ctx context.Context, tx dal.ReadwriteTransaction, userCtx facade.UserContext, sID coretypes.SpaceID, mID string, rf RecordFactory) (WorkerParams, error) {
			return WorkerParams{Meeting: NewWorkerMeeting(meetingKey, meetingRec)}, nil
		}

		ctx := facade.NewContextWithUserID(facade.WithSneatDB(context.Background(), dal.NewDB(db)), uid)
		resp, err := ToggleTimer(ctx, ToggleParams{
			Params: Params{RecordFactory: rf},
			Request: ToggleTimerRequest{
				Operation: TimerOpStop,
				Request: Request{
					SpaceRequest: dto4spaceus.SpaceRequest{SpaceID: spaceID},
					MeetingID:    meetingID,
				},
			},
		})
		require.NoError(t, err)
		assert.Nil(t, resp.Timer)
		assert.NoError(t, resp.Validate())
	})

	// A scrum stored with a member-only roster (sneat.work, 2026-12-11) is
	// repaired, and the repair is written with the timer.
	t.Run("start_timer_repairs_stored_roster", func(t *testing.T) {
		ctrl := gomock.NewController(t)
		defer ctrl.Finish()
		db, tx := setupMockDB(t, ctrl)

		meeting := &dbo4meetingus.Meeting{}
		meeting.UserIDs = []string{uid}
		member := &dbo4meetingus.MeetingMemberBrief{}
		member.Type = briefs4contactus.ContactTypePerson
		member.Title = "Member"
		member.UserID = uid
		member.Roles = []string{const4contactus.SpaceMemberRoleMember}
		meeting.AddContact(spaceID, "c1", member)

		meetingKey := dbo4meetingus.NewMeetingKey(spaceID, rf.ExtensionID(), meetingID)
		meetingRec := record.NewRecordWithData(meetingKey, meeting)
		meetingRec.SetError(nil)
		origGetMeetingAndSpace := GetMeetingAndSpace
		t.Cleanup(func() { GetMeetingAndSpace = origGetMeetingAndSpace })
		GetMeetingAndSpace = func(ctx context.Context, tx dal.ReadwriteTransaction, userCtx facade.UserContext, sID coretypes.SpaceID, mID string, rf RecordFactory) (WorkerParams, error) {
			return WorkerParams{Meeting: NewWorkerMeeting(meetingKey, meetingRec)}, nil
		}
		var written []string
		tx.EXPECT().Update(gomock.Any(), gomock.Any(), gomock.Any()).DoAndReturn(
			func(_ context.Context, _ *record.Key, updates []update.Update, _ ...dal.Precondition) error {
				for _, u := range updates {
					written = append(written, u.FieldName())
				}
				return nil
			})

		ctx := facade.NewContextWithUserID(facade.WithSneatDB(context.Background(), dal.NewDB(db)), uid)
		resp, err := ToggleTimer(ctx, ToggleParams{
			Params: Params{RecordFactory: rf},
			Request: ToggleTimerRequest{
				Operation: TimerOpStart,
				Request: Request{
					SpaceRequest: dto4spaceus.SpaceRequest{SpaceID: spaceID},
					MeetingID:    meetingID,
				},
			},
		})
		require.NoError(t, err)
		assert.Equal(t, TimerStatusActive, resp.Timer.Status)
		assert.Equal(t, []string{"timer", "userIDs", "contactIDs", "contacts"}, written)
		assert.True(t, member.HasRole(const4contactus.SpaceMemberRoleContributor))
	})

	// A listed user with no roster contact needs the contactus record; a failed
	// read fails the toggle rather than dropping the user.
	t.Run("start_timer_roster_contactus_read_error", func(t *testing.T) {
		ctrl := gomock.NewController(t)
		defer ctrl.Finish()
		db, tx := setupMockDB(t, ctrl)

		meeting := &dbo4meetingus.Meeting{}
		meeting.UserIDs = []string{uid}
		meetingKey := dbo4meetingus.NewMeetingKey(spaceID, rf.ExtensionID(), meetingID)
		meetingRec := record.NewRecordWithData(meetingKey, meeting)
		meetingRec.SetError(nil)
		origGetMeetingAndSpace := GetMeetingAndSpace
		t.Cleanup(func() { GetMeetingAndSpace = origGetMeetingAndSpace })
		GetMeetingAndSpace = func(ctx context.Context, tx dal.ReadwriteTransaction, userCtx facade.UserContext, sID coretypes.SpaceID, mID string, rf RecordFactory) (WorkerParams, error) {
			return WorkerParams{Meeting: NewWorkerMeeting(meetingKey, meetingRec)}, nil
		}
		tx.EXPECT().Get(gomock.Any(), gomock.Any()).Return(errors.New("contactus unavailable"))

		ctx := facade.NewContextWithUserID(facade.WithSneatDB(context.Background(), dal.NewDB(db)), uid)
		_, err := ToggleTimer(ctx, ToggleParams{
			Params: Params{RecordFactory: rf},
			Request: ToggleTimerRequest{
				Operation: TimerOpStart,
				Request: Request{
					SpaceRequest: dto4spaceus.SpaceRequest{SpaceID: spaceID},
					MeetingID:    meetingID,
				},
			},
		})
		require.ErrorContains(t, err, "contactus unavailable")
	})

	t.Run("unknown_operation", func(t *testing.T) {
		ctrl := gomock.NewController(t)
		defer ctrl.Finish()
		db, _ := setupMockDB(t, ctrl)

		meeting := &dbo4meetingus.Meeting{}
		origGetMeetingAndSpace := GetMeetingAndSpace
		t.Cleanup(func() { GetMeetingAndSpace = origGetMeetingAndSpace })

		meetingKey := dbo4meetingus.NewMeetingKey(spaceID, rf.ExtensionID(), meetingID)
		meetingRec := record.NewRecordWithData(meetingKey, meeting)
		meetingRec.SetError(nil)

		GetMeetingAndSpace = func(ctx context.Context, tx dal.ReadwriteTransaction, userCtx facade.UserContext, sID coretypes.SpaceID, mID string, rf RecordFactory) (WorkerParams, error) {
			return WorkerParams{
				Meeting: WorkerMeeting{
					workerItem: workerItem{
						Key:    meetingKey,
						Record: meetingRec,
					},
				},
			}, nil
		}

		ctx := facade.NewContextWithUserID(facade.WithSneatDB(context.Background(), dal.NewDB(db)), uid)
		_, err := ToggleTimer(ctx, ToggleParams{
			Params: Params{RecordFactory: rf},
			Request: ToggleTimerRequest{
				Operation: "invalid_operation",
				Request: Request{
					SpaceRequest: dto4spaceus.SpaceRequest{SpaceID: spaceID},
					MeetingID:    meetingID,
				},
			},
		})
		assert.Error(t, err)
		assert.Contains(t, err.Error(), "unknown timer operation")
	})

	t.Run("before_safe_error", func(t *testing.T) {
		ctrl := gomock.NewController(t)
		defer ctrl.Finish()
		db, _ := setupMockDB(t, ctrl)

		meeting := &dbo4meetingus.Meeting{}
		origGetMeetingAndSpace := GetMeetingAndSpace
		t.Cleanup(func() { GetMeetingAndSpace = origGetMeetingAndSpace })

		meetingKey := dbo4meetingus.NewMeetingKey(spaceID, rf.ExtensionID(), meetingID)
		meetingRec := record.NewRecordWithData(meetingKey, meeting)
		meetingRec.SetError(nil)

		GetMeetingAndSpace = func(ctx context.Context, tx dal.ReadwriteTransaction, userCtx facade.UserContext, sID coretypes.SpaceID, mID string, rf RecordFactory) (WorkerParams, error) {
			return WorkerParams{
				Meeting: WorkerMeeting{
					workerItem: workerItem{
						Key:    meetingKey,
						Record: meetingRec,
					},
				},
			}, nil
		}

		ctx := facade.NewContextWithUserID(facade.WithSneatDB(context.Background(), dal.NewDB(db)), uid)
		_, err := ToggleTimer(ctx, ToggleParams{
			Params: Params{
				RecordFactory: rf,
				BeforeSafe: func(ctx context.Context, tx dal.ReadwriteTransaction, workerParams WorkerParams) error {
					return errors.New("before safe error")
				},
			},
			Request: ToggleTimerRequest{
				Operation: TimerOpStart,
				Request: Request{
					SpaceRequest: dto4spaceus.SpaceRequest{SpaceID: spaceID},
					MeetingID:    meetingID,
				},
			},
		})
		assert.EqualError(t, err, "before safe error")
	})

	t.Run("record_validation_error", func(t *testing.T) {
		ctrl := gomock.NewController(t)
		defer ctrl.Finish()
		db, _ := setupMockDB(t, ctrl)

		// A roster no repair can settle: a user both participant and spectator.
		meeting := &dbo4meetingus.Meeting{}
		meeting.UserIDs = []string{uid}
		conflicted := &dbo4meetingus.MeetingMemberBrief{}
		conflicted.Type = briefs4contactus.ContactTypePerson
		conflicted.Title = "Conflicted"
		conflicted.UserID = uid
		conflicted.Roles = []string{const4contactus.SpaceMemberRoleContributor, const4contactus.SpaceMemberRoleSpectator}
		meeting.AddContact(spaceID, "c1", conflicted)
		origGetMeetingAndSpace := GetMeetingAndSpace
		t.Cleanup(func() { GetMeetingAndSpace = origGetMeetingAndSpace })

		meetingKey := dbo4meetingus.NewMeetingKey(spaceID, rf.ExtensionID(), meetingID)
		mockRec := record.NewRecordWithData(meetingKey, meeting)
		mockRec.SetError(nil)

		GetMeetingAndSpace = func(ctx context.Context, tx dal.ReadwriteTransaction, userCtx facade.UserContext, sID coretypes.SpaceID, mID string, rf RecordFactory) (WorkerParams, error) {
			return WorkerParams{
				Meeting: WorkerMeeting{
					workerItem: workerItem{
						Key:    meetingKey,
						Record: mockRec,
					},
				},
			}, nil
		}

		ctx := facade.NewContextWithUserID(facade.WithSneatDB(context.Background(), dal.NewDB(db)), uid)
		_, err := ToggleTimer(ctx, ToggleParams{
			Params: Params{RecordFactory: rf},
			Request: ToggleTimerRequest{
				Operation: TimerOpStart,
				Request: Request{
					SpaceRequest: dto4spaceus.SpaceRequest{SpaceID: spaceID},
					MeetingID:    meetingID,
				},
			},
		})
		assert.Error(t, err)
		assert.Contains(t, err.Error(), "meeting record validation failed")
	})

	t.Run("update_error", func(t *testing.T) {
		ctrl := gomock.NewController(t)
		defer ctrl.Finish()
		db, tx := setupMockDB(t, ctrl)

		meeting := &dbo4meetingus.Meeting{}
		origGetMeetingAndSpace := GetMeetingAndSpace
		t.Cleanup(func() { GetMeetingAndSpace = origGetMeetingAndSpace })

		meetingKey := dbo4meetingus.NewMeetingKey(spaceID, rf.ExtensionID(), meetingID)
		meetingRec := record.NewRecordWithData(meetingKey, meeting)
		meetingRec.SetError(nil)

		GetMeetingAndSpace = func(ctx context.Context, tx dal.ReadwriteTransaction, userCtx facade.UserContext, sID coretypes.SpaceID, mID string, rf RecordFactory) (WorkerParams, error) {
			return WorkerParams{
				Meeting: WorkerMeeting{
					workerItem: workerItem{
						Key:    meetingKey,
						Record: meetingRec,
					},
				},
			}, nil
		}

		tx.EXPECT().Update(gomock.Any(), gomock.Any(), gomock.Any()).Return(errors.New("update error"))

		ctx := facade.NewContextWithUserID(facade.WithSneatDB(context.Background(), dal.NewDB(db)), uid)
		_, err := ToggleTimer(ctx, ToggleParams{
			Params: Params{RecordFactory: rf},
			Request: ToggleTimerRequest{
				Operation: TimerOpStart,
				Request: Request{
					SpaceRequest: dto4spaceus.SpaceRequest{SpaceID: spaceID},
					MeetingID:    meetingID,
				},
			},
		})
		assert.Error(t, err)
		assert.Contains(t, err.Error(), "failed to update meeting record")
	})
}
