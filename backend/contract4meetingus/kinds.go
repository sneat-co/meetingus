package contract4meetingus

import (
	"errors"
	"slices"
)

// Show kinds (AskStage). The roles rule (owner, 2026-11-16, "Yes, roles
// rule"): a person's kind in a show room MIRRORS the role their contact holds
// on the show in Calendarius (rolesOfItem: host, moderator, speaker;
// calendarius dbo4calendarius/participant_role.go). The product reads the
// role through the Calendarius show-role resolver at every authorisation, so
// the kind is set at entry, rechecked on every reconnect, and removing the
// role blocks re-entry. Nothing beyond the mirrored value is stored. A
// caller (queued) is never in the room; an invited show guest has their own
// kind, KindGuest (not a speaker: no call-in turn). KindOrganizer
// is Calendarius's "organizer": the Space's owner or admin, who enters
// backstage (owner, Q2, 2026-11-16) without holding a show role.
const (
	KindHost      ParticipantKind = "host"
	KindModerator ParticipantKind = "moderator"
	KindSpeaker   ParticipantKind = "speaker"
	KindOrganizer ParticipantKind = "organizer"
	// KindGuest is a show guest invited ahead of time (AskStage guest
	// invite; owner approved storage S4, 2026-11-19: the kind is stored in
	// the existing admission ledger kind field, no new collection). Like a
	// host or moderator, a guest is admitted in the schedule's normal window
	// (OpensAt is the backstage check-in, ~15 minutes early), gets a sending
	// token and is not turn-gated (the room's speaker gate applies to
	// KindSpeaker only). A guest is on air only when the host lists them on
	// the stage, and the broadcast still excludes them without an affirmative
	// broadcast consent, as for every show participant.
	KindGuest ParticipantKind = "guest"
	// KindViewer is a view-only show participant (askstage spec
	// video-without-stream): their token can receive but never send, and
	// they start with camera and microphone off. A viewer is never on air,
	// never a speaker and never passes the broadcast gate. ShowKinds does not
	// include it: a show binding that admits viewers lists it explicitly
	// (append(ShowKinds(), KindViewer)).
	KindViewer ParticipantKind = "viewer"
)

// MaxKindSet bounds a KindSet: every known kind once.
const MaxKindSet = 8

// ErrInvalidKind: an unknown participant kind, or a kind set with an
// unknown or repeated kind or more than MaxKindSet entries.
var ErrInvalidKind = errors.New("meetingus: invalid participant kind")

// GroupKinds are the group-call kinds (CommittedMe): member and mentor. It is
// what a binding admits when it names no kinds.
func GroupKinds() []ParticipantKind { return []ParticipantKind{KindMember, KindMentor} }

// ShowKinds are the show kinds: host, moderator, speaker, organizer and
// guest.
func ShowKinds() []ParticipantKind {
	return []ParticipantKind{KindHost, KindModerator, KindSpeaker, KindOrganizer, KindGuest}
}

// Validate accepts only a known kind.
func (k ParticipantKind) Validate() error {
	switch k {
	case KindMember, KindMentor, KindHost, KindModerator, KindSpeaker, KindOrganizer, KindGuest, KindViewer:
		return nil
	}
	return ErrInvalidKind
}

// ViewOnly reports whether the kind may only watch and listen (KindViewer).
func (k ParticipantKind) ViewOnly() bool { return k == KindViewer }

// KindSet is the set of kinds a product's room admits. Empty means
// GroupKinds, so a product that names none keeps the member and mentor
// behaviour.
type KindSet []ParticipantKind

// Validate checks at most MaxKindSet known, distinct kinds.
func (s KindSet) Validate() error {
	if len(s) > MaxKindSet {
		return ErrInvalidKind
	}
	for i, k := range s {
		if k.Validate() != nil || slices.Contains(s[:i], k) {
			return ErrInvalidKind
		}
	}
	return nil
}

// Admits reports whether a decision of kind k is admissible under the set.
// An unknown kind is never admitted.
func (s KindSet) Admits(k ParticipantKind) bool {
	if k.Validate() != nil {
		return false
	}
	if len(s) == 0 {
		return slices.Contains(GroupKinds(), k)
	}
	return slices.Contains(s, k)
}
