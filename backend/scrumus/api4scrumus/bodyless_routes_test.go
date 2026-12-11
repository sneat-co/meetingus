package api4scrumus

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/sneat-co/meetingus/backend/scrumus/facade4scrumus"
	"github.com/sneat-co/sneat-go-core/apicore"
	"github.com/sneat-co/sneat-go-core/apicore/verify"
	"github.com/sneat-co/sneat-go-core/facade"
	"github.com/sneat-co/sneat-go-core/sneatauth"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// The client sends GET and DELETE scrum requests with their parameters in the
// query and no body. Every such route must verify with no minimum content
// length; the handler tests' verify mock ignores options, so this checks them.
func TestBodylessRoutesRequireNoBody(t *testing.T) {
	oldVerify := apicore.VerifyRequestAndCreateUserContext
	t.Cleanup(func() { apicore.VerifyRequestAndCreateUserContext = oldVerify })

	var checked int
	RegisterHttpRoutes(func(method, path string, handler http.HandlerFunc) {
		if method != http.MethodGet && method != http.MethodDelete {
			return
		}
		var got verify.RequestOptions
		apicore.VerifyRequestAndCreateUserContext = func(w http.ResponseWriter, r *http.Request, options verify.RequestOptions) (facade.ContextWithUser, error) {
			got = options
			return nil, errors.New("stop after verification")
		}
		handler(httptest.NewRecorder(), httptest.NewRequest(method, path, nil))
		require.NotNil(t, got, "%s %s did not verify the request", method, path)
		assert.Zero(t, got.MinimumContentLength(), "%s %s requires a body the client does not send", method, path)
		assert.True(t, got.AuthenticationRequired(), "%s %s must still require a signed-in user", method, path)
		checked++
	})
	assert.Equal(t, 2, checked, "GET /v0/scrum and DELETE /v0/scrum/delete_task")
}

// The live failure, through the real request verification: a body-less DELETE
// got 400 "'Content-Length' should be greater then 2, got 0".
func TestHttpDeleteTask_bodylessDeleteThroughRealVerification(t *testing.T) {
	oldToken := apicore.GetAuthTokenFromHttpRequest
	oldDeleteTask := deleteTask
	t.Cleanup(func() {
		apicore.GetAuthTokenFromHttpRequest = oldToken
		deleteTask = oldDeleteTask
	})
	apicore.GetAuthTokenFromHttpRequest = func(r *http.Request, authRequired bool) (*sneatauth.Token, error) {
		return &sneatauth.Token{UID: "u1"}, nil
	}
	var deleted facade4scrumus.DeleteTaskRequest
	deleteTask = func(ctx facade.ContextWithUser, request facade4scrumus.DeleteTaskRequest) error {
		deleted = request
		return nil
	}

	today := time.Now().Format("2006-01-02")
	r := httptest.NewRequest(http.MethodDelete, "/v0/scrum/delete_task?space=s1&date="+today+"&member=at&type=done&id=rfPcbFabx", nil)
	w := httptest.NewRecorder()
	httpDeleteTask(w, r)

	assert.Equal(t, http.StatusOK, w.Code, w.Body.String())
	assert.Equal(t, "rfPcbFabx", deleted.Task)
	assert.Equal(t, "done", deleted.Type)
}
