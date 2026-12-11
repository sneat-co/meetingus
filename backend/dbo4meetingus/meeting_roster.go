package dbo4meetingus

import (
	"slices"

	"github.com/dal-go/record/update"
	"github.com/sneat-co/sneat-ext-contracts/contactus/contactusmodels/briefs4contactus"
	"github.com/sneat-co/sneat-ext-contracts/contactus/contactusmodels/const4contactus"
	"github.com/sneat-co/sneat-go-core/coretypes"
)

// A meeting roster reuses contactus contact briefs, so a brief carries two kinds
// of roles: the contact's SPACE roles copied from contactus (member, admin, ...)
// and its MEETING role. Validate requires every entry of userIDs to hold exactly
// one meeting role: participant (contributor), spectator or excluded. Copying a
// contactus brief alone yields only space roles -- a company-space member is an
// ordinary contact with roles [member] -- which is how scrums were written with
// users that are "neither participant, spectator or excluded".

// ParticipantRole is the meeting role of a contact who takes part in a meeting.
const ParticipantRole = const4contactus.SpaceMemberRoleContributor

// ContactLookup finds the space contact linked to a user: its contact ID and
// brief, or a nil brief if the user has no contact in the space.
type ContactLookup = func(userID string) (contactID string, brief *briefs4contactus.ContactBrief)

// ContactLookupFromBriefs returns a ContactLookup over a space's contact briefs
// (e.g. the contactus space record's Contacts).
func ContactLookupFromBriefs(contacts map[string]*briefs4contactus.ContactBrief) ContactLookup {
	return func(userID string) (string, *briefs4contactus.ContactBrief) {
		if userID == "" {
			return "", nil
		}
		for id, brief := range contacts {
			if brief != nil && brief.UserID == userID {
				return id, brief
			}
		}
		return "", nil
	}
}

// hasMeetingRole reports whether a roster contact holds a meeting role.
func hasMeetingRole(m *MeetingMemberBrief) bool {
	return m.HasRole(ParticipantRole) ||
		m.HasRole(const4contactus.SpaceMemberRoleSpectator) ||
		m.HasRole(const4contactus.SpaceMemberRoleExcluded)
}

// makeParticipant gives a roster contact the participant role unless it already
// holds a meeting role. Roles are cloned first: a brief copied by value from a
// contactus record shares its Roles backing array, and appending in place would
// write the meeting role into the contactus record.
func makeParticipant(m *MeetingMemberBrief) bool {
	if hasMeetingRole(m) {
		return false
	}
	m.Roles = append(slices.Clone(m.Roles), ParticipantRole)
	return true
}

// rosterContactByUserID returns the roster contact linked to a user, or nil.
func (v *Meeting) rosterContactByUserID(userID string) *MeetingMemberBrief {
	if userID == "" {
		return nil
	}
	for _, m := range v.Contacts {
		if m != nil && m.UserID == userID {
			return m
		}
	}
	return nil
}

// addUserID adds a user ID once.
func (v *Meeting) addUserID(userID string) bool {
	if userID == "" || v.HasUserID(userID) {
		return false
	}
	v.UserIDs = append(slices.Clone(v.UserIDs), userID)
	return true
}

// HasUnrosteredUser reports whether userIDs lists a user with no roster
// contact: RepairUserRoles needs a ContactLookup to keep such a user.
func (v *Meeting) HasUnrosteredUser() bool {
	for _, uid := range v.UserIDs {
		if v.rosterContactByUserID(uid) == nil {
			return true
		}
	}
	return false
}

// EnsureParticipant puts a space contact on the meeting roster as a participant
// and its user, if any, into userIDs. A contact already on the roster keeps the
// meeting role it holds (a spectator or an excluded member stays so); one with
// only space roles is made a participant. The source brief is not modified.
// It reports whether the meeting changed.
func (v *Meeting) EnsureParticipant(spaceID coretypes.SpaceID, contactID string, contact *briefs4contactus.ContactBrief) (changed bool) {
	_, m := v.GetContactBriefByID(spaceID, contactID)
	if m == nil {
		m = &MeetingMemberBrief{ContactBrief: *contact}
		v.AddContact(spaceID, contactID, m)
		changed = true
	}
	if makeParticipant(m) {
		changed = true
	}
	if v.addUserID(m.UserID) {
		changed = true
	}
	return changed
}

// RepairUserRoles restores the invariant Validate checks -- every entry of
// userIDs has a roster contact holding a meeting role -- on a meeting that was
// stored or materialised without it:
//   - a roster contact linked to a user that holds only space roles is made a
//     participant, and its user is listed if missing;
//   - a listed user with no roster contact is added as a participant from
//     lookup (when given) or, with no contact to carry a role, dropped from userIDs.
//
// Pass a nil lookup only when HasUnrosteredUser is false or the space's
// contacts were checked: with none, every unrostered user is dropped.
//
// It reports whether the meeting changed; RosterUpdates persists the result.
func (v *Meeting) RepairUserRoles(spaceID coretypes.SpaceID, lookup ContactLookup) (changed bool) {
	for _, m := range v.Contacts {
		if m == nil || m.UserID == "" {
			continue
		}
		if makeParticipant(m) {
			changed = true
		}
		if v.addUserID(m.UserID) {
			changed = true
		}
	}
	userIDs := make([]string, 0, len(v.UserIDs))
	dropped := false
	for _, uid := range v.UserIDs {
		if v.rosterContactByUserID(uid) != nil {
			userIDs = append(userIDs, uid)
			continue
		}
		if lookup != nil {
			if contactID, brief := lookup(uid); brief != nil {
				v.EnsureParticipant(spaceID, contactID, brief)
				userIDs = append(userIDs, uid)
				changed = true
				continue
			}
		}
		dropped = true // a user with no contact can hold no meeting role
	}
	if dropped {
		v.UserIDs = userIDs
		changed = true
	}
	return changed
}

// RosterUpdates returns updates that persist the meeting's roster fields
// (userIDs, contactIDs and contacts) as whole fields, so they never overlap
// another update's field path.
func (v *Meeting) RosterUpdates() []update.Update {
	return []update.Update{
		update.ByFieldName("userIDs", v.UserIDs),
		update.ByFieldName("contactIDs", v.ContactIDs),
		update.ByFieldName(const4contactus.ContactsField, v.Contacts),
	}
}
