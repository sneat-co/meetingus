# Meetingus backend

Go module `github.com/sneat-co/meetingus/backend`, rooted in `backend/`.
Moved in with its history from sneat-work `backend/pkg/extensions/meetingus`
(plus `backend/pkg/flowcontactus`, now `contactus4meetingus`).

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

Meeting-type extensions built on meetings (scrums, retrospectives) sit
beside the core in this module as `backend/<extension>/`, with the same
convention as the core: subpackages `<pkg>4<extension>` and the root package
`<extension>ext` (for example `backend/scrumus/scrumusext`,
`scrumusext.Extension()`).

Unlike the extension standard
([`extension-backend-architecture.md`](https://github.com/sneat-co/sneat-specs/blob/main/standards/extension-backend-architecture.md),
dalgo-only with ports), this code still depends on `sneat-go-core`,
`sneat-core-modules` and the Contactus contract, as it did in sneat-work.

CI (`.github/workflows/backend-ci.yml`) runs lint, test (100% statement
coverage) and build, and tags the next `backend/vX.Y.Z` on push to `main`.
