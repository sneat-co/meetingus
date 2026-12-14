package api4retrospectus

import (
	"encoding/json"
	"net/http"

	"github.com/sneat-co/meetingus/backend/facade4meetingus"
	"github.com/sneat-co/sneat-go-core/apicore"
	"github.com/sneat-co/sneat-go-core/facade"
)

// The Angular client (@sneat/ext-scrumspace-retrospectives, through the shared
// IMeetingRequest of @sneat/extension-meetingus-ui) names the meeting "meeting",
// while facade4meetingus.Request reads "meetingID". The timer and scrum
// endpoints already accept both (api4meetingus/api_timer.go,
// scrumus/api4scrumus/request_aliases.go); this does the same for every retro
// endpoint without changing the shared facade contract.

// meetingAliasBody decodes a retro request body and fills its MeetingID from
// "meeting" when "meetingID" is absent, before the request is validated.
type meetingAliasBody struct {
	request facade.Request
	meeting *facade4meetingus.Request
}

func (b *meetingAliasBody) UnmarshalJSON(data []byte) error {
	if err := json.Unmarshal(data, b.request); err != nil {
		return err
	}
	if b.meeting.MeetingID == "" {
		var alias struct {
			Meeting string `json:"meeting"`
		}
		if err := json.Unmarshal(data, &alias); err != nil {
			return err
		}
		b.meeting.MeetingID = alias.Meeting
	}
	return nil
}

func (b *meetingAliasBody) Validate() error {
	return b.request.Validate()
}

// decodeRetroRequest is apicore.DecodeRequestBody for a retro request whose
// embedded meeting request is meeting.
func decodeRetroRequest(w http.ResponseWriter, r *http.Request, request facade.Request, meeting *facade4meetingus.Request) error {
	return apicore.DecodeRequestBody(w, r, &meetingAliasBody{request: request, meeting: meeting})
}
