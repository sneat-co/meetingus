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
page at the first render, when the call starts, and whenever the window, the
visual viewport or anything from the room up to its scrolling container
changes size (a header above it that loads later). On wide screens the stage
is never wider than 16:9 of that height and is centred, and the status line,
the controls and the people line up with its edges. The status line keeps its
place while joining, so the controls do not move when the call connects.
Settings opens upward over the bottom of the stage on wide screens, its
pickers side by side in equal columns, and as an inline panel under the
controls on phones, the pickers stacked; in the tab order it comes right
after Settings, before Exit. Escape or a tap outside closes it and Escape
gives the keyboard back to Settings. Settings that is open has an accent
ring, distinct from the filled "off" of Mute and Stop video. When the people
strip overflows it fades at the edge there is more to scroll to and ends in a
"+N" chip that opens the full list over the stage (focus moves into it, and
its foot fades while there is more below; Escape returns to the chip, or to
the first person when everyone now fits). Mute and camera flags on people are
neutral, not red: red is kept for Exit and recording.

Control labels: never cut. On wide screens the buttons are equal, each as
wide as the longest full action phrase of any of them in either state
(`mute` or `unmute`, `stopVideo` or `startVideo`, `settings`, `exit` or
`leaving`; 120 to 240 px), so toggling never moves the row, and the row stays
one line (a phrase too long for a narrow column wraps inside its button). On
phones (the call's column under 600 px, whatever the window) four buttons
share the width at 12 px or more, so a label has about **9 characters**
(`MEETING_CONTROL_LABEL_BUDGET`). English fits as it is. For other languages
give short words: `muteShort`, `unmuteShort`, `stopVideoShort`,
`startVideoShort`, `settingsShort`, `exitShort`, shown only on phones. Nouns
are fine where the action cannot fit: the slashed icon and the filled "off"
style show the state. The library ships recommended sets,
`MEETING_ROOM_SHORT_LABELS_DE` (Mikrofon, Kamera, Geräte, Verlassen) and
`MEETING_ROOM_SHORT_LABELS_RU` (Микрофон, Камера, Настройки, Выйти):

```ts
labels = { ...myGermanLabels, ...MEETING_ROOM_SHORT_LABELS_DE };
```

The full phrase stays the button's accessible name, and the tooltip of the
short word where one shows (never a tooltip repeating the visible label);
when the short word is not part of it, the name starts with the short word
("Mikrofon, Stummschalten"), so what is seen can be said to voice control.
A word over the budget wraps onto a second line rather than being cut, and
the room warns about it in dev mode: a short word, or, in a set without one,
the full word a phone falls back to (`meetingControlLabelProblems(labels)`
lists them, for a test of your own set).

Outputs: `(exited)` carries `{ cause: 'user' | 'ended' | 'failed' | 'removed' }`
and fires only after the call was joined (a failure while joining is only
`(failed)`). Navigate away on `exited` when the cause is `user`.
`(cancelled)` carries `{ stage: 'entry' | 'joining' }` and fires when the
person gives up before getting in: Cancel while the entry is asked for
(`entry`), or Exit while the call is connecting (`joining`). The room shows
the invitation again. If Exit should leave the page, navigate only on
`stage: 'joining'`: `entry` is the invitation's Cancel, which only stops
waiting. It never fires together with `exited`. After Exit the room offers "Back to session"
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
`poorConnection`, `showEveryone`, `close`, `waitingForCamera`,
`joinWithoutCamera`, `checkCameraAgain`, `previewTimeout` and the short
control words) are optional in
`IMeetingRoomLabels`; a set without them gets the English words (the short
control words fall back to the set's own full words), and `withMeetingLabels`
warns about them in dev mode.

Camera check: "Check camera" shows the adapter's preview as the picture of
the invitation (full width, 16:9), with "Waiting for the camera…" until it
shows; after `previewTimeoutMs` (default 20 s) it gives up and says so ("The
camera did not start."). The picture stays up while the entry is asked for
("Connecting…") and goes when the call starts. When the check finds the
camera blocked, "Join without camera" (the audio-only path) becomes the
primary button, with Join kept for once the person allows it. When it finds
no camera, or the camera never started, a plain Join cannot work: the card
offers "Join without camera" and "Check camera again" (or "Try again" after
the timeout). With `allowAudioOnly` `false` Join stays the primary button.

Adapter rules: do not touch `window`, devices or the network before `join`
(the room creates a factory adapter only in the browser, after its first
render); `join` after `destroy` rejects; `failed` means media has been
released; draw one root element with class `sneat-meeting-media-root` that
fills the container. `drawsParticipantNames` hides the people strip
(`roster="auto"`); `drawsOwnControls` hides Mute and Stop video. Optional:
`preview(container, signal)` shows the person their own camera before they
join, called only after they press "Check camera" (never on its own, so no
permission prompt appears unasked); when `signal` aborts, empty the
container and release the camera. One exception: `signal.reason === 'join'`
means the room calls `join` next, synchronously in the same task, for a call
that starts with the camera on, so you may keep the camera tracks for it, as
a Daily call object does with `startCamera()` then `join()`. An adapter that
keeps them MUST release them if `join` is not called within that task, and
when `leave` or `destroy` is called. Every other abort has no reason or
another one (Hide, `'timeout'`, the room gone, the entry refused, failed,
timed out or cancelled, a host refusal, a call that starts with the camera
off or "Join without camera") and means let go now. A
`preview` may stay pending while a permission prompt is open; the room waits
and aborts it on timeout. Optional: `connectionQuality`, a
signal of `'good' | 'poor'`; report `poor` only once it has lasted a few
seconds.
`FakeMeetingMediaAdapter` for tests and demos is in
`@sneat/ext-meeting/testing`; it never keeps a credential.

This library was generated with [Nx](https://nx.dev).

## Running unit tests

Run `nx test meeting` to execute the unit tests.
