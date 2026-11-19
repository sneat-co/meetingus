# AI agent guidance

This is **meetingus**, the implementation repo of the meetings extension:
the Angular library `@sneat/extension-meetingus-ui` under `libs/extensions/meetingus/`,
the Go module `github.com/sneat-co/meetingus/backend` under `backend/`, and a
dev app in `apps/meetingus-app`. The library moved here with its git history
from sneat-apps (`libs/meeting`, deleted there); this repo is its only source
and npm publisher. The Go backend moved the same way from sneat-work
(`backend/pkg/extensions/meetingus`, `backend/pkg/flowcontactus`, deleted
there); `backend/` is its only source. Meeting-type extensions (scrums,
retrospectives) are planned to sit beside the core.

The extension's contract, when it gets one, lives in `sneat-co/sneat-ext-contracts`
(`libs/meetingus/`), not here. Keep implementation internals in this repo.

`@sneat/extension-meetingus-ui` is released by bumping its `package.json` version; the push
to `main` publishes it (README, "Frontend"). Nothing deploys from this repo.

Build against the shared platform standards.

## Building UI (forms, pages, screens, modals, wizards)

Before and while writing UI components, work through the **screen-flow checklist**:
https://github.com/sneat-co/sneat-specs/blob/main/standards/frontend-ux/flows.md
(building-block docs — cards/buttons/lists/forms/modals/states/page-layout — live
alongside it). If the `ui-flow` skill is available, invoke it.

Key rules:

- A screen isn't done until its **entry** (what links here) and **exit** (where it
  sends the user) are wired to real screens. Map the flow before building.
- After a successful **create**, redirect to the new entity's **details** page
  (using the returned id, with `replaceUrl`) — unless explicitly told otherwise.
- Don't leave orphan pages, silent failures, or disconnected wizard steps.

## Extension standards

Backend wiring, frontend apps, and UX:
https://github.com/sneat-co/sneat-libs/blob/main/docs/extension-standards/README.md
