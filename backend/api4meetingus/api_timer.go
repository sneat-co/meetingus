package api4meetingus

import (
	"net/http"
	"strings"

	"github.com/sneat-co/meetingus/backend/facade4meetingus"
	"github.com/sneat-co/sneat-core-modules/spaceus/dto4spaceus"
	"github.com/sneat-co/sneat-go-core/apicore"
	"github.com/sneat-co/sneat-go-core/apicore/verify"
	"github.com/sneat-co/sneat-go-core/coretypes"
	"github.com/strongo/validation"
)

var toggleTimer = facade4meetingus.ToggleTimer

// ToggleMeetingTimer switches meeting timer
func ToggleMeetingTimer(params facade4meetingus.Params) func(w http.ResponseWriter, r *http.Request) {
	return toggleTimerEndpoint(params, nil)
}

// ToggleMemberTimer switches person timer
func ToggleMemberTimer(params facade4meetingus.Params) func(w http.ResponseWriter, r *http.Request) {
	return toggleTimerEndpoint(params, func(request facade4meetingus.ToggleTimerRequest) error {
		if strings.TrimSpace(request.Member) == "" {
			return validation.NewErrRecordIsMissingRequiredField("members")
		}
		return nil
	})
}

func toggleTimerEndpoint(params facade4meetingus.Params, requestValidator func(request facade4meetingus.ToggleTimerRequest) error) func(w http.ResponseWriter, r *http.Request) {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx, err := apicore.VerifyRequestAndCreateUserContext(w, r, verify.DefaultJsonWithAuthRequired)
		if err != nil {
			return
		}
		var body toggleTimerBody
		if err = apicore.DecodeRequestBody(w, r, &body); err != nil {
			return
		}
		request := body.toRequest()
		if requestValidator != nil {
			if err = requestValidator(request); err != nil {
				apicore.ReturnError(ctx, w, r, err)
				return
			}
		}
		response, err := toggleTimer(ctx, facade4meetingus.ToggleParams{Params: params, Request: request})
		if err == nil {
			if err = response.Validate(); err != nil {
				apicore.ReturnError(ctx, w, r, err)
				return
			}
		}
		apicore.ReturnJSON(ctx, w, r, http.StatusOK, err, response)

	}
}

// toggleTimerBody is the wire body of the toggle timer endpoints. The Angular
// Timer (@sneat/extension-meetingus-ui) posts
//
//	{ "spaceID": ..., "meeting": ..., "operation": ..., "member": ... }
//
// while facade4meetingus.ToggleTimerRequest names the fields "meetingID" and
// "members"; decoding the body straight into it lost the meeting ID and every
// toggle failed validation. Both spellings are accepted, the canonical first.
type toggleTimerBody struct {
	SpaceID   coretypes.SpaceID `json:"spaceID"`
	MeetingID string            `json:"meetingID"`
	Meeting   string            `json:"meeting"`
	Operation string            `json:"operation"`
	Members   string            `json:"members"`
	Member    string            `json:"member"`
}

// Validate satisfies facade.Request for apicore.DecodeRequestBody; the mapped
// request is validated by the facade.
func (toggleTimerBody) Validate() error { return nil }

func (v toggleTimerBody) toRequest() facade4meetingus.ToggleTimerRequest {
	request := facade4meetingus.ToggleTimerRequest{
		Request: facade4meetingus.Request{
			SpaceRequest: dto4spaceus.SpaceRequest{SpaceID: v.SpaceID},
			MeetingID:    v.MeetingID,
		},
		Operation: v.Operation,
		Member:    v.Members,
	}
	if request.MeetingID == "" {
		request.MeetingID = v.Meeting
	}
	if request.Member == "" {
		request.Member = v.Member
	}
	return request
}
