package api4retrospectus

import (
	"net/http"

	"github.com/sneat-co/meetingus/backend/retrospectus/facade4retrospectus"
	"github.com/sneat-co/sneat-go-core/apicore"
	"github.com/sneat-co/sneat-go-core/apicore/verify"
)

var finishRetrospective = facade4retrospectus.FinishRetrospective

// httpPostFinishRetrospective is an API endpoint that finishes a retrospective
func httpPostFinishRetrospective(w http.ResponseWriter, r *http.Request) {
	ctx, err := verifyRequest(w, r, verify.DefaultJsonWithAuthRequired)
	if err != nil {
		return
	}
	request := facade4retrospectus.RetroRequest{}
	if err = decodeRetroRequest(w, r, &request, &request); err != nil {
		return
	}
	response, err := finishRetrospective(ctx, request)
	apicore.ReturnJSON(ctx, w, r, http.StatusOK, err, response)
}
