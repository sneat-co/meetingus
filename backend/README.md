# Meetingus backend

Go module `github.com/sneat-co/meetingus/backend`, rooted in `backend/`.
Moved in with its history from sneat-work `backend/pkg/extensions/meetingus`
(plus `backend/pkg/flowcontactus`, now `contactus4meetingus`).

| Package | What it is |
|---|---|
| `meetingusext` | Extension root: `Module()` for the host (`sneat-go`) |
| `const4meetingus` | Extension ID `meetingus` |
| `dbo4meetingus` | Meeting records (`spaces/{id}/ext/{extID}/meetings`) |
| `facade4meetingus` | Meeting and timer commands |
| `api4meetingus` | HTTP handlers |
| `contactus4meetingus` | The read projection of a space's Contactus record that a meeting roster needs |

Meeting-type extensions built on meetings (scrums, retrospectives) can sit
beside the core as `backend/<extension>/…`.

Unlike the extension standard
([`extension-backend-architecture.md`](https://github.com/sneat-co/sneat-specs/blob/main/standards/extension-backend-architecture.md),
dalgo-only with ports), this code still depends on `sneat-go-core`,
`sneat-core-modules` and the Contactus contract, as it did in sneat-work.

CI (`.github/workflows/backend-ci.yml`) runs lint, test (100% statement
coverage) and build, and tags the next `backend/vX.Y.Z` on push to `main`.
