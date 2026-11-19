# meetingus

Meetings for Sneat products: meeting records and timers, the meeting clock,
and the group video room. Shared by consumer products (CommittedMe, Agendum)
and by sneat.work.

The Angular library `@sneat/ext-meeting` lives here and only here: it came
from `sneat-co/sneat-apps` (`libs/meeting`, deleted there) with its history,
and this repository is its one npm publisher (from 0.3.0).

The Go backend that runs in production is still
`sneat-co/sneat-work` `backend/pkg/extensions/meetingus` (imported by
sneat-go). `backend/` here is its history up to 2026-11-13, built and tested
but consumed by nobody; whether and when it replaces the sneat-work copy is
an open decision, and until then changes go to sneat-work.

## Layout

```text
apps/
  meetingus-app/        # Ionic composition root (standalone app)
  meetingus-app-e2e/    # Playwright harness
libs/extensions/meetingus/
  meeting/              # @sneat/ext-meeting (published to npm)
  <name>/               # room for sibling meeting-type extensions
landings/               # Astro marketing site (not deployed)
backend/                # Go module github.com/sneat-co/meetingus/backend
  meetingusext/         # extension root package (snapshot, see above)
  <pkg>4meetingus/      # core packages (snapshot, see above)
  <sibling>/            # room for sibling meeting-type extensions
```

`@sneat/ext-meeting` is published by `.github/workflows/publish-ext-meeting.yml`:
bump `version` in `libs/extensions/meetingus/meeting/package.json` in the change
that needs a release, and the push of that change to `main` publishes it (a push
whose version is already on npm publishes nothing). Nothing else publishes or
deploys: the landing deploy workflow is removed.

## Backend

CI (`.github/workflows/backend-ci.yml`) runs lint/test/build on every push and
PR touching `backend/**` (100% statement coverage), and auto-tags the next
`backend/vX.Y.Z` on push to `main`.

## Frontend

CI (`.github/workflows/frontend-ci.yml`) runs `nx lint test build` on every
pull request and push to `main`. Its `meeting-e2e` job runs the meeting room's
Playwright layout tests (`libs/extensions/meetingus/meeting/e2e`).
