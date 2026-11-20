package daily4meetingus

import (
	"context"
	"net/http"

	p "github.com/sneat-co/meetingus/backend/provider4meetingus"
)

var _ p.ReceiveUpdater = (*Client)(nil)

// receivePermissions is one session's entry of an update-permissions body:
// the view-only permissions, receiving only the listed user ids. The same
// shape as a viewer token's permissions, so an update and a mint can never
// disagree about what a viewer is.
type receivePermissions struct {
	Presence bool          `json:"hasPresence"`
	Send     bool          `json:"canSend"`
	Admin    bool          `json:"canAdmin"`
	Receive  viewerReceive `json:"canReceive"`
}

// UpdateReceive sets what live view-only viewer sessions receive
// (POST /rooms/{room}/update-permissions, body {"data": {<session id>:
// {hasPresence: true, canSend: false, canAdmin: false, canReceive: {base:
// false, byUserId: from}}}}; docs rooms/session/update-permissions). It is
// a full-state, idempotent set: the same body may be sent any number of
// times, so it is retried like a read (transport failures, 5xx and 429),
// while every undetermined answer stays KindUnknownOutcome. Daily answers
// {"status":"sent"}; any other 2xx answer is KindUnknownOutcome. Session
// ids, a duplicate among them, more than p.MaxShowConnections of them, and
// the receive list are checked before any HTTP call.
//
// PROVISIONAL (testdata README item 48, receive-probe.sh): that the data
// key is the session id, whether an update replaces or merges a session's
// permissions (callers send every sender, so either works), and that the
// server enforces it.
func (c *Client) UpdateReceive(ctx context.Context, room string, sessionIDs []string, from p.ReceiveFrom) error {
	const op = "update_receive"
	if !c.group(room) || len(sessionIDs) == 0 || len(sessionIDs) > p.MaxShowConnections || from.Validate() != nil {
		return p.NewError(p.KindInvalidRequest, op, 0)
	}
	data := make(map[string]receivePermissions, len(sessionIDs))
	for _, id := range sessionIDs {
		if _, dup := data[id]; dup || !p.ValidOpaqueID(id) {
			return p.NewError(p.KindInvalidRequest, op, 0)
		}
		data[id] = receivePermissions{Presence: true, Receive: viewerReceive{ByUserID: from}}
	}
	return c.updatePermissions(ctx, op, room, data)
}

var _ p.SendRevoker = (*Client)(nil)

// revokeSendPermissions is one session's entry of a send revocation: only
// canSend, false. No other field is named, so the update cannot grant
// presence, admin or anything to receive.
type revokeSendPermissions struct {
	Send bool `json:"canSend"`
}

// RevokeSend stops live sessions sending (POST /rooms/{room}/update-permissions,
// body {"data": {<session id>: {"canSend": false}}}; docs
// rooms/session/update-permissions: data maps a participant (session) id to
// the permissions to modify, every field optional, canSend a boolean or a
// list of media). It names canSend only, so whether Daily merges the update
// into the session's permissions or replaces them, the session ends up
// sending nothing and gains nothing. It is idempotent, so it is retried like
// a read (transport failures, 5xx and 429), while every undetermined answer
// stays KindUnknownOutcome. Daily answers {"status":"sent"}; any other 2xx
// answer is KindUnknownOutcome. Session ids, a duplicate among them, and more
// than p.MaxEjectIDs of them are checked before any HTTP call.
//
// PROVISIONAL (testdata README item 48a): that a partial entry is merged
// (the docs mark every field optional but do not say omitted fields are
// kept; a replace would at worst also drop the session's presence or
// receive rights, never widen them), that the server stops the session's
// tracks, and what a session that is not live answers (Daily has not been
// seen to answer KindNotLive here: "sent" is success).
func (c *Client) RevokeSend(ctx context.Context, room string, sessionIDs ...string) error {
	const op = "revoke_send"
	if !c.group(room) || len(sessionIDs) == 0 || len(sessionIDs) > maxEjectIDs {
		return p.NewError(p.KindInvalidRequest, op, 0)
	}
	data := make(map[string]revokeSendPermissions, len(sessionIDs))
	for _, id := range sessionIDs {
		if _, dup := data[id]; dup || !p.ValidOpaqueID(id) {
			return p.NewError(p.KindInvalidRequest, op, 0)
		}
		data[id] = revokeSendPermissions{}
	}
	return c.updatePermissions(ctx, op, room, data)
}

// updatePermissions posts one update-permissions body ({"data": data}) as an
// idempotent set: retried like a read, confirmed only by {"status":"sent"}.
func (c *Client) updatePermissions(ctx context.Context, op, room string, data any) error {
	resp, err := send[struct {
		Status string `json:"status"`
	}](c, ctx, op, http.MethodPost, "/rooms/"+room+"/update-permissions", map[string]any{"data": data}, true, true)
	switch {
	case err != nil:
		return err
	case resp.Status != "sent":
		return p.NewError(p.KindUnknownOutcome, op, http.StatusOK)
	}
	return nil
}
