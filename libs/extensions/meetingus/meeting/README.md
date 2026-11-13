# meeting (`@sneat/ext-meeting`)

Generic building blocks for meetings, shared by every ritual surface
(stand-ups, retrospectives, scheduled calls).

## Meeting clock

`meetingClock(interval, now)` reads any planned stretch of time — a whole
meeting, one member's turn, a retrospective stage — at a given instant:
upcoming, running or over, with whole seconds to the start, elapsed, left and
overtime. `readMeetingClock(clock, mode)` turns that into words and numbers.
Both are pure (no Angular, no timers), so they work in components, on a
server and in tests.

`<sneat-meeting-clock>` shows it. It counts down what is left by default; the
viewer can press it to count up instead, and the host can remember that
choice through the two-way `mode`.

```html
<sneat-meeting-clock [startsAt]="session.startsAt" [plannedSeconds]="session.minutes * 60" [(mode)]="clockMode" />
```

| Input            | Meaning                                                                                                                                                                                               |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `startsAt`       | A `Date` or ISO-8601 instant. Give strings an offset or `Z`; without one they are read in the device's time zone.                                                                                     |
| `plannedSeconds` | Planned length.                                                                                                                                                                                       |
| `mode`           | `'remaining'` (count down, default) or `'elapsed'` (count up). Two-way.                                                                                                                               |
| `switchable`     | `false` fixes the mode. Default `true`.                                                                                                                                                               |
| `now`            | The host's clock. Left out, the component ticks on each second in the browser (no timer runs on a server or when `now` is given).                                                                     |
| `pausedAt`       | Holds the clock still at that instant. A server timer "N seconds elapsed, stopped at T" is `startsAt = T − N s`, `pausedAt = T`. To resume, drop it and set `startsAt` to now minus the elapsed time. |
| `urgentSeconds`  | How close to the planned end the clock turns urgent. Left out: 60, or a fifth of the plan when that is less; a value given is used as is. Overtime is always urgent.                                  |
| `labels`         | Every word it says: the four labels, "Paused", the two switch hints, the units (`s`, `min`, `h`, `d`) and `phrase(label, value)` for languages that order them differently.                           |

Style it with `--sneat-meeting-clock-color`, `-accent`, `-urgent`, `-track`,
`-track-height`, `-label-size`, `-value-size` and `-radius`. The urgent colour defaults to a dark orange meant for light
backgrounds; set `--sneat-meeting-clock-urgent` on dark themes. It uses plain
Angular and CSS, no UI kit.

## Video room (`<sneat-meeting-room>`)

A provider-neutral room surface for a small group call: before entry it is an
invitation inside the stage (who is here, one Start or Join button), in the
call it is the stage, one row of Mute / Stop video / Exit and the people, and
after a failure it is a calm notice with the next action and "Back to
session". The call itself is carried by an adapter (`MeetingMediaAdapter`).

```ts
providers: [
  // Recommended: the room creates and destroys its own adapter per mount.
  { provide: MEETING_MEDIA_ADAPTER_FACTORY, useValue: () => new MyAdapter() },
  // Or give it one you keep alive: MEETING_MEDIA_ADAPTER (the room only leaves the call).
];
```

```html
<sneat-meeting-room
  [labels]="labels"                <!-- a COMPLETE label set: MEETING_ROOM_LABELS_EN, or your own language -->
  [requestEntry]="requestEntry"    <!-- (signal) => Promise<{ credential, roomUrl?, roomRef? }>; reject with { reason, message?, retryable? } -->
  [presentCount]="count"           <!-- Start only when known to be 0; unknown shows Join and no count -->
  [presentNames]="['Maria', 'Daniel']"
  [opensAt]="opensAt" [recording]="{ state: 'recording' }" testLabel="TEST"
  (entered)="..." (exited)="..." (failed)="..." (back)="router.navigate(...)"
>
  <div class="agenda">side content (never remounts the media)</div>
  <p roomPrejoin>consent line shown in the invitation</p>
</sneat-meeting-room>
```

Include the theme tokens once in the host's global styles (the room still
works without them, in the browser's system colours):

```json
"styles": ["node_modules/@sneat/ext-meeting/styles/meeting-room-theme.css"]
```

(inside this monorepo: `libs/meeting/styles/meeting-room-theme.css`). Tokens:
`--sneat-meeting-room-color`, `-muted`, `-surface`, `-line`, `-accent`,
`-accent-contrast`, `-danger`, `-danger-contrast` (text on the solid danger
of Exit and the recording pill; must reach 4.5:1 on `-danger`), `-danger-text`,
`-stage`, `-stage-color`,
`-radius`, `-gap`; each falls back to Ionic's variable. Ionic's dark palette
is used as it is; the room's own dark danger text follows `color-scheme`, or
`data-theme="dark"` / `class="dark"` / `class="ion-palette-dark"`. Without the
theme file the room inherits the page's text colour and tints from it.

Outputs: `(exited)` carries `{ cause: 'user' | 'ended' | 'failed' | 'removed' }`
and fires only after the call was joined (a failure while joining is only
`(failed)`). Navigate away on `exited` when the cause is `user`. After Exit
the room offers "Back to session" (primary, `(back)`) and "Rejoin". The
entry is requested again once, silently, when it comes back `entry-expired`.

Adapter rules: do not touch `window`, devices or the network before `join`
(the room creates a factory adapter only in the browser, after its first
render); `join` after `destroy` rejects; `failed` means media has been
released; draw one root element with class `sneat-meeting-media-root` that
fills the container. `drawsParticipantNames` hides the people strip
(`roster="auto"`); `drawsOwnControls` hides Mute and Stop video.
`FakeMeetingMediaAdapter` for tests and demos is in
`@sneat/ext-meeting/testing`; it never keeps a credential.

This library was generated with [Nx](https://nx.dev).

## Running unit tests

Run `nx test meeting` to execute the unit tests.
