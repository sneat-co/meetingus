# meetingus

Meetings for Sneat products: meeting records and timers, the meeting clock,
and the group video room. Shared by consumer products (CommittedMe, Agendum)
and by sneat.work.

The Angular library `@sneat/extension-meetingus-ui` lives here and only here: it came
from `sneat-co/sneat-apps` (`libs/meeting`, deleted there) with its history,
and this repository is its one npm publisher (from 0.3.0).

The Go backend lives here too, in `backend/` (module
`github.com/sneat-co/meetingus/backend`): it came from `sneat-co/sneat-work`
`backend/pkg/extensions/meetingus` with its history (deleted there), and
sneat-go mounts `meetingusext` from here.

## Layout

```text
apps/
  meetingus-app/        # Ionic composition root (standalone app)
  meetingus-app-e2e/    # Playwright harness
libs/extensions/meetingus/
  meeting/              # @sneat/extension-meetingus-ui (published to npm)
  <name>/               # room for sibling meeting-type extensions
landings/               # Astro marketing site (not deployed)
backend/                # Go module github.com/sneat-co/meetingus/backend
  meetingusext/         # extension root package (Module, ModuleWithRoom)
  <pkg>4meetingus/      # core packages
  <sibling>/            # room for sibling meeting-type extensions
```

`@sneat/extension-meetingus-ui` is published by `.github/workflows/publish-extension-meetingus-ui.yml`:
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
