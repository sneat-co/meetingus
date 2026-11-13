# meetingus

Meetings for Sneat products: meeting records and timers, the meeting clock,
and the group video room. Shared by consumer products (CommittedMe, Agendum)
and by sneat.work.

Being moved in from `sneat-co/sneat-apps` (`libs/meeting`, npm
`@sneat/ext-meeting`) and `sneat-co/sneat-work`
(`backend/pkg/extensions/meetingus`), with history. Until the move is
finished the old locations stay authoritative for released code.

## Layout

```text
apps/
  meetingus-app/        # Ionic composition root (standalone app)
  meetingus-app-e2e/    # Playwright harness
libs/extensions/meetingus/
  meeting/              # @sneat/ext-meeting (moving in)
  <name>/               # room for sibling meeting-type extensions
landings/               # Astro marketing site (not deployed)
backend/                # Go module github.com/sneat-co/meetingus/backend
  meetingusext/         # extension root package (moving in)
  <pkg>4meetingus/      # core packages (moving in)
  <sibling>/            # room for sibling meeting-type extensions
```

Nothing in this repository deploys or publishes yet: the landing deploy
workflow is removed, Renovate is paused (`.github/renovate.json`), and there is
no publish workflow.

## Backend

CI (`.github/workflows/backend-ci.yml`) runs lint/test/build on every push and
PR touching `backend/**` (100% statement coverage), and auto-tags the next
`backend/vX.Y.Z` on push to `main`.

## Frontend

CI (`.github/workflows/frontend-ci.yml`) runs `nx lint test build` on every
pull request and push to `main`.
