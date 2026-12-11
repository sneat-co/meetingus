package dbo4meetingus

import (
	"testing"

	"github.com/sneat-co/sneat-ext-contracts/contactus/contactusmodels/briefs4contactus"
	"github.com/sneat-co/sneat-ext-contracts/contactus/contactusmodels/const4contactus"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

const rosterSpaceID = "sp1"

func contactBrief(userID string, roles ...string) *briefs4contactus.ContactBrief {
	b := &briefs4contactus.ContactBrief{}
	b.Type = briefs4contactus.ContactTypePerson
	b.Title = "Contact " + userID
	b.UserID = userID
	b.Roles = roles
	return b
}

// meetingWithMemberOnlyRoster is the record sneat.work wrote on 2026-12-11 for
// a company space: the space member copied from contactus with its space role
// [member] and no meeting role.
func meetingWithMemberOnlyRoster(uid string) *Meeting {
	m := &Meeting{}
	m.UserIDs = []string{uid}
	m.AddContact(rosterSpaceID, "c1", &MeetingMemberBrief{ContactBrief: *contactBrief(uid, const4contactus.SpaceMemberRoleMember)})
	return m
}

func TestMeeting_Validate_memberOnlyRosterReproducesProductionError(t *testing.T) {
	const uid = "mO4vbUKBOTd6F4FOLOpXyqhvg6W2"
	err := meetingWithMemberOnlyRoster(uid).Validate()
	require.Error(t, err)
	assert.Contains(t, err.Error(),
		"bad value for field [userIDs]: meeting record: user {id=mO4vbUKBOTd6F4FOLOpXyqhvg6W2} is neither participant, spectator or excluded, assigned roles: [member]")
}

func TestMeeting_RepairUserRoles_memberBecomesParticipant(t *testing.T) {
	const uid = "mO4vbUKBOTd6F4FOLOpXyqhvg6W2"
	m := meetingWithMemberOnlyRoster(uid)
	assert.True(t, m.RepairUserRoles(rosterSpaceID, nil))
	require.NoError(t, m.Validate())
	_, c := m.GetContactBriefByID(rosterSpaceID, "c1")
	assert.Equal(t, []string{const4contactus.SpaceMemberRoleMember, ParticipantRole}, c.Roles)
	assert.False(t, m.RepairUserRoles(rosterSpaceID, nil), "repair is idempotent")
}

func TestMeeting_RepairUserRoles(t *testing.T) {
	t.Run("keeps_existing_meeting_roles", func(t *testing.T) {
		m := &Meeting{}
		m.UserIDs = []string{"u1", "u2", "u3"}
		m.AddContact(rosterSpaceID, "c1", &MeetingMemberBrief{ContactBrief: *contactBrief("u1", ParticipantRole)})
		m.AddContact(rosterSpaceID, "c2", &MeetingMemberBrief{ContactBrief: *contactBrief("u2", const4contactus.SpaceMemberRoleSpectator)})
		m.AddContact(rosterSpaceID, "c3", &MeetingMemberBrief{ContactBrief: *contactBrief("u3", const4contactus.SpaceMemberRoleExcluded)})
		assert.False(t, m.RepairUserRoles(rosterSpaceID, nil))
		assert.NoError(t, m.Validate())
	})
	t.Run("skips_nil_and_userless_contacts", func(t *testing.T) {
		m := &Meeting{}
		m.AddContact(rosterSpaceID, "c1", nil)
		m.AddContact(rosterSpaceID, "c2", &MeetingMemberBrief{ContactBrief: *contactBrief("", const4contactus.SpaceMemberRoleMember)})
		assert.False(t, m.RepairUserRoles(rosterSpaceID, nil))
		_, c2 := m.GetContactBriefByID(rosterSpaceID, "c2")
		assert.False(t, c2.HasRole(ParticipantRole))
	})
	t.Run("lists_the_user_of_a_roster_contact", func(t *testing.T) {
		m := &Meeting{}
		m.AddContact(rosterSpaceID, "c1", &MeetingMemberBrief{ContactBrief: *contactBrief("u1", const4contactus.SpaceMemberRoleMember)})
		assert.True(t, m.RepairUserRoles(rosterSpaceID, nil))
		assert.Equal(t, []string{"u1"}, m.UserIDs)
		assert.NoError(t, m.Validate())
	})
	t.Run("adds_a_listed_user_from_lookup", func(t *testing.T) {
		m := &Meeting{}
		m.UserIDs = []string{"u1"}
		lookup := ContactLookupFromBriefs(map[string]*briefs4contactus.ContactBrief{
			"nil": nil,
			"c1":  contactBrief("u1", const4contactus.SpaceMemberRoleAdmin),
		})
		assert.True(t, m.RepairUserRoles(rosterSpaceID, lookup))
		assert.Equal(t, []string{"u1"}, m.UserIDs)
		_, c := m.GetContactBriefByID(rosterSpaceID, "c1")
		require.NotNil(t, c)
		assert.True(t, c.HasRole(ParticipantRole))
		assert.NoError(t, m.Validate())
	})
	t.Run("drops_a_user_with_no_contact", func(t *testing.T) {
		m := &Meeting{}
		m.UserIDs = []string{"u1", "u2"}
		m.AddContact(rosterSpaceID, "c1", &MeetingMemberBrief{ContactBrief: *contactBrief("u1", ParticipantRole)})
		lookup := ContactLookupFromBriefs(map[string]*briefs4contactus.ContactBrief{})
		assert.True(t, m.RepairUserRoles(rosterSpaceID, lookup))
		assert.Equal(t, []string{"u1"}, m.UserIDs)
		assert.NoError(t, m.Validate())
	})
}

func TestMeeting_EnsureParticipant(t *testing.T) {
	t.Run("adds_contact_as_participant_without_touching_source", func(t *testing.T) {
		source := contactBrief("u1", const4contactus.SpaceMemberRoleMember)
		source.Roles = append(make([]string, 0, 4), source.Roles...) // spare capacity: an in-place append would leak
		m := &Meeting{}
		assert.True(t, m.EnsureParticipant(rosterSpaceID, "c1", source))
		assert.Equal(t, []string{"u1"}, m.UserIDs)
		_, c := m.GetContactBriefByID(rosterSpaceID, "c1")
		assert.True(t, c.HasRole(ParticipantRole))
		assert.Equal(t, []string{const4contactus.SpaceMemberRoleMember}, source.Roles)
		assert.Equal(t, const4contactus.SpaceMemberRoleMember, source.Roles[:cap(source.Roles)][0])
		assert.Empty(t, source.Roles[:cap(source.Roles)][1])
		assert.NoError(t, m.Validate())
		assert.False(t, m.EnsureParticipant(rosterSpaceID, "c1", source), "already a participant")
	})
	t.Run("keeps_a_spectator_a_spectator", func(t *testing.T) {
		m := &Meeting{}
		m.UserIDs = []string{"u1"}
		m.AddContact(rosterSpaceID, "c1", &MeetingMemberBrief{ContactBrief: *contactBrief("u1", const4contactus.SpaceMemberRoleSpectator)})
		assert.False(t, m.EnsureParticipant(rosterSpaceID, "c1", contactBrief("u1", const4contactus.SpaceMemberRoleMember)))
		_, c := m.GetContactBriefByID(rosterSpaceID, "c1")
		assert.False(t, c.HasRole(ParticipantRole))
	})
	t.Run("lists_the_user_of_an_existing_participant", func(t *testing.T) {
		m := &Meeting{}
		m.AddContact(rosterSpaceID, "c1", &MeetingMemberBrief{ContactBrief: *contactBrief("u1", ParticipantRole)})
		assert.True(t, m.EnsureParticipant(rosterSpaceID, "c1", contactBrief("u1")))
		assert.Equal(t, []string{"u1"}, m.UserIDs)
	})
}

func TestMeeting_RosterUpdates(t *testing.T) {
	m := meetingWithMemberOnlyRoster("u1")
	updates := m.RosterUpdates()
	require.Len(t, updates, 3)
	names := make([]string, len(updates))
	for i, u := range updates {
		names[i] = u.FieldName()
	}
	assert.Equal(t, []string{"userIDs", "contactIDs", const4contactus.ContactsField}, names)
}

func TestMeeting_HasUnrosteredUser(t *testing.T) {
	m := meetingWithMemberOnlyRoster("u1")
	assert.False(t, m.HasUnrosteredUser())
	m.UserIDs = append(m.UserIDs, "u2")
	assert.True(t, m.HasUnrosteredUser())
}

// An empty user ID must never match a userless contact.
func TestRoster_emptyUserIDMatchesNoContact(t *testing.T) {
	lookup := ContactLookupFromBriefs(map[string]*briefs4contactus.ContactBrief{"c1": contactBrief("")})
	id, brief := lookup("")
	assert.Empty(t, id)
	assert.Nil(t, brief)

	m := &Meeting{}
	m.UserIDs = []string{""}
	m.AddContact(rosterSpaceID, "c1", &MeetingMemberBrief{ContactBrief: *contactBrief("")})
	assert.True(t, m.HasUnrosteredUser())
	assert.True(t, m.RepairUserRoles(rosterSpaceID, lookup))
	assert.Empty(t, m.UserIDs)
}

// A repair that changes nothing leaves userIDs as it found it, nil included.
func TestMeeting_RepairUserRoles_noOpKeepsNilUserIDs(t *testing.T) {
	m := &Meeting{}
	assert.False(t, m.RepairUserRoles(rosterSpaceID, nil))
	assert.Nil(t, m.UserIDs)
}
