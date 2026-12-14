package retrospectusext

import (
	"testing"

	"github.com/sneat-co/meetingus/backend/retrospectus/const4retrospectus"
	"github.com/sneat-co/sneat-go-core/extension"
)

func TestModule(t *testing.T) {
	m := Extension()
	extension.AssertExtension(t, m, extension.Expected{
		ExtID:         const4retrospectus.ExtensionID,
		HandlersCount: 10,
		DelayersCount: 0,
	})
}
