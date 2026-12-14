package api4retrospectus

import (
	"net/http"

	"github.com/sneat-co/meetingus/backend/retrospectus/facade4retrospectus"
	"github.com/sneat-co/sneat-go-core/apicore"
	"github.com/sneat-co/sneat-go-core/apicore/verify"
)

var moveRetroItem = facade4retrospectus.MoveRetroItem

// httpPostMoveRetroItem is an API endpoint that changes position of retrospective item
func httpPostMoveRetroItem(w http.ResponseWriter, r *http.Request) {
	ctx, err := verifyRequest(w, r, verify.DefaultJsonWithAuthRequired)
	if err != nil {
		return
	}
	request := facade4retrospectus.MoveRetroItemRequest{}
	if err = decodeRetroRequest(w, r, &request, &request.Request); err != nil {
		return
	}
	err = moveRetroItem(ctx, request)
	apicore.IfNoErrorReturnOK(ctx, w, r, err)
}
