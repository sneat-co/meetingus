package room4meetingus

import (
	"context"
	"errors"
	"slices"
	"sync"

	"github.com/strongo/logus"

	c "github.com/sneat-co/meetingus/backend/contract4meetingus"
	p "github.com/sneat-co/meetingus/backend/provider4meetingus"
)

// SharedStream is a room's live stream that every process looks after, for a stream
// that has to outlive the process that started it. The host stores the look, and any
// SharedStream of any process sends pictures to the stream and stops it. None remembers
// anything of it. A meeting is driven by a StageStream or by SharedStreams, never by both.
//
// Every call answers when its context ends, with the context's error, also while the
// provider or the storage does not. A start or a stop may then go on: a stop has times of
// its own, one settle time to read the rooms and one to stop their streams, because what
// must go off air must go off air whatever became of the request.
// The next Start of the meeting in this process waits for it, or it would stop the new
// stream. Another process does not know of it: there a stop can still hit a stream that
// started in the meantime. Meetings never wait for each other.
//
// The caller makes one call at a time for one meeting, or an older picture could arrive
// after a newer one and show somebody who had to leave. Between processes nothing orders
// the calls, so it reads the stage and the consents again after a picture. Callers must
// authorize every request. Only a show has such a stream: for any other kind of room every
// call is ErrInvalidRequest.
type SharedStream struct {
	room *Service
	out  p.LiveStreamer
	mu   sync.Mutex
	// running: per meeting, the starts and stops that have not ended yet, those that nobody
	// waits for included.
	running map[Location]*runningCalls
}

type runningCalls struct {
	n     int
	ended chan struct{} // closed with the last one
}

// NewSharedStream needs the room service and the provider's live streamer.
func NewSharedStream(room *Service, out p.LiveStreamer) (*SharedStream, error) {
	if room == nil || out == nil {
		return nil, ErrInvalidConfig
	}
	return &SharedStream{room: room, out: out, running: map[Location]*runningCalls{}}, nil
}

var errCallPanicked = errors.New("room4meetingus: a call panicked")

// untilDone answers call, or ctx's error once ctx is over; call may go on after that.
func untilDone[T any](ctx context.Context, call func() (T, error)) (T, error) {
	type answer struct {
		value T
		err   error
	}
	answered := make(chan answer, 1)
	go func() {
		out := answer{err: errCallPanicked}
		defer func() {
			if v := recover(); v != nil {
				logus.Errorf(ctx, "meetingus shared stream: a call panicked: %v", v)
			}
			answered <- out
		}()
		value, err := call()
		out = answer{value, err}
	}()
	select {
	case out := <-answered:
		return out.value, out.err
	case <-ctx.Done():
		var none T
		return none, ctx.Err()
	}
}

// join registers a start or a stop of loc. The caller holds x.mu.
func (x *SharedStream) join(loc Location) *runningCalls {
	r := x.running[loc]
	if r == nil {
		r = &runningCalls{ended: make(chan struct{})}
		x.running[loc] = r
	}
	r.n++
	return r
}

// joinAlone registers a start once no start or stop of loc runs any more.
func (x *SharedStream) joinAlone(ctx context.Context, loc Location) (*runningCalls, error) {
	for {
		x.mu.Lock()
		r := x.running[loc]
		if r == nil {
			defer x.mu.Unlock()
			return x.join(loc), nil
		}
		x.mu.Unlock()
		select {
		case <-r.ended:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
}

// joined is untilDone for a call that r has registered: a later Start of loc waits until it
// has ended.
func joined[T any](ctx context.Context, x *SharedStream, loc Location, r *runningCalls, call func() (T, error)) (T, error) {
	return untilDone(ctx, func() (T, error) {
		defer func() {
			x.mu.Lock()
			defer x.mu.Unlock()
			if r.n--; r.n == 0 {
				delete(x.running, loc)
				close(r.ended)
			}
		}()
		return call()
	})
}

// stopping is joined for a stop, which waits for nobody.
func stopping[T any](ctx context.Context, x *SharedStream, loc Location, call func() (T, error)) (T, error) {
	x.mu.Lock()
	r := x.join(loc)
	x.mu.Unlock()
	return joined(ctx, x, loc, r, call)
}

// show refuses every room but a show's, as RecoverKnownLocation does.
func (x *SharedStream) show(loc Location) error {
	if err := x.room.bound(loc); err != nil {
		return err
	}
	if x.room.cf.products[loc.Product].Room != RoomShow {
		return ErrInvalidRequest
	}
	return nil
}

// alone is a StageStream for one call, so that nothing is remembered.
func (x *SharedStream) alone() *StageStream {
	return &StageStream{room: x.room, out: x.out, live: map[Location][]string{}}
}

// Start is StageStream.StartPlan for a shared stream. It knows nothing of an earlier
// stream of the meeting and ends nothing of it: call Stop first. With any error but
// c.ErrNoRoom it is not known what runs. With OnAir.VerticalStopped the portrait can
// still come up late: repeat StopPortrait with the pictures.
func (x *SharedStream) Start(ctx context.Context, sub c.Subject, plan StreamPlan) (OnAir, error) {
	loc := subjectLocation(sub)
	if err := x.show(loc); err != nil {
		return OnAir{}, err
	}
	r, err := x.joinAlone(ctx, loc)
	if err != nil {
		return OnAir{}, err
	}
	return joined(ctx, x, loc, r, func() (OnAir, error) { return x.alone().StartPlan(ctx, sub, plan) })
}

// Stop stops every stream that any start of a show may have left, in the room of every
// epoch (StageStream.RecoverKnownLocation). nil: none runs any more. That includes a show
// without a room record: nobody has entered it yet, so no start can have reached the
// provider, and Meetingus deletes no such record. Any other missing record is an error.
func (x *SharedStream) Stop(ctx context.Context, sub c.Subject) error {
	_, err := stopping(ctx, x, subjectLocation(sub), func() (StreamRecovery, error) {
		read, cancel := x.room.fresh(ctx)
		defer cancel()
		return x.alone().RecoverKnownLocation(read, sub)
	})
	if noRoomRecord(err) {
		return nil
	}
	return err
}

// ErrFeedNotSent: at least one stream did not accept SendPicture's picture, or
// may not have. It names no cause and unwraps to none, because one stream's
// refusal says nothing about the other: read SentPicture's two feeds.
var ErrFeedNotSent = errors.New("room4meetingus: a stream did not accept the picture")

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

// StreamFeed is SendPicture's answer for one stream; Err is the provider's, or the
// context's when it was over before the provider was asked.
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
	// Unread: nothing was sent, because the stage, the consents or the connections
	// could not be read (now). Not set when they were read and there is no picture to
	// send: nobody to show, a room that is closing, closed or gone, an invalid look.
	Unread bool
}

// readAnyway are the errors of onAirPicture that say what was read. Of the provider's
// answers only one does: its room is gone.
var readAnyway = []error{c.ErrNoRoom, ErrRoomClosing, ErrNothingOnAir, ErrInvalidRequest, errProvider, p.ErrNotFound}

// SendPicture sends the room's stored stage with a complete look to a running
// stream, landscape first and then, when plan has a Portrait, the portrait
// stream, also when landscape failed. It never stops a stream, whatever fails.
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
// two feeds do. Only the current epoch's room is reached.
func (x *SharedStream) SendPicture(ctx context.Context, sub c.Subject, plan StreamPlan, question string) (SentPicture, error) {
	lk := newLook(plan)
	lk.question = question
	if err := lk.validate(); err != nil {
		return SentPicture{}, err
	}
	if err := x.show(subjectLocation(sub)); err != nil {
		return SentPicture{}, err
	}
	type picture struct {
		OnAir
		shown []string
	}
	// Only a read, so nobody has to wait for it once ctx is over: Firestore then ends the
	// transaction in a time of its own.
	oa, err := untilDone(ctx, func() (pic picture, err error) {
		pic.OnAir, pic.shown, err = x.room.onAirPicture(ctx, sub, "")
		return pic, err
	})
	sent := SentPicture{Room: oa.Room, Rev: oa.Rev, Missing: oa.Missing, Removed: oa.Removed}
	if err != nil {
		// With sessions to show everything was read, and they make no valid picture.
		sent.Unread = len(oa.Layout.OnAir) == 0 && !slices.ContainsFunc(readAnyway, func(known error) bool { return errors.Is(err, known) })
		return sent, err
	}
	sent.Shown = oa.shown
	sent.Landscape = x.sendFeed(ctx, oa.Room, lk.layout(oa.Layout, p.StreamLandscape))
	if plan.Portrait != nil {
		sent.Portrait = x.sendFeed(ctx, oa.Room, lk.layout(oa.Layout, p.StreamPortrait))
	}
	if sent.Landscape.Err != nil || sent.Portrait.Err != nil {
		return sent, ErrFeedNotSent
	}
	return sent, nil
}

func (x *SharedStream) sendFeed(ctx context.Context, room string, l p.StreamLayout) StreamFeed {
	if err := ctx.Err(); err != nil {
		return StreamFeed{Err: err}
	}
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
// was. With a provider that cannot stop a portrait alone it answers
// ErrNoPortraitStop.
func (x *SharedStream) StopPortrait(ctx context.Context, sub c.Subject) error {
	loc := subjectLocation(sub)
	_, err := stopping(ctx, x, loc, func() (struct{}, error) { return struct{}{}, x.stopPortrait(ctx, loc) })
	if noRoomRecord(err) {
		return nil // see Stop
	}
	return err
}

func (x *SharedStream) stopPortrait(ctx context.Context, loc Location) error {
	if err := x.show(loc); err != nil {
		return err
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
