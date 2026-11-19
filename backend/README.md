# Meetingus backend

Go module `github.com/sneat-co/meetingus/backend`, rooted in `backend/`.
Moved in with its history from sneat-work `backend/pkg/extensions/meetingus`
(plus `backend/pkg/flowcontactus`, now `contactus4meetingus`); both are
deleted there. This is the only source: sneat-go mounts
`meetingusext.Module()` / `meetingusext.ModuleWithRoom(...)` from here, with
the meeting types below.

The imported history starts at sneat-work `7defa72` ("feat(flow): extract
backend module (#7)", 2026-07-21). Older history of this code is in
sneat-go, where it lived before; `git blame` stops at that commit.

| Package | What it is |
|---|---|
| `meetingusext` | Extension root: `Module()` for the host (`sneat-go`) |
| `const4meetingus` | Extension ID `meetingus` |
| `dbo4meetingus` | Meeting records (`spaces/{id}/ext/{extID}/meetings`) |
| `facade4meetingus` | Meeting and timer commands |
| `api4meetingus` | HTTP handlers |
| `contactus4meetingus` | The read projection of a space's Contactus record that a meeting roster needs |
| `agenda4meetingus` | Pure agenda scheduler for a session |
| `attendance4meetingus` | Pure interval maths for attendance |
| `consent4meetingus` | Pure, storage-agnostic recording-consent rules |
| `consentstore4meetingus` | Firestore (dalgo) store of consent |
| `contract4meetingus` | Product-facing ports of the reusable room (`roomtest`: their contract tests) |
| `provider4meetingus` | Provider-neutral video transport port |
| `daily4meetingus` | `provider4meetingus.Transport` on the Daily REST API |
| `feed4meetingus` | Generic provider-event inbox |
| `meetingtime4meetingus` | Connection-evidence type shared by the room and attendance |
| `room4meetingus` | Group room entry core |
| `roomagenda4meetingus` | The room's agenda (plan and live) |
| `roomconsent4meetingus` | The room's recording-consent service |
| `internal/dailyfake` | In-process fake of the Daily REST endpoints (tests only) |

Meeting-type extensions built on meetings sit beside the core in this
module as `backend/<extension>/`, with the same convention as the core:
subpackages `<pkg>4<extension>` and the root package `<extension>ext`.
Two are here, moved with their history from sneat-work
(`backend/pkg/extensions/<extension>`, 2026-11-19; older history is in
sneat-go):

- `backend/scrumus/`: daily scrums (`scrumusext.Extension()`);
- `backend/retrospectus/`: retrospectives (`retrospectusext.Extension()`).

They build on `facade4meetingus` and `dbo4meetingus`. Living in the same
module keeps that an internal dependency, not one extension importing
another's implementation across repositories.

Unlike the extension standard
([`extension-backend-architecture.md`](https://github.com/sneat-co/sneat-specs/blob/main/standards/extension-backend-architecture.md),
dalgo-only with ports), this code still depends on `sneat-go-core`,
`sneat-core-modules` and the Contactus contract, as it did in sneat-work.

CI (`.github/workflows/backend-ci.yml`) runs lint, test (100% statement
coverage) and build, and tags the next `backend/vX.Y.Z` on push to `main`.
