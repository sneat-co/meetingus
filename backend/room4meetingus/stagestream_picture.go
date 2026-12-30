package room4meetingus

import (
	"context"
	"errors"

	c "github.com/sneat-co/meetingus/backend/contract4meetingus"
	p "github.com/sneat-co/meetingus/backend/provider4meetingus"
)

// Looking after a running stream from any process. SendPicture and StopPortrait
// neither read nor change what this StageStream remembers about streams, and
// they stop nothing but the portrait stream that StopPortrait names. So a
// process that did not start the stream may call them, and does not become
// responsible for it. (Sync, SetBanner, SetLayoutPreset and SetQuestionFocus are
// for the process that started or resumed the stream: elsewhere they stop the
// portrait as a precaution, and the whole stream when an update fails.)
//
// They do not wait for Start and Sync, which hold one lock for every meeting
// while the provider answers. The caller makes one call at a time for one
// meeting, in this process, and reads the stage and the consents again after
// SendPicture: an older picture of another process can still arrive later.

// StreamFeedState is what became of the picture on one stream.
type StreamFeedState string

const (
	// StreamFeedNotSent: nothing was sent to it. Its last picture stays.
	StreamFeedNotSent StreamFeedState = ""
	// StreamFeedSent: the provider accepted it, which is not yet "on air".
	StreamFeedSent StreamFeedState = "sent"
	// StreamFeedRefused: the provider surely did not apply it
	// (p.DefinitelyNotApplied). Its last picture stays.
	StreamFeedRefused StreamFeedState = "refused"
	// StreamFeedUnknown: it may show this picture or its last one.
	StreamFeedUnknown StreamFeedState = "unknown"
)

// StreamFeed is SendPicture's answer for one stream; Err is the provider's.
type StreamFeed struct {
	State StreamFeedState
	Err   error
}

// SentPicture is SendPicture's answer. Only a stream that is StreamFeedSent
// shows Shown and nobody else. Any other keeps, or may keep, a picture that this
// process does not know: it can hold somebody who must no longer be on air. So a
// person is out of a stream's picture only when that stream is StreamFeedSent
// and they are not in Shown.
type SentPicture struct {
	Room      string   // the provider room name
	Rev       int      // the stage revision it was built from
	Shown     []string // user ids in the picture, in stage order; nil: no picture was built
	Missing   []string // on-air user ids with no connection the provider lists
	Removed   []string // on-air user ids left out: they may not, or no longer, be shown
	Landscape StreamFeed
	Portrait  StreamFeed
}

// SendPicture sends the room's stored stage with a complete look to a running
// stream, landscape first and then, when plan has a Portrait, the portrait
// stream, also when landscape failed. It never stops a stream, whatever fails.
//
// The look is all of plan's Preset, Mark, FooterBand, Labels, Banner and
// backgrounds, and question for p.StreamLayoutQuestion; what is left out is
// switched off. Destinations and sizes are not used. A background must be the
// one the stream was started with: an update only switches the image on or off,
// so a URL for a stream that was started with a colour alone names an image the
// provider was never given.
//
// People are chosen as for Sync (OnAirLayout). When that finds nobody to show
// the error is ErrNothingOnAir and nothing is sent, because an empty list could
// let the provider show every camera. The last picture then stays on air. It can
// hold anybody who was on air before, also somebody taken off the stage, whom
// neither Removed nor Missing names: the caller cuts off whoever must leave, or
// stops the stream. The error is non-nil unless every stream asked for accepted
// the picture; one that may have applied it comes first, so p.KindOf reads the
// riskier answer. Like Start, callers must authorize the request.
func (x *StageStream) SendPicture(ctx context.Context, sub c.Subject, plan StreamPlan, question string) (SentPicture, error) {
	lk := newLook(plan)
	lk.question = question
	if err := lk.validate(); err != nil {
		return SentPicture{}, err
	}
	oa, shown, err := x.room.onAirPicture(ctx, sub, "")
	sent := SentPicture{Room: oa.Room, Rev: oa.Rev, Missing: oa.Missing, Removed: oa.Removed}
	if err != nil {
		return sent, err
	}
	sent.Shown = shown
	sent.Landscape = x.sendFeed(ctx, oa.Room, lk.layout(oa.Layout, p.StreamLandscape))
	if plan.Portrait != nil {
		sent.Portrait = x.sendFeed(ctx, oa.Room, lk.layout(oa.Layout, p.StreamPortrait))
	}
	if sent.Portrait.State == StreamFeedUnknown {
		return sent, errors.Join(sent.Portrait.Err, sent.Landscape.Err)
	}
	return sent, errors.Join(sent.Landscape.Err, sent.Portrait.Err)
}

func (x *StageStream) sendFeed(ctx context.Context, room string, l p.StreamLayout) StreamFeed {
	err := x.out.UpdateStream(ctx, p.StreamUpdate{Room: room, Layout: l})
	switch {
	case err == nil:
		return StreamFeed{State: StreamFeedSent}
	case p.DefinitelyNotApplied(err):
		return StreamFeed{State: StreamFeedRefused, Err: err}
	}
	return StreamFeed{State: StreamFeedUnknown, Err: err}
}

// StopPortrait stops only the portrait stream of the room's current epoch, also
// when the request was cancelled or the room is closing. No portrait running is
// success, so success does not prove that one was. With a provider that cannot
// stop it alone (p.OrientationStopper) it answers an error and stops nothing.
// Like Stop, callers must authorize the request.
func (x *StageStream) StopPortrait(ctx context.Context, sub c.Subject) error {
	loc := subjectLocation(sub)
	if err := x.room.bound(loc); err != nil {
		return err
	}
	if x.room.cf.products[loc.Product].Room == RoomPrivateConversation {
		return ErrInvalidRequest
	}
	read, cancel := x.room.fresh(ctx)
	defer cancel()
	room, err := x.room.currentStreamRoom(read, loc)
	if err != nil {
		return err
	}
	return x.stopPortrait(ctx, room)
}
