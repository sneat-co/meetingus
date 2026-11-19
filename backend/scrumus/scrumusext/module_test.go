package scrumusext

import (
	"testing"

	"github.com/sneat-co/meetingus/backend/scrumus/const4srumus"
	"github.com/sneat-co/sneat-go-core/extension"
)

func TestModule(t *testing.T) {
	m := Extension()
	extension.AssertExtension(t, m, extension.Expected{
		ExtID:         const4srumus.ExtensionID,
		HandlersCount: 10,
		DelayersCount: 0,
	})
}
