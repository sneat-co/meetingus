Byte-for-byte copies of the backend's wire goldens in sneat-work, at backend commit 00181f7 on `main` (2026-11-13). Never edit or reformat them; re-copy after a backend change. `meeting-agenda-wire.spec.ts` checks the mirror (`meeting-agenda-wire.ts`) against every one of them:

- `backend/pkg/extensions/meetingus/roomagenda4meetingus/testdata/agenda-view-wire.json`, `agenda-adjust-wire.json` and `agenda-view-items-wire.json` (a plan with agenda items: topic slots, a refused and an applied topic adjustment);
- `backend/pkg/extensions/meetingus/agenda4meetingus/testdata/timeline-wire.json` and `timeline-wire-topics.json` (the core's timeline, without and with topics).
