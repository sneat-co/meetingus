package facade4scrumus

import (
	"testing"

	"github.com/sneat-co/sneat-ext-contracts/contactus/contactusmodels/briefs4contactus"
	"github.com/stretchr/testify/assert"
	"github.com/strongo/strongoapp/person"
)

func TestContactTitle(t *testing.T) {
	for _, tc := range []struct {
		name    string
		contact *briefs4contactus.ContactBrief
		want    string
	}{
		{name: "title", contact: &briefs4contactus.ContactBrief{Title: "Team Lead", Names: &person.NameFields{FirstName: "Ann"}}, want: "Team Lead"},
		{name: "names_only", contact: &briefs4contactus.ContactBrief{Names: &person.NameFields{FirstName: "Standup", LastName: "Tester"}}, want: "Standup Tester"},
		{name: "first_name_only", contact: &briefs4contactus.ContactBrief{Names: &person.NameFields{FirstName: "Ann"}}, want: "Ann"},
		{name: "blank_title", contact: &briefs4contactus.ContactBrief{Title: "  ", Names: &person.NameFields{FirstName: "Ann"}}, want: "Ann"},
		{name: "no_title_no_names", contact: &briefs4contactus.ContactBrief{}, want: ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			assert.Equal(t, tc.want, contactTitle(tc.contact))
		})
	}
}

func TestFullName(t *testing.T) {
	assert.Empty(t, fullName(nil))
	assert.Equal(t, "Stored Name", fullName(&person.NameFields{FullName: "Stored Name", FirstName: "Other"}))
	assert.Equal(t, "Standup Tester", fullName(&person.NameFields{FirstName: "Standup", LastName: "Tester"}))
}
