# room (`@sneat/ext-meeting-room`)

The smallest shared frontend client for a meetingus call room. It asks the
server (`room_enter`, `room_enter_status` of the shared room API) to admit the
signed-in person and then joins a Daily frame with the returned `roomURL` and
`token`. Tokens live about two minutes, so the join happens at once; the token
stays in a local variable and is never logged, emitted or stored.

```ts
import { MeetingusRoomClient } from '@sneat/ext-meeting-room';

private readonly room = inject(MeetingusRoomClient);

this.room.enter({ product: 'committedme', spaceID, meetingID }, hostElement).subscribe((s) => {
  // s.kind: 'entering' | 'waiting' | 'joined' | 'refused' | 'left'
});
await this.room.leave();
```

- Every attempt uses a new `requestID`. A retry-class refusal
  (`rate_limited`, `checking_devices`, HTTP 429) emits `waiting` with the
  server's `retryAfter` and enters again with a new `requestID`. A pending
  attempt (`in_progress`) is polled through `room_enter_status`.
- `refused` carries `class: 'policy'` (show the reason) or `'service'`
  (something broke; try again later).
- The frame comes from `MEETINGUS_ROOM_FRAME_FACTORY`; the default lazy-imports
  `@daily-co/daily-js` (peer dependency) and creates the frame with the leave
  and fullscreen buttons. Provide your own factory in tests.
- Needs `SneatApiService` (`@sneat/api`) for the HTTP calls.
