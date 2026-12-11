package facade4scrumus

import (
	"strings"

	"github.com/sneat-co/sneat-ext-contracts/contactus/contactusmodels/briefs4contactus"
	"github.com/strongo/strongoapp/person"
)

// contactTitle is a space contact's display title: its title, else its full
// name. Contactus writes a person contact with names and no title, so a member
// title copied from Title alone is empty (or blank) and fails validation (add_task 500 on
// sneat.work, 2026-12-11). ContactBrief.GetTitle is not used: it dereferences
// nil Names.
func contactTitle(c *briefs4contactus.ContactBrief) string {
	if strings.TrimSpace(c.Title) != "" {
		return c.Title
	}
	return fullName(c.Names)
}

// fullName is a person's full name, composed from its parts when FullName is
// not stored, or "" when there are no names.
func fullName(names *person.NameFields) string {
	if names == nil {
		return ""
	}
	return names.GetFullName()
}
