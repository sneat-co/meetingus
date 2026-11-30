Byte-for-byte copies of the backend's wire goldens in sneat-work. Never edit or reformat them; re-copy after a backend change.

Agenda, at backend commit 00181f7 on `main` (2026-11-13). `meeting-agenda-wire.spec.ts` checks the mirror (`meeting-agenda-wire.ts`) against every one of them:

- `backend/pkg/extensions/meetingus/roomagenda4meetingus/testdata/agenda-view-wire.json`, `agenda-adjust-wire.json` and `agenda-view-items-wire.json` (a plan with agenda items: topic slots, a refused and an applied topic adjustment);
- `backend/pkg/extensions/meetingus/agenda4meetingus/testdata/timeline-wire.json` and `timeline-wire-topics.json` (the core's timeline, without and with topics).

Consent, at merge commit dd5f06502216b7f501ce518fbf9a2d79be43ff68 on `integration/group-room` (sneat-work PR 81). `meeting-consent-wire.spec.ts` checks the mirror (`meeting-consent-wire.ts`) and the disclosure hash against them:

- `backend/pkg/extensions/meetingus/roomconsent4meetingus/testdata/consent-view-wire.json`, `consent-answer-wire.json` and `disclosure-hash-vectors.json`.
