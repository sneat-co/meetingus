package meetingusext

import (
	"net/http"

	"github.com/sneat-co/meetingus/backend/const4meetingus"
	"github.com/sneat-co/sneat-go-core/extension"
)

func Module() extension.Config {
	return extension.NewExtension(const4meetingus.ExtensionID,
		extension.RegisterRoutes(func(handle extension.HTTPHandleFunc) {
			handle(http.MethodPost, "/meetingus/about", func(writer http.ResponseWriter, request *http.Request) {
				_, _ = writer.Write([]byte("meetingus"))
			})
		}),
	)
}
