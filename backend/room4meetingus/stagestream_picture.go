package room4meetingus

import (
	"context"
	"errors"
	"slices"

	c "github.com/sneat-co/meetingus/backend/contract4meetingus"
	p "github.com/sneat-co/meetingus/backend/provider4meetingus"
)

// A stream without memory; see StageStream.

// ErrFeedNotSent: at least one stream did not accept SendPicture's picture, or
// may not have. It names no cause and unwraps to none, because one stream's
// refusal says nothing about the other: read SentPicture's two feeds.
var ErrFeedNotSent = errors.New("room4meetingus: a stream did not accept the picture")

// ErrStopOwed: ForgetMeeting forgot the meeting, and with it a stop that this
// StageStream still had to make, confirm or repeat. Nobody else knows of it.
var ErrStopOwed = errors.New("room4meetingus: a stop of the forgotten stream was not confirmed")

// StreamFeedState is what became of the picture on one stream.
type StreamFeedState string

const (
	// StreamFeedNotSent: nothing was sent to it. Its last picture stays.
	StreamFeedNotSent StreamFeedState = ""
	// StreamFeedSent: the provider accepted it, which is not yet "on air": it
	// can still fail afterwards, or an older request can arrive after it.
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

// SentPicture is SendPicture's answer. A stream that is StreamFeedSent was given
// Shown and nobody else. Any other keeps, or may keep, a picture that this
// process does not know: it can hold somebody who must no longer be on air. So
// count a person as taken out of a stream only when that stream is
// StreamFeedSent and they are not in Shown.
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
// It is for a stream without memory (see StageStream) and takes no lock: the
// caller makes one call at a time for one meeting, and reads the stage and the
// consents again afterwards, because an older picture of another process can still
// arrive later.
//
// The look is all of plan's Preset, Mark, FooterBand, Labels, Banner and
// backgrounds, and question; what plan leaves out is switched off. A question is
// only for p.StreamLayoutQuestion: with another preset it is refused
// (KindInvalidRequest, nothing sent). Destinations and sizes are not used. A
// background must be the one the stream was started with: an update only switches
// the image on or off, so a URL for a stream that was started with a colour alone
// names an image the provider was never given.
//
// People are chosen as for Sync (OnAirLayout). When that finds nobody to show
// the error is ErrNothingOnAir and nothing is sent, because an empty list could
// let the provider show every camera. The last picture then stays on air. It can
// hold anybody who was on air before, also somebody taken off the stage, whom
// neither Removed nor Missing names. So the host cuts off whoever must leave,
// stops the whole broadcast only if that failed, and otherwise raises an alert.
//
// The error is nil only when every stream asked for accepted the picture. Once
// something was sent it is ErrFeedNotSent, which does not say what happened: the
// two feeds do. Only the current epoch's room is reached. Like Start, callers
// must authorize the request.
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
	if sent.Landscape.Err != nil || sent.Portrait.Err != nil {
		return sent, ErrFeedNotSent
	}
	return sent, nil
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

// StopPortrait stops only the portrait stream, also when the request was
// cancelled or the room is closing. The portrait can still run in the room of an
// earlier epoch, so every epoch's room is asked, the current one first, after the
// record checks of RecoverKnownLocation. Any error means that a portrait may
// still run. No portrait running is success, so success does not prove that one
// was.
//
// It is for a stream without memory (see StageStream) and takes no lock: the
// caller makes one call at a time for one meeting. With a provider that cannot stop
// a portrait alone it answers ErrNoPortraitStop. Like Stop, callers must authorize
// the request.
func (x *StageStream) StopPortrait(ctx context.Context, sub c.Subject) error {
	loc := subjectLocation(sub)
	if err := x.room.bound(loc); err != nil {
		return err
	}
	if x.room.cf.products[loc.Product].Room == RoomPrivateConversation {
		return ErrInvalidRequest
	}
	out, ok := x.out.(p.OrientationStopper)
	if !ok {
		return ErrNoPortraitStop
	}
	read, cancelRead := x.room.fresh(ctx)
	defer cancelRead()
	rooms, err := x.room.streamRecoveryRooms(read, loc)
	if err != nil {
		return err
	}
	stop, cancelStop := x.room.fresh(ctx)
	defer cancelStop()
	var errs []error
	for _, room := range slices.Backward(rooms) {
		errs = append(errs, out.StopOrientation(stop, room, p.StreamPortrait))
	}
	return errors.Join(errs...)
}

// ForgetMeeting makes this StageStream forget the meeting's stream: rooms, look,
// and stops and a recovery not confirmed yet. It sends and stops nothing, and the
// stream goes on. Afterwards Stop reaches nobody, and Sync treats the stream as
// unknown: it would stop its portrait and send an empty look. It is called
//
//   - after StartPlan, for a stream without memory (see StageStream);
//   - by a process that still had a stop to confirm when another one has started a
//     later stream: that stop would end the later one.
//
// When a stop was still to be made, confirmed or repeated the answer is
// ErrStopOwed, once, and the meeting is forgotten all the same. After StartPlan it
// means that the portrait had failed: a start that was lost on its way can still
// come up, so the host repeats StopPortrait with the pictures it sends. In the
// second case a stream of an earlier epoch's room may stay on air until that room
// is closed, and a portrait until StopPortrait. Any other error means that nothing
// was forgotten.
//
// Like Start, it waits for its turn, so no such call of this StageStream is on its
// way when it answers, and callers must authorize the request.
func (x *StageStream) ForgetMeeting(sub c.Subject) error {
	x.mu.Lock()
	defer x.mu.Unlock()
	loc := subjectLocation(sub)
	if err := x.room.bound(loc); err != nil {
		return err
	}
	if x.room.cf.products[loc.Product].Room == RoomPrivateConversation {
		return ErrInvalidRequest
	}
	_, owed := x.recovery[loc]
	lk := x.looks[loc]
	owed = owed || len(x.pending[loc]) > 0 || lk != nil && len(lk.doubts) > 0
	delete(x.live, loc)
	delete(x.pending, loc)
	delete(x.recovery, loc)
	delete(x.looks, loc)
	if owed {
		return ErrStopOwed
	}
	return nil
}
