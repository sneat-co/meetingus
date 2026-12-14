package api4retrospectus

import (
	"net/http"
	"testing"

	"github.com/stretchr/testify/assert"
)

func TestRegisterHttpRoutes(t *testing.T) {
	routes := make(map[string]bool)
	handle := func(method, path string, handler http.HandlerFunc) {
		routes[method+":"+path] = true
	}
	RegisterHttpRoutes(handle)

	expectedRoutes := []string{
		"POST:/v0/retrospective/toggle_meeting_timer",
		"POST:/v0/retrospective/toggle_member_timer",
		"POST:/v0/retrospective/start_retrospective",
		"POST:/v0/retrospective/start_retro_review",
		"POST:/v0/retrospective/finish_retrospective",
		"POST:/v0/retrospective/vote_item",
		"POST:/v0/retrospective/add_retro_item",
		"POST:/v0/retrospective/delete_retro_item",
		"POST:/v0/retrospective/move_retro_item",
		"POST:/v0/retrospective/fix_counts",
	}

	for _, route := range expectedRoutes {
		assert.True(t, routes[route], "Route %s should be registered", route)
	}
	// Every retro route verifies a JSON body, and the client posts one to each
	// (retrospective.service.ts). A GET or DELETE here would need body-less
	// verify options, as scrum's delete_task did (sneat.work, 2026-12-11).
	assert.Len(t, routes, len(expectedRoutes), "an unlisted route: check its method and verify options")
}
