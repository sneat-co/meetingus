package provider4meetingus

import "context"

// ReceiveFrom is what a view-only viewer (TokenRequest.ViewOnly) may receive:
// a provider user id (UserID(alias, slot)) maps to whether that participant's
// camera, microphone and screen reach the viewer. A user id absent from the
// map may NOT be received: the viewer's default is to receive nobody, so a
// participant the caller did not list (someone backstage, a person who joined
// after the list was built) is never shown to a viewer by omission.
//
// Callers list every sending participant they know of, true for the people on
// air and an explicit false for the others, so the list means the same thing
// whether the provider replaces a viewer's permissions or merges an update
// into them (daily4meetingus testdata README, receive questions).
type ReceiveFrom map[string]bool

// Validate checks a non-nil map of at most MaxShowConnections entries whose
// keys are all provider user ids (see SplitUserID). An empty map is valid:
// the viewer receives nobody.
func (r ReceiveFrom) Validate() error {
	if r == nil || len(r) > MaxShowConnections {
		return NewError(KindInvalidRequest, "validate_receive", 0)
	}
	for id := range r {
		if _, _, ok := SplitUserID(id); !ok {
			return NewError(KindInvalidRequest, "validate_receive", 0)
		}
	}
	return nil
}

// ReceiveUpdater is an optional Transport capability: it changes what live
// view-only viewer connections receive, without them reconnecting.
//
// UpdateReceive sets, for every given provider session (1..MaxShowConnections,
// each a viewer's session as Presence lists it), the view-only permissions
// with from as the receive list: present, never sending, never admin. It is a
// full-state set and idempotent, so it may be retried and sent again by any
// number of writers; the last one applied wins, so callers verify after
// sending. Errors follow Transport's three classes; an answer the provider
// does not confirm is KindUnknownOutcome. A room that has no call is
// KindNotFound.
type ReceiveUpdater interface {
	UpdateReceive(ctx context.Context, room string, sessionIDs []string, from ReceiveFrom) error
}

// SendRevoker is an optional Transport capability: it stops live sessions
// publishing camera, microphone and screen, without them reconnecting
// (founder ruling L68, 2026-11-20: a guest who withdraws broadcast consent,
// or is taken off stage, stops sending BEFORE the room writes it).
//
// RevokeSend sets, for every given provider session (1..MaxEjectIDs, each as
// Presence lists it), "may not send", leaving its presence and what it
// receives as they are. It only ever narrows: it never grants a right, so it
// may be retried and sent again by any number of writers. A session that is
// no longer live is nothing to revoke: a provider that can tell answers
// KindNotLive, which callers read as done. A room that has no call is
// KindNotFound (nobody is sending). Other errors follow Transport's three
// classes; an answer the provider does not confirm is KindUnknownOutcome.
//
// The revocation lasts for the session only: a rejoin with a new entry
// token sends again if that token lets it. Entry tokens are the caller's
// to withhold.
type SendRevoker interface {
	RevokeSend(ctx context.Context, room string, sessionIDs ...string) error
}
