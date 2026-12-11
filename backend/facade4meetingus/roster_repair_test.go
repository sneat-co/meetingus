package facade4meetingus

import (
	"context"
	"errors"
	"testing"

	"github.com/dal-go/dalgo/mocks/mock_dal"
	"github.com/dal-go/record"
	"github.com/sneat-co/meetingus/backend/contactus4meetingus"
	"github.com/sneat-co/meetingus/backend/dbo4meetingus"
	"github.com/sneat-co/sneat-ext-contracts/contactus/contactusmodels/briefs4contactus"
	"github.com/sneat-co/sneat-ext-contracts/contactus/contactusmodels/const4contactus"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.uber.org/mock/gomock"
)

func TestRepairStoredRoster(t *testing.T) {
	const spaceID = "space1"

	rosterMember := func(userID string, roles ...string) *dbo4meetingus.MeetingMemberBrief {
		m := &dbo4meetingus.MeetingMemberBrief{}
		m.Type = briefs4contactus.ContactTypePerson
		m.Title = "Member " + userID
		m.UserID = userID
		m.Roles = roles
		return m
	}

	// A meeting written before participant roles existed: u1 is on the roster
	// with a space role only; u2, a space admin, is listed with no roster contact.
	legacyMeeting := func() *dbo4meetingus.Meeting {
		m := &dbo4meetingus.Meeting{}
		m.UserIDs = []string{"u1", "u2"}
		m.AddContact(spaceID, "c1", rosterMember("u1", const4contactus.SpaceMemberRoleMember))
		return m
	}

	t.Run("every_listed_user_on_roster_reads_nothing", func(t *testing.T) {
		ctrl := gomock.NewController(t)
		tx := mock_dal.NewMockReadwriteTransaction(ctrl) // no Get expected
		m := legacyMeeting()
		m.UserIDs = []string{"u1"}
		changed, err := RepairStoredRoster(context.Background(), tx, spaceID, m)
		require.NoError(t, err)
		assert.True(t, changed)
		require.NoError(t, m.Validate())
	})

	t.Run("listed_user_with_space_contact_is_kept_as_participant", func(t *testing.T) {
		ctrl := gomock.NewController(t)
		tx := mock_dal.NewMockReadwriteTransaction(ctrl)
		tx.EXPECT().Get(gomock.Any(), gomock.Any()).DoAndReturn(func(_ context.Context, r record.Record) error {
			assert.Equal(t, contactus4meetingus.NewSpaceEntry(spaceID).Key.String(), r.Key().String())
			r.SetError(nil)
			admin := &briefs4contactus.ContactBrief{}
			admin.Type = briefs4contactus.ContactTypePerson
			admin.Title = "Admin"
			admin.UserID = "u2"
			admin.Roles = []string{const4contactus.SpaceMemberRoleAdmin}
			r.Data().(*contactus4meetingus.SpaceContacts).Contacts = map[string]*briefs4contactus.ContactBrief{"c2": admin}
			return nil
		})
		m := legacyMeeting()
		changed, err := RepairStoredRoster(context.Background(), tx, spaceID, m)
		require.NoError(t, err)
		assert.True(t, changed)
		assert.Equal(t, []string{"u1", "u2"}, m.UserIDs)
		require.NoError(t, m.Validate())
	})

	t.Run("listed_user_with_no_contactus_record_is_dropped", func(t *testing.T) {
		ctrl := gomock.NewController(t)
		tx := mock_dal.NewMockReadwriteTransaction(ctrl)
		tx.EXPECT().Get(gomock.Any(), gomock.Any()).DoAndReturn(func(_ context.Context, r record.Record) error {
			r.SetError(record.ErrRecordNotFound)
			return record.ErrRecordNotFound
		})
		m := legacyMeeting()
		changed, err := RepairStoredRoster(context.Background(), tx, spaceID, m)
		require.NoError(t, err)
		assert.True(t, changed)
		assert.Equal(t, []string{"u1"}, m.UserIDs)
		require.NoError(t, m.Validate())
	})

	t.Run("contactus_read_error", func(t *testing.T) {
		ctrl := gomock.NewController(t)
		tx := mock_dal.NewMockReadwriteTransaction(ctrl)
		tx.EXPECT().Get(gomock.Any(), gomock.Any()).Return(errors.New("db down"))
		m := legacyMeeting()
		changed, err := RepairStoredRoster(context.Background(), tx, spaceID, m)
		require.ErrorContains(t, err, "db down")
		assert.False(t, changed)
		assert.Equal(t, []string{"u1", "u2"}, m.UserIDs, "nothing is dropped on a failed read")
	})
}
