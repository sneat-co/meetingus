//go:build firestore_e2e

// Package e2e4retrospectus contains an end-to-end test that exercises the full
// retrospectus flow against a REAL Firestore emulator (not mocks).
//
// The whole package is guarded by the `firestore_e2e` build tag, so a normal
// `go test ./...` (without the tag and without the emulator) does not compile or
// run it and stays green. To run it, start the Firestore emulator (needs the
// gcloud CLI with its cloud-firestore-emulator component, and Java):
//
//	gcloud emulators firestore start --host-port=127.0.0.1:8080 --project=demo-sneat-e2e
//
// then, from backend/ in another terminal:
//
//	FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 go test -count=1 -tags firestore_e2e -run TestRetroE2E ./retrospectus/e2e4retrospectus/
//
// Ids are fresh per run, so one emulator can serve repeated runs.
package e2e4retrospectus

import (
	"context"
	"os"
	"testing"
	"time"

	"cloud.google.com/go/firestore"
	"github.com/dal-go/dalgo/dal"
	"github.com/dal-go/dalgo2firestore"
	"github.com/dal-go/record"
	"github.com/sneat-co/meetingus/backend/retrospectus/const4retrospectus"
	"github.com/sneat-co/meetingus/backend/retrospectus/dbo4retrospectus"
	"github.com/sneat-co/sneat-core-modules/spaceus/facade4spaceus"
	"github.com/sneat-co/sneat-ext-contracts/contactus/contactusmodels/briefs4contactus"
	"github.com/sneat-co/sneat-go-core/coretypes"
	"github.com/sneat-co/sneat-go-core/facade"
	"github.com/sneat-co/sneat-go-core/sneatauth"
)

// emulatorProjectID is the demo project id the emulator runs under. It matches the
// --project in the emulator command above. Overridable via FIRESTORE_E2E_PROJECT.
func emulatorProjectID() string {
	if v := os.Getenv("FIRESTORE_E2E_PROJECT"); v != "" {
		return v
	}
	return "demo-sneat-e2e"
}

// newEmulatorClient creates a Firestore client that talks to the local emulator.
// The cloud.google.com/go/firestore client automatically routes to the emulator
// when FIRESTORE_EMULATOR_HOST is set (see the package doc).
func newEmulatorClient(t *testing.T, ctx context.Context) *firestore.Client {
	t.Helper()
	if os.Getenv("FIRESTORE_EMULATOR_HOST") == "" {
		t.Skip("FIRESTORE_EMULATOR_HOST is not set; skipping Firestore e2e (start the Firestore emulator; see the package doc)")
	}
	client, err := firestore.NewClient(ctx, emulatorProjectID())
	if err != nil {
		t.Fatalf("failed to create Firestore emulator client: %v", err)
	}
	t.Cleanup(func() { _ = client.Close() })
	return client
}

// emulatorClient holds the raw Firestore client for the running test so the
// read/assert helpers can read documents straight from the emulator.
var emulatorClient *firestore.Client

// setupEmulatorDB points facade.GetSneatDB at a real dalgo-over-firestore DB
// backed by the emulator, for the duration of the test, and keeps the raw
// firestore client in emulatorClient so the test can read documents straight
// from the emulator to assert on the persisted shape. The previous default
// provider is restored on cleanup.
func setupEmulatorDB(t *testing.T, ctx context.Context) context.Context {
	t.Helper()
	client := newEmulatorClient(t, ctx)
	db := dalgo2firestore.NewDatabase("(default)", client)

	emulatorClient = client
	// CreateSpace needs a contactus contributor, which the contactus extension
	// registers in a real host. Meetingus may not import that implementation, and
	// seedSpaceMembership writes the contactus space itself, so register one
	// that adds no records.
	facade4spaceus.RegisterContactusSpaceContributor(noContactusRecords{})
	// The seed helpers call facades with context.Background(), which the
	// context override below never reaches: install the emulator as the default
	// provider too, and put the previous one back afterwards.
	var previous facade.SneatDBProvider
	facade.UpdateDefaultSneatDBProvider(func(p facade.SneatDBProvider) facade.SneatDBProvider {
		previous = p
		return func(context.Context) (dal.DB, error) { return db, nil }
	})
	t.Cleanup(func() {
		emulatorClient = nil
		facade.SetDefaultSneatDBProvider(previous)
	})

	return facade.WithSneatDB(ctx, db)
}

// readRetroDoc reads the canonical retrospective document
// spaces/{spaceID}/ext/retrospectus/meetings/{meetingID} straight from the
// emulator via the Firestore SDK (bypassing dalgo) and decodes it into a
// Retrospective. This proves the data is really persisted at the canonical path.
func readRetroDoc(t *testing.T, spaceID coretypes.SpaceID, meetingID string) *dbo4retrospectus.Retrospective {
	t.Helper()
	if emulatorClient == nil {
		t.Fatal("emulatorClient is nil (setupEmulatorDB not called?)")
	}
	docRef := emulatorClient.
		Collection("spaces").Doc(string(spaceID)).
		Collection("ext").Doc(const4retrospectus.ExtensionID).
		Collection("meetings").Doc(meetingID)
	snap, err := docRef.Get(context.Background())
	if err != nil {
		t.Fatalf("reading canonical retro doc %s: %v", docRef.Path, err)
	}
	retro := new(dbo4retrospectus.Retrospective)
	if err = snap.DataTo(retro); err != nil {
		t.Fatalf("decoding retro doc %s: %v", docRef.Path, err)
	}
	return retro
}

// overrideAuthUserInfo makes sneatauth.GetUserInfo return a synthetic auth user
// for the given uid/email, so facade4auth.CreateUserRecords can create a real
// user record without a live Firebase auth backend. This is the sole "auth
// records are out of scope" seam; everything else goes through real facades.
func overrideAuthUserInfo(t *testing.T, byUID map[string]authUser) {
	t.Helper()
	original := sneatauth.GetUserInfo
	sneatauth.GetUserInfo = func(_ context.Context, uid string) (*sneatauth.AuthUserInfo, error) {
		u, ok := byUID[uid]
		if !ok {
			return &sneatauth.AuthUserInfo{
				AuthProviderUserInfo: &sneatauth.AuthProviderUserInfo{UID: uid},
			}, nil
		}
		return &sneatauth.AuthUserInfo{
			AuthProviderUserInfo: &sneatauth.AuthProviderUserInfo{
				UID:         uid,
				Email:       u.email,
				DisplayName: u.fullName,
				ProviderID:  "password",
			},
			EmailVerified: true,
		}, nil
	}
	t.Cleanup(func() { sneatauth.GetUserInfo = original })
}

type authUser struct {
	uid      string
	email    string
	fullName string
}

// noContactusRecords is the CreateSpace contactus contributor for this test:
// seedSpaceMembership persists the contactus space and member instead.
type noContactusRecords struct{}

func (noContactusRecords) BuildSpaceCreationRecords(coretypes.SpaceID, string, briefs4contactus.ContactBrief, time.Time, string) ([]record.Record, error) {
	return nil, nil
}
