package api4retrospectus

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/sneat-co/meetingus/backend/retrospectus/facade4retrospectus"
	"github.com/sneat-co/sneat-go-core/apicore/verify"
	"github.com/sneat-co/sneat-go-core/facade"
	"github.com/stretchr/testify/assert"
)

// The client posts "meeting" (IMeetingRequest); every retro endpoint must reach
// its facade with MeetingID set from it.
func TestRetroEndpointsAcceptMeetingAlias(t *testing.T) {
	origVerify := verifyRequest
	origAdd, origDelete, origFix, origMove := addRetroItem, deleteRetroItem, fixCounts, moveRetroItem
	origFinish, origStartReview, origStart, origVote := finishRetrospective, startRetroReview, startRetrospective, voteItem
	t.Cleanup(func() {
		verifyRequest = origVerify
		addRetroItem, deleteRetroItem, fixCounts, moveRetroItem = origAdd, origDelete, origFix, origMove
		finishRetrospective, startRetroReview, startRetrospective, voteItem = origFinish, origStartReview, origStart, origVote
	})
	verifyRequest = func(w http.ResponseWriter, r *http.Request, options verify.RequestOptions) (facade.ContextWithUser, error) {
		return facade.NewContextWithUserID(r.Context(), "u1"), nil
	}

	var got string
	addRetroItem = func(ctx facade.ContextWithUser, request facade4retrospectus.AddRetroItemRequest) (facade4retrospectus.AddRetroItemResponse, error) {
		got = request.MeetingID
		return facade4retrospectus.AddRetroItemResponse{}, nil
	}
	deleteRetroItem = func(ctx facade.ContextWithUser, request facade4retrospectus.RetroItemRequest) error {
		got = request.MeetingID
		return nil
	}
	fixCounts = func(ctx facade.ContextWithUser, request facade4retrospectus.FixCountsRequest) error {
		got = request.MeetingID
		return nil
	}
	moveRetroItem = func(ctx facade.ContextWithUser, request facade4retrospectus.MoveRetroItemRequest) error {
		got = request.MeetingID
		return nil
	}
	finishRetrospective = func(ctx facade.ContextWithUser, request facade4retrospectus.RetroRequest) (facade4retrospectus.RetrospectiveResponse, error) {
		got = request.MeetingID
		return facade4retrospectus.RetrospectiveResponse{}, nil
	}
	startRetroReview = func(ctx facade.ContextWithUser, request facade4retrospectus.RetroRequest) (facade4retrospectus.RetrospectiveResponse, error) {
		got = request.MeetingID
		return facade4retrospectus.RetrospectiveResponse{}, nil
	}
	startRetrospective = func(ctx facade.ContextWithUser, request facade4retrospectus.StartRetrospectiveRequest) (*facade4retrospectus.RetrospectiveResponse, bool, error) {
		got = request.MeetingID
		return &facade4retrospectus.RetrospectiveResponse{}, true, nil
	}
	voteItem = func(ctx facade.ContextWithUser, request facade4retrospectus.VoteItemRequest) error {
		got = request.MeetingID
		return nil
	}

	cases := []struct {
		name    string
		handler http.HandlerFunc
		body    string
	}{
		{"add_retro_item", httpPostAddRetroItem, `{"spaceID":"s1","meeting":"upcoming","type":"good","title":"t"}`},
		{"delete_retro_item", httpPostDeleteRetroItem, `{"spaceID":"s1","meeting":"upcoming","type":"good","item":"i1"}`},
		{"fix_counts", httpPostFixCounts, `{"spaceID":"s1","meeting":"upcoming"}`},
		{"move_retro_item", httpPostMoveRetroItem, `{"spaceID":"s1","meeting":"upcoming","item":"i1","from":{"parent":"good","index":0},"to":{"parent":"bad","index":0}}`},
		{"finish_retrospective", httpPostFinishRetrospective, `{"spaceID":"s1","meeting":"upcoming"}`},
		{"start_retro_review", httpPostStartRetroReview, `{"spaceID":"s1","meeting":"upcoming"}`},
		{"start_retrospective", httpPostStartRetrospective, `{"spaceID":"s1","meeting":"upcoming"}`},
		{"vote_item", httpPostVoteItem, `{"spaceID":"s1","meeting":"upcoming","type":"good","item":"i1","points":1}`},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			got = ""
			w := httptest.NewRecorder()
			r := httptest.NewRequest(http.MethodPost, "/", bytes.NewBufferString(c.body))
			r.Header.Set("Content-Type", "application/json")
			c.handler(w, r)
			assert.Less(t, w.Code, 300, w.Body.String())
			assert.Equal(t, "upcoming", got)
		})
	}

	t.Run("meetingID_wins", func(t *testing.T) {
		got = ""
		w := httptest.NewRecorder()
		r := httptest.NewRequest(http.MethodPost, "/", bytes.NewBufferString(`{"spaceID":"s1","meetingID":"2026-12-14","meeting":"upcoming"}`))
		r.Header.Set("Content-Type", "application/json")
		httpPostFinishRetrospective(w, r)
		assert.Equal(t, "2026-12-14", got)
	})

	t.Run("wrongly_typed_field_is_rejected", func(t *testing.T) {
		got = ""
		w := httptest.NewRecorder()
		r := httptest.NewRequest(http.MethodPost, "/", bytes.NewBufferString(`{"spaceID":5,"meeting":"upcoming"}`))
		r.Header.Set("Content-Type", "application/json")
		httpPostFinishRetrospective(w, r)
		assert.Equal(t, http.StatusBadRequest, w.Code)
		assert.Empty(t, got)
	})

	t.Run("non_string_meeting_is_rejected", func(t *testing.T) {
		got = ""
		w := httptest.NewRecorder()
		r := httptest.NewRequest(http.MethodPost, "/", bytes.NewBufferString(`{"spaceID":"s1","meeting":5}`))
		r.Header.Set("Content-Type", "application/json")
		httpPostFinishRetrospective(w, r)
		assert.Equal(t, http.StatusBadRequest, w.Code)
		assert.Empty(t, got)
	})
}
