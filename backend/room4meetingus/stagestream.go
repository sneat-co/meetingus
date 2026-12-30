package room4meetingus

// From the stored stage to the live stream picture (AskStage storage sheet
// C: "the video provider is told who is on air by one queue that sends one
// change at a time"; backstage docs/askstage/VIDEO_ROOM_BUILD_PLAN.md,
// slice 2). The provider test the stream port waited on is answered: only
// the selected sessions are broadcast (daily4meetingus/testdata/README.md
// item 44).
//
// The product privacy target is to broadcast only entitled on-air people.
// Each send uses a read snapshot; stage/revocation writes do not share the
// send lock, so changes after that snapshot can leave an old picture until
// another Sync succeeds or the stream stops. A stop failure is reported as
// ErrStreamNotCleared, not proof of privacy restoration. Activation requires
// verified host authorization, event synchronization and failure recovery.
//
// A stream may run as two provider instances in one room: landscape (always)
// and an optional portrait (vertical) feed. Both show the SAME picture: every
// Start and Sync builds one on-air list, in stage order, and sends it to each
// running instance. A portrait instance whose picture could not be set is
// stopped on its own (landscape goes on; OnAir.VerticalStopped reports it);
// if that stop fails, every stream of the meeting is stopped (fail closed),
// so neither instance is left showing an old picture unreported. A portrait
// that may still be running (a start lost in flight, or one from before a
// restart) is stopped again on every Sync until a full stop of its room.

import (
	"context"
	"errors"
	"slices"
	"sync"
	"time"

	"github.com/dal-go/dalgo/dal"
	"github.com/strongo/logus"

	c "github.com/sneat-co/meetingus/backend/contract4meetingus"
	p "github.com/sneat-co/meetingus/backend/provider4meetingus"
)

// ErrNothingOnAir: the stage lists nobody, or nobody it lists is connected
// and still entitled. No layout is sent: an empty participant list could let
// the provider show every camera in the room. Not sending would leave the
// provider's LAST picture, so StageStream stops the stream instead.
var ErrNothingOnAir = errors.New("room4meetingus: nobody on air is connected")

// ErrRoomClosing: the current epoch's gate is no longer open (cancelled,
// closing, closed) or past ClosesAt. Nothing more may be streamed from it.
var ErrRoomClosing = errors.New("room4meetingus: the room is closing")

// ErrStreamStopped: the stream's picture could not be set to the stored
// stage, so every stream StageStream may have running for the meeting was
// stopped (fail closed). It comes joined with the cause. The host starts the
// stream again (StageStream.Start) once the stage has someone on air.
var ErrStreamStopped = errors.New("room4meetingus: the stream was stopped: its picture could not be set to the stage")

// ErrStreamNotCleared: a stream StageStream may have running for the meeting
// could not be stopped. It may still show an old picture. It comes joined
// with the causes; the host calls Sync again until it no longer returns
// this. The room stays tracked until a stop succeeds; an unqualified
// "stream ended" advisory cannot identify the active start.
var ErrStreamNotCleared = errors.New("room4meetingus: the stream may still show an old picture")

// ErrVerticalStopped is the sentinel in OnAir.VerticalCause: the portrait
// (vertical) stream could not be started or its picture could not be set,
// so StageStream stopped it and no longer sends to it. It is never returned
// as (or joined into) a call's error.
var ErrVerticalStopped = errors.New("room4meetingus: the vertical stream was stopped; the landscape stream goes on")

// ErrPortraitUnconfirmed is the sentinel in OnAir.VerticalCause when
// OnAir.PortraitUnconfirmed is set: after a restart, a portrait stream that
// may still run from before could not be confirmed stopped. Never returned
// as (or joined into) a call's error.
var ErrPortraitUnconfirmed = errors.New("room4meetingus: a vertical stream from before a restart may still run")

// OnAir is the stream picture of a room's stored stage.
type OnAir struct {
	Room    string         // the provider room name
	Layout  p.StreamLayout // the landscape layout sent: on-air sessions in stage order, mark, background
	Missing []string       // on-air user ids with no connection the provider lists
	Removed []string       // on-air user ids left out: revoked, ejected or missing broadcast consent for a show
	Rev     int            // the stage revision it was built from
	// VerticalStopped: in this call the portrait stream could not be started
	// or updated, so it was stopped and gets no more updates until a new
	// StartPlan. It is a warning for the host-user, carried here and never in
	// the error: with a nil error the landscape stream shows Layout. (With a
	// non-nil error the whole stream failed closed as usual.) VerticalCause
	// is ErrVerticalStopped joined with the provider error.
	VerticalStopped bool
	// PortraitUnconfirmed: after a restart, the precautionary stop of a
	// portrait that may still run from before failed; landscape goes on and
	// the next Sync retries. The host shows the same notice as for
	// VerticalStopped. VerticalCause is ErrPortraitUnconfirmed joined with
	// the provider error.
	PortraitUnconfirmed bool
	VerticalCause       error
}

// onAirSessions maps on-air user ids to provider sessions: each person's
// epoch alias from the gate, then their newest listed connection (latest
// JoinedAt; a tie goes to the larger session id). People without an alias or
// a listed connection are returned in missing.
//
// Known working default: presence keeps listing a departed connection for up
// to PresenceDepartureLag, so for one person with two devices a closed device
// that joined later can win over the live one, and the stream shows that
// person's frozen or black picture until a Sync after presence drops it. It
// is the same person (no one off the stage is shown); the host syncs again
// on presence changes to repair it.
func onAirSessions(onAir []string, gate *GateRecord, present []p.PresentParticipant) (sessions, missing []string) {
	for _, uid := range onAir {
		pe, ok := gate.participant(uid)
		var best *p.PresentParticipant
		for i := range present {
			pp := &present[i]
			if !ok || pe.Alias == "" || pp.Alias.String() != pe.Alias {
				continue
			}
			if best == nil || pp.JoinedAt.After(best.JoinedAt) ||
				pp.JoinedAt.Equal(best.JoinedAt) && pp.SessionID > best.SessionID {
				best = pp
			}
		}
		if best == nil {
			missing = append(missing, uid)
			continue
		}
		sessions = append(sessions, best.SessionID)
	}
	return sessions, missing
}

// OnAirLayout builds the stream picture of the room's stored stage. In one
// read transaction it reads the room record, its current epoch's gate and
// the revocation of every on-air person. Show rooms also read each person's
// current broadcast consent again after reading provider presence. It
// refuses (and so StageStream stops the stream):
//   - a room without a record or gate: c.ErrNoRoom;
//   - a gate made under another provider account or mode: errProvider, with
//     no Room (a stop sent to this account could "succeed" on a 404 while
//     the other account keeps streaming);
//   - a gate not open or past ClosesAt: ErrRoomClosing;
//   - a stored on-air list longer than c.MaxOnAir: ErrInvalidRequest;
//   - any presence error, a truncated listing included (a partial page
//     cannot tell which device of a person is newest);
//   - nobody on air connected and entitled: ErrNothingOnAir (with Missing
//     and Removed filled in).
//
// A show participant without affirmative broadcast consent is excluded.
// A revoked or ejected person, a view-only viewer (c.KindViewer) and a
// person no credential of whom was revealed yet (Pending) are also left out
// (Removed) even when the stage
// still lists them and presence still shows them. The overlay is checked by
// StreamLayout.Validate.
//
// The answer names provider session ids and user ids: like SetStage and
// Stage, this does no caller check of its own (only the product binding), so
// the host MUST authenticate the caller and authorize them as the product's
// host before calling it, or StageStream, from any request path. Neither
// port may be mounted before that host-bound authorization is implemented
// and tested; the product binding alone is not caller authorization.
func (s *Service) OnAirLayout(ctx context.Context, sub c.Subject, overlay string) (OnAir, error) {
	out, _, err := s.onAirPicture(ctx, sub, overlay)
	return out, err
}

// onAirPicture is OnAirLayout, and the user ids of its sessions in their order.
func (s *Service) onAirPicture(ctx context.Context, sub c.Subject, overlay string) (OnAir, []string, error) {
	loc := subjectLocation(sub)
	if err := s.bound(loc); err != nil {
		return OnAir{}, nil, err
	}
	if s.cf.products[loc.Product].Room == RoomPrivateConversation {
		return OnAir{}, nil, ErrInvalidRequest
	}
	var room *RoomRecord
	var gate *GateRecord
	var view stageView
	var out OnAir
	read := func() error {
		return s.ro(ctx, func(ctx context.Context, tx dal.ReadTransaction) (err error) {
			view, err = s.readStageEntitlement(ctx, tx, loc)
			room, gate = view.room, view.gate
			return err
		})
	}
	validate := func() error {
		if gate.Account != s.cf.account || gate.Mode != string(s.cf.mode) {
			logus.Errorf(ctx, "meetingus stage stream: epoch room belongs to another provider account or mode; not streamed: session=%s epoch=%d", gate.MeetingID, gate.Epoch)
			return errProvider
		}
		out = OnAir{Room: gate.RoomName, Layout: p.StreamLayout{Overlay: overlay}}
		if gate.State != GateOpen || !s.now().Before(gate.ClosesAt) {
			return ErrRoomClosing
		}
		if room.Stage == nil {
			return ErrNothingOnAir
		}
		out.Rev = room.Stage.Rev
		if len(room.Stage.OnAir) > c.MaxOnAir {
			return ErrInvalidRequest
		}
		return nil
	}
	if err := read(); err != nil {
		return out, nil, err
	}
	if err := validate(); err != nil {
		return out, nil, err
	}
	observedEpoch, observedRoom := room.CurrentEpoch, gate.RoomName
	present, err := s.cf.transport.Presence(ctx, observedRoom)
	if err == nil {
		// Presence may block. A participant can withdraw consent, be removed
		// or change turns while the provider prepares its response.
		if err := read(); err != nil {
			return OnAir{}, nil, err
		}
		if err := validate(); err != nil {
			return out, nil, err
		}
		if room.CurrentEpoch != observedEpoch || gate.RoomName != observedRoom {
			return out, nil, ErrRoomClosing
		}
	}
	var entitled []string
	entitled, out.Removed = view.split(s.now())
	if err != nil {
		return out, nil, err
	}
	out.Layout.OnAir, out.Missing = onAirSessions(entitled, gate, present)
	if len(out.Layout.OnAir) == 0 {
		return out, nil, ErrNothingOnAir
	}
	shown := slices.DeleteFunc(entitled, func(uid string) bool { return slices.Contains(out.Missing, uid) })
	return out, shown, out.Layout.Validate()
}

func broadcastEligible(at *c.Attendee, required bool) bool {
	if at == nil {
		return !required
	}
	if at.Removed != nil {
		return false
	}
	if at.Consents == nil || at.Consents.Broadcast == nil {
		return !required
	}
	consent := at.Consents.Broadcast
	return consent.Answer == c.ConsentYes && !consent.At.IsZero() && validIDs(consent.Wording)
}

// StageStream starts, updates and stops rooms' live streams from their
// stored stages, one call at a time for every room it serves (SendPicture and
// StopPortrait excepted, see below).
//
// It is the ONLY way a host may start a stage stream (Start), and one
// StageStream in one process must drive all of a deployment's stage streams
// (a single writer, for example one queue worker): it serialises sends and
// remembers which provider rooms may be streaming in process memory. Two
// replicas calling Sync for one room could deliver an older list after a
// newer one, and a replica that did not start a stream cannot stop it. A
// restarted worker forgets its streams; RecoverKnownLocation can stop existing
// epoch candidates only for locations the host supplies, without fleet discovery
// or cross-process fencing. Provider MaxDuration cutoff is an
// unverified recovery assumption; activation requires verified cutoff and
// host recovery rather than relying on in-memory tracking after restart.
//
// SendPicture and StopPortrait are the exception. They look after a running
// stream from a process that does not drive it, and leave this memory alone. A
// StageStream that drives the stream itself refuses them (ErrStreamDriven).
// THEY TAKE NO LOCK and are not serialized with anything: Start and Sync hold
// one lock for every meeting while the provider answers, and a request about one
// meeting must not wait for another's. The caller makes one call at a time for
// one meeting, of any method; otherwise an older picture can arrive after a
// newer one and show somebody who had to leave. Between processes nothing orders
// the calls, and this package cannot know that another process drives the
// stream. That one sends its own look with its next Sync, and takes a portrait
// that StopPortrait stopped for a failed one; tell it with SetLayoutPreset,
// SetQuestionFocus, Resume or DropPortrait before that Sync.
//
// What a process may call for a meeting's running stream:
//
//	Drives it (started it here, or resumed and updated it):
//	    Sync, SetBanner, SetLayoutPreset, SetQuestionFocus, Resume,
//	    DropPortrait, Stop. SendPicture and StopPortrait are refused.
//	Drives it, and a stop is not confirmed:
//	    Sync or Stop again; after a failed RecoverKnownLocation that one again.
//	Drove it, and another process has started a later stream:
//	    ForgetMeeting, before anything else. Then as the next line.
//	Never drove it, or forgot it:
//	    SendPicture and StopPortrait. Stop reaches nobody. Not Sync or a Set
//	    method: they stop the portrait, send an empty look and can end the stream.
//	In any state:
//	    Start and StartPlan, which make the process drive a new stream, and for a
//	    show RecoverKnownLocation, which stops every stream, also a later one.
//
// The host calls Sync after every stage change, revocation and presence
// change. Each retry reads a fresh snapshot; writes after that read can
// still race the send. Event synchronization and recovery must be verified
// before activation. Repeated stop refusals retain tracking and can continue
// returning ErrStreamNotCleared until a stop succeeds;
// an unmapped provider error is not evidence that nothing is streaming.
type StageStream struct {
	room *Service
	out  p.LiveStreamer
	mu   sync.Mutex
	// live: per meeting, the provider rooms whose stream this StageStream
	// started or updated and has not seen stopped. A room leaves it on a
	// successful stop; a meeting leaves the map when none is left.
	live map[Location][]string
	// pending: stop attempts that have not confirmed cleanup. Unlike a healthy
	// active stream, even the current room must be stopped before another send.
	// Values retain the initiating cause for retries (nil is also a pending
	// cleanup). Process-local only, with the same restart limitations as live.
	pending map[Location]map[string]error
	// recovery blocks sends until explicit known-location recovery succeeds.
	// Like live/pending this barrier is process-local, not a durable fence.
	recovery map[Location]error
	// looks: per meeting, what the running streams show besides the stage
	// (mark, footer band, backgrounds), the room whose portrait instance is
	// running ("" = none) and the rooms where a portrait may still run.
	// Set by Start, Resume or a Sync without either; dropped with the last
	// tracked room.
	looks map[Location]*streamLook
	// driven: per meeting, why SendPicture and StopPortrait are refused here. It
	// has its own lock, because they do not wait for mu; see drive.
	drivenMu sync.Mutex
	driven   map[Location]error
}

// portraitDoubt: why a room's portrait stream may still run although
// StageStream does not send to it.
type portraitDoubt int

const (
	// doubtRestart: state was lost to a restart, so a portrait started by
	// the earlier process may run (or none ever did). The first CONFIRMED
	// portrait stop (success, or Daily's "not active") clears it; a failed
	// stop keeps it and is retried on the next Sync without stopping
	// landscape (see Sync).
	doubtRestart portraitDoubt = iota + 1
	// doubtFailedStart: a portrait start or update failed. Its stop may have
	// reached Daily before a late start came up ("not active" reads as
	// success), so every Sync stops it again until a full StopStream of the
	// room; a failed stop fails closed.
	doubtFailedStart
)

// resumeState: what a look seeded by Resume (or a Sync with no look) does on
// its first Sync, when the room becomes known.
type resumeState int

const (
	resumeNone    resumeState = iota
	resumeUnknown             // a portrait may run: doubtRestart for the room
	resumeAdopt               // the host says the portrait runs: send it the picture
)

// streamLook is a meeting's stream picture settings, kept between Syncs.
type streamLook struct {
	mark                string
	footerBand          bool
	overlay             string // the legacy overlay last sent
	preset              p.StreamLayoutPreset
	question            string
	labels              p.StreamLabels
	banner              *p.StreamBanner
	landscape, portrait *p.StreamBackground
	portraitRoom        string
	doubts              map[string]portraitDoubt // per room; cleared by a full stop (forget)
	resume              resumeState
}

func newLook(plan StreamPlan) *streamLook {
	lk := &streamLook{}
	lk.setPicture(plan)
	return lk
}

// setPicture sets what the streams show besides the stage.
func (lk *streamLook) setPicture(plan StreamPlan) {
	lk.mark, lk.footerBand, lk.landscape, lk.portrait = plan.Mark, plan.FooterBand, plan.Landscape.Background, nil
	lk.labels, lk.banner, lk.preset = plan.Labels, plan.Banner, plan.Preset
	lk.question = ""
	if plan.Portrait != nil {
		lk.portrait = plan.Portrait.Background
	}
}

// layout is the on-air layout for one orientation with the look applied.
func (lk *streamLook) layout(l p.StreamLayout, o p.StreamOrientation) p.StreamLayout {
	l.Orientation, l.Preset, l.Question = o, lk.preset, lk.question
	l.Mark, l.FooterBand, l.Background = lk.mark, lk.footerBand, lk.landscape
	l.Labels, l.Banner = lk.labels, lk.banner
	if o.Portrait() {
		l.Background = lk.portrait
	}
	return l
}

// validate checks what the look adds to the stage, for both orientations.
func (lk *streamLook) validate() error {
	for _, o := range []p.StreamOrientation{p.StreamLandscape, p.StreamPortrait} {
		// One placeholder session: only the look's own fields are checked here.
		if err := lk.layout(p.StreamLayout{OnAir: []string{"resume-check"}}, o).Validate(); err != nil {
			return err
		}
	}
	return nil
}

// doubt records why room's portrait may run; a failed start outranks a restart.
func (lk *streamLook) doubt(room string, d portraitDoubt) {
	if lk.doubts == nil {
		lk.doubts = map[string]portraitDoubt{}
	}
	lk.doubts[room] = max(lk.doubts[room], d)
}

// ErrNoPortraitStop: the provider (p.LiveStreamer) cannot stop a portrait
// stream on its own (p.OrientationStopper), so the only way to stop it is to
// stop the landscape stream too.
var ErrNoPortraitStop = errors.New("room4meetingus: the stream provider cannot stop the portrait stream alone")

// stopPortrait stops the room's portrait stream alone, with a fresh context.
// Without a p.OrientationStopper it returns ErrNoPortraitStop, and the
// caller fails closed: StopStream stops landscape and portrait together.
func (x *StageStream) stopPortrait(ctx context.Context, room string) error {
	st, ok := x.out.(p.OrientationStopper)
	if !ok {
		return ErrNoPortraitStop
	}
	sctx, cancel := x.room.fresh(ctx)
	defer cancel()
	return st.StopOrientation(sctx, room, p.StreamPortrait)
}

// NewStageStream needs the room service and the provider's live streamer.
func NewStageStream(room *Service, out p.LiveStreamer) (*StageStream, error) {
	if room == nil || out == nil {
		return nil, ErrInvalidConfig
	}
	return &StageStream{room: room, out: out, live: map[Location][]string{}}, nil
}

// StreamTarget is one orientation's output: the destinations, the
// provider-side maximum duration, the background image (nil = none), the
// picture size (0 = the orientation's default) and the video bitrate in kbps
// (0 = the provider's default); see p.StreamStart.
type StreamTarget struct {
	Destinations  []p.StreamDestination
	MaxDuration   time.Duration
	Background    *p.StreamBackground
	Width, Height int
	VideoBitrate  int
}

func (t StreamTarget) start(oa OnAir, l p.StreamLayout) p.StreamStart {
	return p.StreamStart{Room: oa.Room, Destinations: t.Destinations, Layout: l, MaxDuration: t.MaxDuration,
		Width: t.Width, Height: t.Height, VideoBitrate: t.VideoBitrate}
}

// StreamPlan is what StartPlan runs: the landscape stream (required), an
// optional portrait (vertical) stream with its own destinations, background
// and size, and the short footer mark (p.StreamMark) both show, with or
// without a footer band that keeps the mark off the video.
type StreamPlan struct {
	Preset     p.StreamLayoutPreset
	Landscape  StreamTarget
	Portrait   *StreamTarget // nil = no vertical feed
	Mark       string
	FooterBand bool
	// Labels names the participants on their tiles (with their token
	// display names); Banner is the lower third (nil: none; change it
	// mid-stream with SetBanner). Both go to every orientation.
	Labels p.StreamLabels
	Banner *p.StreamBanner
}

// Start starts the room's live stream showing the stored stage's connected,
// entitled on-air people with the given overlay. Any stream it may have
// running for the meeting in another provider room is stopped first. A
// failed stop prevents the start and retains the room for retry, including
// the current room when an earlier cleanup attempt failed.
// If the start may have applied despite an error, its room is tracked and
// stopped with the other tracked streams (see Sync).
//
// Start runs the landscape stream only; StartPlan adds the vertical feed,
// the mark and the footer band.
func (x *StageStream) Start(ctx context.Context, sub c.Subject, overlay string, to StreamTarget) (OnAir, error) {
	return x.start(ctx, sub, overlay, StreamPlan{Landscape: to})
}

// StartPlan is Start for a whole plan: the landscape stream first, then,
// when the plan has one, the portrait stream with the same on-air list.
// The whole plan is validated before anything starts. A landscape failure
// fails closed as in Start. A portrait failure does not stop landscape: the
// portrait stream is stopped and the answer is the landscape picture with
// OnAir.VerticalStopped set and a nil error. Without a p.OrientationStopper
// a portrait failure stops landscape too (fail closed): the provider has no
// other way to stop the portrait.
func (x *StageStream) StartPlan(ctx context.Context, sub c.Subject, plan StreamPlan) (OnAir, error) {
	return x.start(ctx, sub, "", plan)
}

func (x *StageStream) start(ctx context.Context, sub c.Subject, overlay string, plan StreamPlan) (OnAir, error) {
	if !plan.Preset.Valid() {
		return OnAir{}, p.NewError(p.KindInvalidRequest, "validate_stream_layout", 0)
	}
	const stopEarlierFirst = true
	loc := subjectLocation(sub)
	return x.run(ctx, sub, overlay, stopEarlierFirst, func(ctx context.Context, oa *OnAir) error {
		lk := newLook(plan)
		lk.overlay = oa.Layout.Overlay
		land := plan.Landscape.start(*oa, lk.layout(oa.Layout, p.StreamLandscape))
		var port p.StreamStart
		if plan.Portrait != nil {
			// The whole plan is checked before anything starts.
			port = plan.Portrait.start(*oa, lk.layout(oa.Layout, p.StreamPortrait))
			if err := port.Validate(); err != nil {
				return err
			}
		}
		if prior := x.looks[loc]; prior != nil {
			if prior.portraitRoom == oa.Room || prior.doubts[oa.Room] != 0 || prior.resume != resumeNone {
				// A restart replaces the vertical feed too: never leave the
				// earlier one running with an old picture.
				if err := x.stopPortrait(ctx, oa.Room); err != nil && (prior.resume == resumeNone || err != ErrNoPortraitStop) {
					return err
				}
			}
			lk.doubts = prior.doubts
		}
		if x.looks == nil {
			x.looks = map[Location]*streamLook{}
		}
		x.looks[loc] = lk
		oa.Layout = land.Layout
		if err := x.out.StartStream(ctx, land); err != nil {
			return err
		}
		if plan.Portrait == nil {
			return nil
		}
		x.track(loc, oa.Room) // landscape runs: a portrait failure below must not lose it
		if err := x.out.StartStream(ctx, port); err != nil {
			// Even a definite refusal ("already streaming") may leave a
			// portrait instance running with an unknown picture: stop it.
			return x.verticalFailed(ctx, oa, lk, err)
		}
		lk.portraitRoom = oa.Room
		delete(lk.doubts, oa.Room)
		return nil
	})
}

// Resume seeds what a restarted host's streams show, without sending
// anything: the plan's mark, footer band and backgrounds (its destinations
// and sizes are not used). The next Sync then keeps the picture the stream
// was started with. With plan.Portrait set the host states the vertical
// feed is running: the next Sync sends it the picture too (and stops it,
// reported in OnAir.VerticalStopped, if that fails). Without it a portrait
// that may still run from before the restart is stopped as a precaution.
// When this process already has the meeting's state, Resume updates the
// picture settings, and the plan is the full desired state: a plan without
// a portrait stops a running portrait (on the next Sync, which then stops
// it again until a full stop, failing closed if it cannot). Resume never
// starts a portrait. An invalid mark, background URL or colour is refused
// (KindInvalidRequest) with nothing changed. Like Start, callers must
// authorize the request.
func (x *StageStream) Resume(_ context.Context, sub c.Subject, plan StreamPlan) error {
	x.mu.Lock()
	defer x.mu.Unlock()
	loc := subjectLocation(sub)
	if err := x.room.bound(loc); err != nil {
		return err
	}
	if x.room.cf.products[loc.Product].Room == RoomPrivateConversation {
		return ErrInvalidRequest
	}
	if err := newLook(plan).validate(); err != nil {
		return err
	}
	if lk := x.looks[loc]; lk != nil {
		lk.setPicture(plan)
		if plan.Portrait == nil && lk.portraitRoom != "" {
			lk.doubt(lk.portraitRoom, doubtFailedStart)
			lk.portraitRoom = ""
		}
		return nil
	}
	lk := newLook(plan)
	lk.resume = resumeUnknown
	if plan.Portrait != nil {
		lk.resume = resumeAdopt
	}
	if x.looks == nil {
		x.looks = map[Location]*streamLook{}
	}
	x.looks[loc] = lk
	return nil
}

// verticalFailed handles a portrait start or update that failed after the
// landscape send succeeded: it stops sending to portrait, reports it in
// oa.VerticalStopped and stops the portrait stream. The room stays listed
// as "portrait may run", so every later Sync stops it again (a stop that
// reached Daily before a late start would not stop it). When that stop
// fails, or the provider cannot stop portrait alone, it returns an error and
// run stops every stream of the meeting (fail closed).
func (x *StageStream) verticalFailed(ctx context.Context, oa *OnAir, lk *streamLook, cause error) error {
	lk.portraitRoom = ""
	lk.doubt(oa.Room, doubtFailedStart)
	oa.VerticalStopped, oa.VerticalCause = true, errors.Join(ErrVerticalStopped, cause)
	if err := x.stopPortrait(ctx, oa.Room); err != nil {
		return errors.Join(cause, err)
	}
	return nil
}

// Sync sends the room's current stage to its running stream with the given
// overlay and returns what it sent, subject to the snapshot/send race noted
// above. When the picture cannot be set for any reason (see OnAirLayout;
// also a provider refusal or unknown outcome) it attempts to stop every
// stream it may have running for the meeting and returns the cause joined with
// ErrStreamStopped, or ErrStreamNotCleared when a stop failed. With none
// running it returns the cause alone. After a successful send to the
// current room, a stream it still tracks in an older room of the meeting
// (an earlier epoch) is stopped too. A location not bound to a product is
// refused with nothing sent or stopped. Failed cleanup in any tracked epoch is
// retried before any update; after confirmed cleanup Sync reports
// ErrStreamStopped and requires an explicit Start, retaining the original
// initiating error when there was one.
//
// With a vertical feed running (StartPlan), the same on-air list then goes
// to the portrait stream; if that update fails, the portrait stream is
// stopped and OnAir.VerticalStopped reports it while landscape goes on.
// A room whose portrait may still run (see portraitDoubt) has it stopped
// again before the update. After a failed portrait start a failed stop
// fails closed. After a restart (a Sync with no Start or Resume in this
// process, or Resume without a portrait) the stop is a precaution: a failed
// one keeps landscape running and is retried on the next Sync, and the
// first confirmed stop ends it. PRIVACY, honestly: a portrait from before
// the restart, if one exists, keeps the picture of the stage as it was when
// the earlier process last sent it, which can include a person since
// removed, until that stop is confirmed. The same exposure already exists
// from the restart until the first Sync (StageStream state is process-local;
// RecoverKnownLocation stops every stream of a known location), and failing
// landscape closed would not end it sooner: its StopStream reaches the same
// provider that just refused the portrait stop.
func (x *StageStream) Sync(ctx context.Context, sub c.Subject, overlay string) (OnAir, error) {
	return x.sync(ctx, sub, overlay, nil)
}

// SetBanner changes the lower-third banner (nil removes it) of every
// orientation and sends the current stage with it at once, as Sync does
// (same failure handling). An invalid banner is refused
// (KindInvalidRequest) with nothing changed or sent.
func (x *StageStream) SetBanner(ctx context.Context, sub c.Subject, b *p.StreamBanner) (OnAir, error) {
	if b != nil {
		if err := b.Validate(); err != nil {
			return OnAir{}, err
		}
		cp := *b
		b = &cp
	}
	return x.sync(ctx, sub, "", func(lk *streamLook) { lk.banner = b })
}

// SetLayoutPreset applies the same preset to the current landscape and portrait streams.
// It uses the current authorized on-air list and the normal stream synchronization fence.
func (x *StageStream) SetLayoutPreset(ctx context.Context, sub c.Subject, preset p.StreamLayoutPreset) (OnAir, error) {
	if !preset.Valid() {
		return OnAir{}, p.NewError(p.KindInvalidRequest, "validate_stream_layout", 0)
	}
	return x.sync(ctx, sub, "", func(lk *streamLook) { lk.preset, lk.question = preset, "" })
}

// SetQuestionFocus displays the trusted on-air question on both feeds.
// An empty question clears the card while keeping the preset selected.
func (x *StageStream) SetQuestionFocus(ctx context.Context, sub c.Subject, question string) (OnAir, error) {
	if question != "" && !c.ValidLine(question, c.MaxStreamQuestionLen) {
		return OnAir{}, p.NewError(p.KindInvalidRequest, "validate_stream_question", 0)
	}
	return x.sync(ctx, sub, "", func(lk *streamLook) {
		lk.preset, lk.question = p.StreamLayoutQuestion, question
	})
}

func (x *StageStream) sync(ctx context.Context, sub c.Subject, overlay string, change func(*streamLook)) (OnAir, error) {
	const stopEarlierFirst = false
	loc := subjectLocation(sub)
	return x.run(ctx, sub, overlay, stopEarlierFirst, func(ctx context.Context, oa *OnAir) error {
		lk := x.looks[loc]
		if lk == nil {
			lk = &streamLook{resume: resumeUnknown} // no state: a restart
			if x.looks == nil {
				x.looks = map[Location]*streamLook{}
			}
			x.looks[loc] = lk
		}
		if change != nil {
			change(lk)
			oa.Layout.Overlay = lk.overlay // the overlay the stream already shows
		} else {
			lk.overlay = oa.Layout.Overlay
		}
		_, canStop := x.out.(p.OrientationStopper)
		switch lk.resume {
		case resumeAdopt:
			lk.portraitRoom = oa.Room
		case resumeUnknown:
			if canStop {
				lk.doubt(oa.Room, doubtRestart)
			}
		}
		lk.resume = resumeNone
		switch lk.doubts[oa.Room] {
		case doubtFailedStart:
			if err := x.stopPortrait(ctx, oa.Room); err != nil {
				return err
			}
		case doubtRestart:
			if err := x.stopPortrait(ctx, oa.Room); err != nil {
				logus.Warningf(ctx, "meetingus stage stream: precautionary portrait stop failed, retried next Sync: session=%s: %v", loc.MeetingID, err)
				oa.PortraitUnconfirmed, oa.VerticalCause = true, errors.Join(ErrPortraitUnconfirmed, err)
			} else {
				delete(lk.doubts, oa.Room)
			}
		}
		oa.Layout = lk.layout(oa.Layout, p.StreamLandscape)
		if err := x.out.UpdateStream(ctx, p.StreamUpdate{Room: oa.Room, Layout: oa.Layout}); err != nil {
			return err
		}
		if lk.portraitRoom != oa.Room {
			return nil
		}
		x.track(loc, oa.Room)
		pl := lk.layout(oa.Layout, p.StreamPortrait)
		if err := x.out.UpdateStream(ctx, p.StreamUpdate{Room: oa.Room, Layout: pl}); err != nil {
			// Refused or not, the portrait stream still shows its last picture.
			return x.verticalFailed(ctx, oa, lk, err)
		}
		return nil
	})
}

// Ended accepts an unqualified advisory without changing tracking or sending
// provider commands. A delayed event for an earlier start can name the same
// room as its replacement, so this hint cannot prove the current stream ended.
// Tracking is retained until StopStream succeeds, including after a genuine
// natural end; provider stop refusals remain visible as ErrStreamNotCleared.
//
// Deprecated: retained for source compatibility only. Authoritative event
// reconciliation requires a separately defined active-start correlation.
func (x *StageStream) Ended(_ c.Subject, _ string) {}

// run builds the picture, delivers the provider command and clears earlier
// rooms under the same lock.
func (x *StageStream) run(ctx context.Context, sub c.Subject, overlay string, stopEarlierFirst bool, send func(context.Context, *OnAir) error) (OnAir, error) {
	x.mu.Lock()
	defer x.mu.Unlock()
	loc := subjectLocation(sub)
	defer x.drive(loc)()
	if err := x.room.bound(loc); err != nil {
		return OnAir{}, err
	}
	if x.room.cf.products[loc.Product].Room == RoomPrivateConversation {
		return OnAir{}, ErrInvalidRequest
	}
	if cause, required := x.recovery[loc]; required {
		return OnAir{}, errors.Join(ErrStreamNotCleared, cause)
	}
	oa, err := x.room.OnAirLayout(ctx, sub, overlay)
	if err != nil {
		return oa, x.stop(ctx, loc, "", err)
	}
	priorRooms := len(x.live[loc])
	if len(x.pending[loc]) > 0 {
		var causes []error
		for _, cause := range x.pending[loc] {
			causes = append(causes, cause)
		}
		if err := x.stop(ctx, loc, "", nil); err != nil {
			return oa, err
		}
		if !stopEarlierFirst {
			return oa, errors.Join(append(causes, ErrStreamStopped)...)
		}
	}
	if stopEarlierFirst {
		if err := x.stop(ctx, loc, oa.Room, nil); err != nil {
			return oa, err
		}
		if len(x.live[loc]) < priorRooms {
			// Cleanup can block after the original consent read. Resolve the
			// stored stage, room and latest consents before sending a new start.
			oa, err = x.room.OnAirLayout(ctx, sub, overlay)
			if err != nil {
				return oa, x.stop(ctx, loc, "", err)
			}
		}
	}
	if err = send(ctx, &oa); err != nil {
		// A definite refusal changed nothing (a room already tracked stays
		// tracked); anything else may be running there now.
		if !p.DefinitelyNotApplied(err) {
			x.track(loc, oa.Room)
		}
		return oa, x.stop(ctx, loc, "", err)
	}
	x.track(loc, oa.Room)
	return oa, x.stop(ctx, loc, oa.Room, nil)
}

// stop stops every tracked stream of loc except a healthy keep room. A
// previously failed stop overrides keep. It uses a fresh context so
// a cancelled request still stops them. With a nil cause it returns nil when
// all stopped. Otherwise the cause, joined with ErrStreamStopped when
// something was stopped, or ErrStreamNotCleared when a stop failed.
func (x *StageStream) stop(ctx context.Context, loc Location, keep string, cause error) error {
	var targets []string
	for _, r := range x.live[loc] {
		_, pending := x.pending[loc][r]
		if r != keep || pending {
			targets = append(targets, r)
		}
	}
	if len(targets) == 0 {
		return cause
	}
	sctx, cancel := x.room.fresh(ctx)
	defer cancel()
	errs := []error{cause}
	for _, r := range targets {
		if err := x.out.StopStream(sctx, r); err != nil {
			if prior, pending := x.pending[loc][r]; pending {
				errs = append(errs, prior)
			} else {
				if x.pending == nil {
					x.pending = map[Location]map[string]error{}
				}
				if x.pending[loc] == nil {
					x.pending[loc] = map[string]error{}
				}
				x.pending[loc][r] = cause
			}
			errs = append(errs, err)
			continue
		}
		x.forget(loc, r)
	}
	if len(errs) > 1 {
		return errors.Join(append(errs, ErrStreamNotCleared)...)
	}
	if cause == nil {
		return nil
	}
	return errors.Join(cause, ErrStreamStopped)
}

func (x *StageStream) track(loc Location, room string) {
	if !slices.Contains(x.live[loc], room) {
		x.live[loc] = append(x.live[loc], room)
	}
}

// forget drops a room whose streams (both orientations) are stopped.
func (x *StageStream) forget(loc Location, room string) {
	delete(x.pending[loc], room)
	if len(x.pending[loc]) == 0 {
		delete(x.pending, loc)
	}
	if lk := x.looks[loc]; lk != nil {
		if lk.portraitRoom == room {
			lk.portraitRoom = ""
		}
		delete(lk.doubts, room)
	}
	rooms := slices.DeleteFunc(x.live[loc], func(r string) bool { return r == room })
	if len(rooms) == 0 {
		delete(x.live, loc)
		delete(x.looks, loc)
		return
	}
	x.live[loc] = rooms
}
