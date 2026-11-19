package retrospectusext

import (
	"github.com/sneat-co/meetingus/backend/retrospectus/api4retrospectus"
	"github.com/sneat-co/meetingus/backend/retrospectus/const4retrospectus"
	"github.com/sneat-co/sneat-go-core/extension"
)

func Extension() extension.Config {
	return extension.NewExtension(const4retrospectus.ExtensionID, extension.RegisterRoutes(api4retrospectus.RegisterHttpRoutes))
}
