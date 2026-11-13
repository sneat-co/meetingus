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
invitation inside the stage (who is here, one Start or Join button, and
"Check camera" when the adapter can preview), in the call it is the stage,
one row of Mute / Stop video / Settings / Exit and the people, and after a
failure it is a calm notice with the next action and "Back to session". The
call itself is carried by an adapter (`MeetingMediaAdapter`).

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
  [delight]="{ recordingPulse: false }"  <!-- optional: turn single touches off -->
  (entered)="..." (exited)="..." (cancelled)="..." (failed)="..." (back)="router.navigate(...)"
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
`-stage`, `-stage-color`, `-off` and `-off-contrast` (the filled "off" state of
Mute and Stop video), `-panel` (the opaque Settings panel and list of people),
`-radius`, `-gap`; each falls back to Ionic's variable. Ionic's dark palette
is used as it is; the room's own dark defaults follow `color-scheme` where the
browser has `light-dark()` (Safari 17.5+), and `data-theme="dark"` /
`class="dark"` / `class="ion-palette-dark"` in every browser (Safari 16 too).
Without the theme file the room inherits the page's text colour and tints from
it.

Layout: the stage never pushes the controls below the fold. Its height is
capped at the viewport less what sits above the room and the rows below it.
Set `--smr-viewport-offset` (a length; default `0`) on the room or an
ancestor when the host knows what is above it (an Ionic toolbar, a session
header); left unset, the room measures its own distance from the top of the
page at the first render and on every resize (window, visual viewport, page).
On wide screens the stage is never wider than 16:9 of that height and is
centred. Settings opens upward over the bottom of the stage on wide screens
and as an inline panel under the controls on phones; Escape or a tap outside
closes it and Escape gives the keyboard back to Settings. When the people
strip overflows it fades at the edge there is more to scroll to and ends in a
"+N" chip that opens the full list over the stage (focus moves into it;
Escape returns to the chip).

Outputs: `(exited)` carries `{ cause: 'user' | 'ended' | 'failed' | 'removed' }`
and fires only after the call was joined (a failure while joining is only
`(failed)`). Navigate away on `exited` when the cause is `user`. `(cancelled)`
fires instead when Exit is pressed while still joining: the person never got
in, and the room shows the invitation again (navigate on it too if Exit
should leave the page). After Exit the room offers "Back to session"
(primary, `(back)`) and "Rejoin"; after a refusal or a failure that cannot
be retried, "Back to session" is the one, primary, action. The entry is
requested again once, silently, when it comes back `entry-expired`.

Focus and speech: when the pressed button gives way to the next step, focus
moves there (the microphone toggle in the call, the notice after a failure,
the entry button back at the invitation), never away from something the
person chose elsewhere on the page. A notice that receives focus is not
repeated by the live region; one that does not is announced there.

Small touches (`[delight]`, each on unless set to `false`): `speakingRing`
(a gentle ring around whoever speaks), `layoutTransition` (people slide into
place in the strip as someone joins or leaves), `joiningPeople` (who is
there, under "Joining…"), `connectionHint` ("Your connection is unstable" in
the status line, only while the adapter reports `connectionQuality` as
`poor`) and `recordingPulse` (the recording pill pulses once when recording
starts). All motion stops under `prefers-reduced-motion`, and none of them
moves the layout.

Labels: the words added in this version (`checkCamera`, `hidePreview`,
`poorConnection`, `showEveryone`, `close`) are optional in
`IMeetingRoomLabels`; a set without them gets the English words, and
`withMeetingLabels` warns about them in dev mode.

Adapter rules: do not touch `window`, devices or the network before `join`
(the room creates a factory adapter only in the browser, after its first
render); `join` after `destroy` rejects; `failed` means media has been
released; draw one root element with class `sneat-meeting-media-root` that
fills the container. `drawsParticipantNames` hides the people strip
(`roster="auto"`); `drawsOwnControls` hides Mute and Stop video. Optional:
`preview(container, signal)` shows the person their own camera before they
join, called only after they press "Check camera" (never on its own, so no
permission prompt appears unasked); release the camera when `signal` aborts
(hidden, Join pressed, the room gone). Optional: `connectionQuality`, a
signal of `'good' | 'poor'`; report `poor` only once it has lasted a few
seconds.
`FakeMeetingMediaAdapter` for tests and demos is in
`@sneat/ext-meeting/testing`; it never keeps a credential.

This library was generated with [Nx](https://nx.dev).

## Running unit tests

Run `nx test meeting` to execute the unit tests.
