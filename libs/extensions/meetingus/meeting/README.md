# meeting (`@sneat/extension-meetingus-ui`)

Formerly published as `@sneat/ext-meeting` (to 0.3.0) and briefly as
`@sneat/extension-meetingus` (0.4.0 and 0.4.1); both are deprecated. It is now
`@sneat/extension-meetingus-ui` (from its 0.4.1): other extensions may import an extension's
`-contract`, `-ui` or `-shared` package, never its bare runtime package.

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
the setup check, "Check your camera and mic", when the adapter can preview), in the call it is the stage,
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
  [requestEntry]="requestEntry"    <!-- (signal) => Promise<{ credential, roomUrl?, roomRef?, issuedAt? }>; reject with { reason, message?, retryable?, backFirst? } -->
  [presentCount]="count"           <!-- Start only when known to be 0; unknown shows Join and no count -->
  [presentNames]="['Maria', 'Daniel']"
  [opensAt]="opensAt" [recording]="{ state: 'recording' }" testLabel="TEST"
  [delight]="{ recordingPulse: false }"  <!-- optional: turn single touches off -->
  (entered)="..." (exited)="..." (cancelled)="..." (failed)="..." (back)="router.navigate(...)"
>
  <div class="agenda">side content (never remounts the media)</div>
  <p roomPrejoin>a line shown in the invitation, under its buttons</p>
  <sneat-meeting-consent roomConsent ... />  <!-- a question that must outlive Join -->
</sneat-meeting-room>
```

Include `meeting-room-theme.css` once in the host's global styles: it gives
the room its intended look. The first app that mounts `<sneat-meeting-room>`
adds it to its `angular.json` `styles` in that same change. Without it the
room still works, in the browser's system colours, and these parts are
plainer: the notice after a call is a plain line (no card, its alert icon
not red), the invitation's icon is small (22 px) and the names under it
plain text, and the stage over the consent card keeps all four rounded
corners.

```json
"styles": ["node_modules/@sneat/extension-meetingus-ui/styles/meeting-room-theme.css"]
```

(inside this monorepo: `libs/extensions/meetingus/meeting/styles/meeting-room-theme.css`). Tokens:
`--sneat-meeting-room-color`, `-muted`, `-surface`, `-line`, `-accent`,
`-accent-contrast`, `-danger`, `-danger-contrast` (text on the solid danger
of Exit and the recording pill; must reach 4.5:1 on `-danger`), `-danger-text`,
`-stage`, `-stage-color`, `-stage-panel` and `-stage-panel-color` (the
surface and words of the in-call consent prompt and "can't be shown" line
where they lie over the stage, on screens over 600 px wide; default
`#14151a` / `#e9eaee`, so a light `-stage` with dark `-stage-color` keeps
them readable; set both for a light panel, at 4.5:1 or more), `-tiles`,
`-tile` and `-tile-color` (Daily's tile grid: the gutters and an empty cell,
each tile, and its initials; default `#000`, `#202124`, `#e8eaed`), `-off`
and `-off-contrast` (the filled "off" state of Mute and Stop video), `-panel`
(the opaque Settings panel and list of people), `-radius`, `-gap`, and `-ok`
(the setup check's "Working" and "All set", and the level bar's end; default
a soft green `#5ee3a1` meant for the dark stage: a host with a light stage
sets its own, e.g. a deep violet); each falls back to Ionic's variable (`-ok`
to its default). Ionic's dark palette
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
changes size (a header above it that loads later).

Full screen on phones is the host's choice: a host that gives the room the
whole screen (a session page) sets `fillScreen`
(`<sneat-meeting-room fillScreen …>`, or `[fillScreen]="true"`). Then, when
the room is under 600 px wide or the screen is under 500 px tall (a phone in
landscape), the call takes the whole screen below that offset, less 16 px at
the bottom or the home indicator's safe-area inset when that is more (set
`viewport-fit=cover` in the page's viewport meta for the inset to be known):
the video takes what the status line, the controls and the people leave
(never under 96 px), so the controls sit in the lower part, where a thumb
reaches. While the consent prompt is open under the controls, or side
content peeks below, the video stays short. Without `fillScreen` (the
default) a room in a sidebar, a modal or a card keeps a bounded stage, 135 %
of its column's width at most, whatever the window's height. Browsers without
`dvh` (Safari before 15.4) use `vh`. On wide screens the stage
is never wider than 16:9 of that height and is centred, and the status line,
the controls and the people line up with its edges. The status line keeps its
place while joining, so the controls do not move when the call connects.
Settings opens upward over the bottom of the stage on wide screens, as wide
as the call's column, its pickers side by side while each keeps 240 px
(`repeat(auto-fit, minmax(240px, 1fr))`, so a device name is never cut), and
as an inline panel under the controls on phones, the pickers stacked; in the tab order it comes right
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

Outputs: `(exited)` carries `{ cause }` and fires only after the call was
joined (a failure while joining is only `(failed)`): `user` (Exit was
pressed), `failed` (the connection was lost for good), or why the call
ended around the person: `ended`, `removed`, `displaced` (the same entry
was opened in another window or device) or `ended-for-you` (the provider put them out
without saying why). Navigate away on `exited` when the cause is `user`.
`(cancelled)` carries `{ stage: 'entry' | 'joining' }` and fires when the
person gives up before getting in: Cancel while the entry is asked for
(`entry`), or Exit while the call is connecting (`joining`). The room shows
the invitation again. If Exit should leave the page, navigate only on
`stage: 'joining'`: `entry` is the invitation's Cancel, which only stops
waiting. It never fires together with `exited`. After Exit the room offers "Back to session"
(primary, `(back)`) and "Rejoin"; after a refusal or a failure that cannot
be retried, "Back to session" is the one, primary, action. The entry is
requested again once, silently, when it comes back `entry-expired`.

When the call ends without Exit, the notice says why, in plain words, and
offers only what can work (every new entry goes through `requestEntry`,
never an old credential):

| Cause           | Notice                                              | Buttons                                                                               |
| --------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `ended`         | "The call has ended."                               | Back to session                                                                       |
| `removed`       | "You were removed from this call."                  | Back to session                                                                       |
| `displaced`     | "This call was opened in another window or device." | Rejoin here (with "Your other connection stays connected." under it), Back to session |
| `ended-for-you` | "You're no longer in the call."                     | Back to session, then Try again                                                       |

`ended-for-you` is what a provider reports when it cannot tell an end, a
removal and an expiry apart (Daily sends the same eject for all of them;
most often the session simply closed, so the way back leads). Give the room
`[explainEnding]` to tell it: a function of an `AbortSignal` that answers
from the server's room state, `ended` (the room is closing, closed,
cancelled or moved, or its time ran out), `removed` (the person's entry was
revoked) or `unknown` (the room is still open to them). Meanwhile the notice
shows a quiet spinner and "Back to session"; after at most
`MEETING_EXPLAIN_ENDING_TIMEOUT_MS` (4 s), a rejection or `unknown`, Try
again joins as the second way. `(exited)` waits for the answer and carries
it. A host that enables Daily for real users should wire `explainEnding`:
without it, every normal end the server closes with an eject reads
"You're no longer in the call.". A full call says "This call is full." with
Try again.

When the network takes the call: an adapter that fails a joined call as
`network`, `offline`, or `entry-expired` (Daily refusing its own reconnect
with the old token) does not end it. The room stays in the call's layout,
says "You're offline. Reconnecting…" while the browser is offline (also
during the provider's own reconnecting) and "Connection lost.
Reconnecting…" otherwise, over the stage, and keeps Mute, Stop video,
Settings and Exit: what the person sets meanwhile, also while a try waits
for its entry or is joining, is what the call comes back with (as they had
it before, by default). Privacy rule, for every entry of a room instance:
once the person has muted or stopped their video, any later entry
(automatic rejoin, Try again, Rejoin, Join) starts muted / video off,
whatever ended the call before (a refusal, the entry flow giving up, an
expired entry, the limit, their own Exit), until they change it themselves.
Every control that sets the microphone or camera goes through one recorder
that each entry reads:

| Control                                                                                         | Recorded as                                            |
| ----------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| In-call Mute / Unmute                                                                           | the microphone choice                                  |
| In-call Stop video / Start video                                                                | the camera choice                                      |
| "Join without camera" (offered after the camera check is denied, finds no camera, or times out) | camera off                                             |
| A provider's own controls (`drawsOwnControls`)                                                  | a change of its microphone or camera while in the call |
| The setup check's Camera and Microphone switches (before joining)                               | the camera / microphone choice                         |

Before the first entry the only switches are the setup check's: until the
person turns one, the host's `startMicOn` / `startCameraOn` apply. A
browser that denies the camera or microphone does not record a choice (it
is not the person's): the next entry asks again, and the browser decides.
While an entry is on its way, the buttons show what it will start with.

It waits for the browser to be
online, then enters again through `requestEntry`, exactly as a press would
(a fresh entry, never the old credential; `entryTimeoutMs`, the silent
retry of an expired entry and a host's `MeetingEntryFlow` with its
`checking_devices` waits and limits all apply), one try at a time; while
online it tries at once, then after 2, 4, 8 and 15 s (±20 %), cut short when
the browser comes back online. A refusal on the way back (too many devices,
the session closed, the entry flow giving up) is shown as that refusal and
ends it; so does a host refusal given meanwhile through `[refusal]` (its
words are shown, nothing more is asked), Exit (the person's own Exit:
`exited` `user`) and the room going away. Removals, ends and displacements are never brought back. After
`rejoinWithinMs` (default `MEETING_REJOIN_WITHIN_MS`, 3 min, wall-clock
time since the page last saw the call alive, so a closed lid or a frozen
tab counts, while a hidden tab whose timers Chrome slows to once a minute
keeps the whole window; a hard bound: a try still asking or joining then is left, and
its late result dropped; within it the server still decides every entry) it
shows, at once, the offline ending ("You are
offline. Reconnect to the internet.", or the network one) with Rejoin and
Back to session. Nothing is told to the host while it tries: no `failed`,
no `exited`, and no second `entered` when it gets back in; giving up tells
`failed` and `exited` (`failed`) once. `[rejoinWithinMs]="0"` keeps the
old behaviour (the ending at once).

A join the person pressed for (Start, Join, Try again, Rejoin) is bounded
too: when the adapter's `join()` does not finish, "Joining…" adds "Still
connecting… This is taking longer than usual." (`joiningSlow`) after 10 s
(`MEETING_JOIN_SLOW_MS`), in a line reserved from the start so nothing
moves. After `joinTimeoutMs` (default `MEETING_JOIN_TIMEOUT_MS`, 45 s; 0: no
limit) the room leaves the half-open join (an adapter it made that will not
leave is destroyed and made again) and shows the `timeout` ending ("This is
taking too long.") with Try again and Back to session, telling `failed`
(`timeout`).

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
`poor`), `recordingPulse` (the recording pill pulses once when recording
starts) and `controlPeek` (on mouse hover or keyboard focus, Mute and Stop
video flip once, about 0.6 s, to show the icon of what a press would do,
then settle on the true icon; never on touch, never on a disabled or busy
button, and a press mid-flip ends it on the new state). All motion stops
under `prefers-reduced-motion`, and none of them moves the layout.
`layoutTransition` also turns on the room's own motion
(220-240 ms, `cubic-bezier(0.2, 0.8, 0.2, 1)`): what a state brings fades in
as the room joins, ends or comes back; the column slides to its place by a
transform, so the change is not a layout shift; the consent prompt rises in
and fades out; the stage glides to its new height when the prompt opens or
is answered (the one motion of a layout property); and Settings rises from
the row over the lower part of the video, at every width, so opening it
moves nothing.

Labels: the words added in this version (`checkCamera`, `hidePreview`,
`poorConnection`, `showEveryone`, `close`, `waitingForCamera`,
`joinWithoutCamera`, `checkCameraAgain`, `previewTimeout`, the short
control words, and the endings `callEnded`, `callEndedForYou`,
`removedFromCall`, `openedElsewhere`, `rejoinHere`, `rejoinHereNote`,
`offlineReconnecting` and `joiningSlow`) are optional in
`IMeetingRoomLabels`; a set without them gets the English words (the short
control words fall back to the set's own full words, and a non-English set
without `offlineReconnecting` keeps its own `reconnecting` words, and one
without `joiningSlow` shows no hint), and `withMeetingLabels`
warns about them in dev mode. German and Russian words for a call coming
back are shipped as `MEETING_ROOM_RECONNECT_LABELS_DE` and `_RU`
(`reconnecting`, `offlineReconnecting` and `joiningSlow`):

```ts
labels = { ...myGermanLabels, ...MEETING_ROOM_RECONNECT_LABELS_DE };
```

Camera check: "Check camera" shows the adapter's preview as the picture of
the invitation (full width, 16:9), with "Waiting for the camera…" until it
shows; after `previewTimeoutMs` (default 20 s) it gives up and says so ("The
camera did not start."). The picture stays up while the entry is asked for
("Connecting…") and goes when the call starts. When the check finds the
camera blocked, "Join without camera" (the audio-only path) becomes the
primary button, with Join kept for once the person allows it. When it finds
no camera, or the camera never started, a plain Join cannot work: the card
offers "Join without camera" and "Check camera again". When the camera did
not start in time it may still start: "Join without camera" leads, Join stays
as the second way on, and the check button says "Check camera again". While
the entry is asked for, the pressed button stays busy with its own words
(never a dead "Join without camera"). With `allowAudioOnly` `false` Join
stays the primary button.

Setup check (`setupCheck`, on by default where the adapter has `preview`;
`[setupCheck]="false"` keeps the plain "Check camera" button): the
invitation says "Check your camera and mic", why in a sentence ("Takes 20
seconds. A muted or wrong microphone is much easier to fix before you
join.") and how often it goes wrong, with its source ("In a 2021 survey of
Zoom users, 7 in 10 had said “You’re on mute.”": Zoom's own survey of
nearly 1,700 of its users, November 2021,
https://www.zoom.com/en/resources/zoom-user-survey/; a host that would
rather not cite it sets `checkSetupFact` to `''`). Nothing is asked of the
browser until "Start check" is pressed. Then the preview shows (your own
picture mirrored, no taller than a third of the window so Join stays on
screen) with, under it, one row each for the camera, the microphone and
the speakers: Camera and Microphone switches that are the call's own start
choice (they go through the choice recorder above, so the call starts as
they say, "You'll join muted." / "You'll join with your camera off." under
a switch that is off; the picture stays on, dimmed, for the check only),
the microphone's live level bar (the adapter's `micLevel`), the device
pickers of Settings (a single device is named too, so a wrong one is seen),
and "Play test sound" (a short chime made in the browser, on the chosen
speakers where the browser can route it; `MEETING_TEST_SOUND` replaces it).
"Working" shows beside the camera once its picture shows and beside the
microphone once the level moves; after 8 s of silence the microphone says
"No sound yet. Say something, or pick another microphone.". When both were
seen, "All set. Your camera and mic work." appears with a tick that draws
itself, in a line that kept its place from the start, so nothing moves.
The check works during the countdown before `opensAt` and stays (without
its toggle) while the entry is asked for. Motion: the picture fades in, the
rows rise in one after another, the level bar follows the voice, the tick
draws; all of it stops under `prefers-reduced-motion`. The check's
success colour is `--sneat-meeting-room-ok` (default a soft green for the
dark stage). Its tracks, switches and pickers take their tints from the
stage's own tokens (`--smr-text`, `--smr-surface`, `--smr-line`), so a host
with a light stage (a gradient in `--sneat-meeting-room-stage`, dark
`--sneat-meeting-room-stage-color`, and light `--smr-surface` /
`--smr-line` / `--smr-panel` on `.stage`) gets a readable check too. During
the countdown before `opensAt`, "Start check" is the primary button (there
is nothing to join yet); once the room opens, Join is. "All set" says what
the call starts with when a switch is off ("All set. Your camera and mic
work. You'll join muted, with your camera off."; label `checkJoinBothOff`).
The picture is never cropped: the check shows the camera's whole frame
(`object-fit: contain`), narrower rather than shorter when the window is
low. For video-required groups (sneat-apps#3572) the note under the
camera switch is the seam where the call's own camera-off words go.

Labels of the check (optional, English by default; German and Russian
shipped as `MEETING_ROOM_CHECK_LABELS_DE` and `_RU`): `checkSetupTitle`,
`checkSetupWhy`, `checkSetupFact`, `checkSetup`, `hideCheck`,
`checkWorking`, `checkMicSay`, `checkMicQuiet`, `checkJoinMuted`,
`checkJoinCameraOff`, `checkJoinBothOff`, `playTestSound`, `playingTestSound`, `testSoundHint`,
`checkAllSet`, `micLevel`, `switchOn`, `switchOff`.

Microphone and camera at entry: both on by default (`startMicOn`,
`startCameraOn`), as in a real room: people see and hear you as you come
in. The setup check's switches change them for this room; a host with
`setupCheck` off that offers "join muted" or "join without camera" binds
those two inputs to its own controls (in `roomPrejoin`). "Join without camera" turns only the camera
off, and Mute and Stop video work from the first second of the call.

`IMeetingRoomEntry.issuedAt` (epoch ms, a `Date` or ISO string; optional)
is when the credential was issued or received; the room passes it to the
adapter as `credentialIssuedAt`, for diagnostics only (`MeetingEntryFlow`
sets it to when the admission arrived).

Adapter rules: do not touch `window`, devices or the network before `join`
(the room creates a factory adapter only in the browser, after its first
render); `join` after `destroy` rejects; `failed` means media has been
released; draw one root element with class `sneat-meeting-media-root` that
fills the container. `selfLabel` in the join request is the room's word for
the person's own tile (`labels.you`): an adapter that draws names never makes
initials of it, nor of the English "You" a host may still hard-code (`isSelfLabel`), so a
host whose only name for you is "You" gives your tile no initials, not a
"Y". Your tile's caption still says it is you: "Sam Hughes (You)", or just
"You". Initials follow one rule everywhere, `initialsOf` (exported, with `ownInitials` and `isSelfLabel`, for the `@sneat/extension-meetingus-ui/daily` entry, which draws its own tiles and imports them from this package): the
first character of the first and the last word ("Mary Ann Smith" → "MS"),
whole characters only (an emoji, a flag, a letter with its accents, a
character outside the Basic Multilingual Plane), so the people strip and an
adapter's tiles always agree. `drawsParticipantNames` hides the people strip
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
and aborts it on timeout. The setup check calls `preview(container, signal,
{ microphone: true })`: start the microphone too, only to measure it, and
report its loudness (0 to 1, a few times a second) as the optional
`micLevel` signal while the preview runs (`undefined` otherwise); a
preview kept for `'join'` gives the call the microphone as `startMicOn`
says, muted before the call starts when it starts muted. An adapter
without `micLevel` may ignore the option: the check then shows no level
bar and says All set on the picture alone. Optional: `connectionQuality`, a
signal of `'good' | 'poor'`; report `poor` only once it has lasted a few
seconds.
`FakeMeetingMediaAdapter` for tests and demos is in
`@sneat/extension-meetingus-ui/testing`; it never keeps a credential.

#### Video required (`videoRequired`, `callKind`)

A meeting can require cameras on. Two inputs, both new; with neither set
the room behaves exactly as before:

| Input           | Meaning                                                                                                                                                                                                                                                                 |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `videoRequired` | `true`: the meeting requires video. Default `false` (no host passes it yet).                                                                                                                                                                                            |
| `callKind`      | `'group'` or `'one-to-one'`: the kind the host marks, never the number of people present. No default: a call of unknown kind cuts nobody off and shows neither the group joining notice nor the one-to-one notice, with a dev-mode warning when `videoRequired` is set. |

The input is what the screens before entry show; the server's admission
decision is the call's value: give it as `IMeetingRoomEntry.videoRequired`
from `requestEntry` and it wins for that call (and for every later entry
that carries none). In a group call where the admission says `true` and the
page said otherwise, the room does not join: it shows the joining notice
with Join, and joins only on that press, with the entry it was admitted
with (held in a plain field until then, never a signal); a fresh entry is
asked for only if that one expired meanwhile. A one-to-one call never waits. Admission `false` where the page said `true`: the call
runs as with the option off. It applies to everyone, the host included.

**Group call, before entry.** The invitation says "This group meets with
cameras on.". When "Check camera" finds the camera blocked, missing or not
starting, "Join without camera" becomes **Join anyway** (whatever
`allowAudioOnly` says), with the check's words ("Your camera is blocked.
Allow it in your browser's site settings, then check again." / "No camera
was found." / "The camera did not start."), **Check camera again**, and,
under Join anyway, "You won't see, hear or talk to the group until your
camera is on. Your microphone stays off until you unmute.". Join stays
second for a blocked or slow camera. When the entry will start with the
camera off (a recorded camera-off choice, a cut-off, or `startCameraOn`
`false`), the invitation, and the screen after Exit or a failed call, say
"You'll join with your camera off." with that note under Join, Rejoin or
Try again. The room never turns the camera on by itself.

**Group call, cut off.** Each device is judged by its own camera: on means
switched on, not blocked and sending. A camera starting at entry or
interrupted counts as on for `MEETING_CAMERA_ALLOWANCE_MS` (5 s); off,
blocked, lost, or not sending past that, the device is cut off at once. The
allowance is suspended while the call reconnects or the room brings it back
(a connection loss never cuts anyone off). When the cut-off starts the room
switches both the microphone and the camera off and writes both into the
choice recorder (whatever caused it, a browser denial included: here it
departs from the rule above), and calls `adapter.setReceiving(false)`. A
cut-off device stays connected and shows exactly, over a hidden stage:
"Your camera is off, so you can't see, hear or talk to the group. Turn it on
to come back.", **Turn camera on**, Settings (always, device pickers only),
Exit, the host's `[roomClock]` content, the recording badge and the
`roomConsent` slot; after a permission or device loss also the device hint.
No Mute, no Stop video, no people, no status line, no `statusNote`, and the
side content (the agenda) is hidden (kept mounted); the live region does
not speak `statusNote`, and an entry that starts cut off shows no names
while it joins. A microphone or camera that comes on by another route
while cut off (a device picked in Settings, the provider) is switched off
again. The reconnecting
overlay shows no Mute or camera button; Turn camera on comes back with the
call. Every later entry of the room (an automatic rejoin included) starts
cut off and muted.

Only the person's press of Turn camera on ends it, and only once the camera
is sending: meanwhile the button says "Starting your camera…"; a browser
refusal (`cameraProblem`) or no picture within
`MEETING_CAMERA_START_TIMEOUT_MS` (10 s) shows "We couldn't start your
camera." with the join screen's help, switches the camera off again (a late
start sends nothing), and the person may press again. Back, others play
again at once and the microphone stays off: "You're in. Your microphone is
off — unmute when you're ready." shows right after, for
`MEETING_BACK_IN_CALL_MS` (8 s) or until Unmute. In a one-to-one call the
ordinary Start video also clears the notice once the camera is sending,
after a refused Turn camera on too.

**One-to-one.** Nobody is cut off; the join screen is today's ("Join without
camera", `allowAudioOnly`), the microphone is untouched. In the call a
camera that is off (by the same test) shows a band over the stage, not
dismissible: "Your camera is off — {name} can't see you." (the other
person's name, else `presentNames[0]`, else "the other person") with Turn
camera on (failing as above). It goes once the camera is sending.

Host slot: put the call clock in `[roomClock]` (shown under the stage, also
while cut off); everything else projected stays as before.

Adapter: `setReceiving(on)` (while `false` no remote audio or video is
received, played or drawn, the call connected, kept across joins; Daily
unsubscribes every remote track, and anyone who joins later, with
`updateParticipants({'*': {setSubscribedTracks: false}})` and
`setSubscribeToTracksAutomatically(false)`, and subscribes again on `true`), `cameraSending` (pictures
are going out; left out, `cameraOn` counts as sending) and `cameraProblem`
(why the camera stopped or would not start, cleared by `setCameraOn(true)`)
are optional members. Turn camera on calls `setCameraOn(true, {
awaitOutcome: true })`: the adapter reports only the definitive answer.
Daily then waits for a camera-error or a live track, not reading a camera
still being re-acquired as blocked, for at most `cameraSettleMs` (option,
default 10 s); every other `setCameraOn` (and so every room with the option
off) behaves as before. A room with `videoRequired` needs an adapter with
`setReceiving` and without `drawsOwnControls` (a provider's own controls
could unmute a cut-off device). `DailyRoomAdapter` and
`FakeMeetingMediaAdapter` have all three (the fake also scripts
`interruptCamera`, `resumeCamera`, `holdNextCameraStart`,
`failNextCameraStartWith` and `loseCamera`).

Labels: `videoRequiredLine`, `videoRequiredBlocked`, `videoRequiredNoCamera`,
`videoRequiredNotStarted`, `videoRequiredCameraOff`, `joinAnyway`,
`joinAnywayNote`, `cutOffMessage`, `turnCameraOn`, `startingCamera`,
`cameraStartFailed`, `backInCall`, `oneToOneCameraOff(name)` and
`otherPerson`, optional. The library ships these words in English only
(there are no German or Russian sets for them): a set in another language
that leaves them out shows them in English, so give your own words.

Not in this slice: the one-minute join without camera, the request to stay,
approvals and removal, and any attendance effect (a cut-off device's
connected time counts as today). The cut-off runs in the person's own
browser: an incentive, not policing.

### Daily adapter (`@sneat/extension-meetingus-ui/daily`)

`DailyRoomAdapter` puts the room on a Daily
[call object](https://docs.daily.co/reference/daily-js/factory-methods/create-call-object)
and draws its own video tiles (no Daily Prebuilt UI) in its one
`sneat-meeting-media-root`. It does only what the room asks: join with the
server's room URL and meeting token, mute, camera on and off, choose the
camera, microphone and speaker, the "Check camera" preview, leave. It never
records, transcribes, shares a screen, chats, sends app messages or starts a
live stream, and it never sets a name: a person's name on a tile is the
`user_name` the server put in the token, or what `participantName` says.

Wiring, in the host that shows the room (one adapter per mounted room):

```ts
import { provideDailyRoomAdapter } from '@sneat/extension-meetingus-ui/daily';

@Component({
  providers: [
    provideDailyRoomAdapter({
      // The backend's token carries no user_name: name connections from
      // the host's own map of aliases ({alias}-{slot} user ids), and your
      // own from your account, so your tile has your initials. The room
      // labels your tile "You" itself: never return "You" as a name.
      participantName: ({ personAlias, isLocal, providerName }) =>
        names.get(personAlias ?? '') || providerName || (isLocal ? ownName : ''),
      messages: { unsupportedBrowser: '…', deviceInUse: '…' },
    }),
  ],
})
```

`@daily-co/daily-js` is an optional peer dependency (pinned exactly in the
workspace, `>=0.94.0 <1.0.0` for consumers: Daily retires old daily-js
versions, so keep it current). Nothing of it is in the main entry or in
`@sneat/extension-meetingus-ui/testing`; the daily entry imports its types only and loads
the code with `import()` on the first "Check camera" or join, so a page that
never starts a call never downloads it (about 71 KB gzipped, plus the call
machine bundle daily-js then fetches from Daily's CDN). For the setup
check its preview starts the microphone with the camera and reports Daily's
local audio level observer (`startLocalAudioLevelObserver`, 100 ms) as
`micLevel`. An ESLint rule and a
spec (`daily-entry-boundary.spec.ts`) keep it that way. Daily allows one call
object per page: the adapter creates one per preview or call, destroys it
when that ends, and waits for the previous one to be gone before the next.

The entry exports only `DailyRoomAdapter`, `provideDailyRoomAdapter` and
the types of their options (`DailyRoomAdapterOptions`, `IDailyRoomMessages`,
`DailyNameFn`, `IDailyNameRequest`, and `DailyApi`/`DailyCallPort` for
`load`); Daily's mappings and the stage stay internal. If remote voices are
held back by the browser's autoplay rules (iOS Safari), they start on the
person's next press or key.

Options: `participantName`, `logger` (every Daily error, with tokens, JWTs
and URL queries cut out; default the injected `ErrorLogger`, else
`console.warn`), `messages` (the host's words for an unsupported browser and
a camera or microphone held by another app, where the room has no reason of
its own), `namesOnTiles` (default `true`), `poorConnectionAfterMs` (default
4000), `roomHost` (hosts a token may be sent to; default `*.daily.co`, https
only, no query: anything else fails as `provider-unavailable` without
touching daily-js), `load` (tests).

The people on screen are always Daily's own snapshot (`participants()`),
never a tally of the join and leave events that reached the page: a tab
frozen with the laptop lid closed can miss a `participant-left`. The
adapter redraws from the snapshot on every Daily event, whenever a
`network-connection` comes back (`connected`), when the page is shown again
(`visibilitychange`), when the browser is back online, and checks it every
5 s while in the call, redrawing only when someone
came or went (an in-memory read; nothing is sent). When Daily's own list and
its server count (`participantCounts().present`, optional in
`DailyCallPort`) disagree for 10 s, it logs
that once per call (`roster`): a person kept in Daily's own snapshot cannot
be told apart from a real one here, so it is a diagnostic, not a removal.
A join Daily refuses is logged (`join refused`) with Daily's error type and
the entry's age (`credentialIssuedAt`, else "unknown"), never the token.

How Daily's outcomes show in the room:

| Daily                                                                        | Room                                                                        |
| ---------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `exp-token`, `nbf-token` at join                                             | `entry-expired` (the room asks the entry again once; never rejoins with it) |
| `ejected` "Duplicate user_id" in the call (the same credential opened twice) | left, cause `displaced`                                                     |
| `ejected` "Meeting has ended" in the call (eject, ban, room or token `exp`)  | left, cause `ended-for-you` (the host's `explainEnding` refines it)         |
| `ejected` at join (banned)                                                   | `entry-refused`                                                             |
| `no-room` in the call (the room was deleted: how the server ends a call)     | left, cause `ended`                                                         |
| `exp-room`, `no-room` at join                                                | `room-closed`                                                               |
| `meeting-full`                                                               | `room-full`                                                                 |
| `not-allowed`                                                                | `entry-refused` (retryable)                                                 |
| `connection-error`, join rejected                                            | `offline` when the browser is offline, else `network`                       |
| `connection-error` in the call ("signaling connection failed", on reconnect) | `offline` / `network`: the room brings the call back (`rejoinWithinMs`)     |
| `exp-token` in the call (Daily's reconnect refused with the old token)       | `entry-expired`: the room brings the call back with a fresh entry           |
| `undefined-mediadevices`, `supportedBrowser().supported === false`           | `provider-unavailable` (not retryable, with `messages.unsupportedBrowser`)  |
| `end-of-life` (Daily retired this daily-js version: upgrade it)              | `provider-unavailable` (not retryable, the room's own words)                |
| camera / microphone permission denied                                        | `permission-denied-camera` / `permission-denied-microphone`                 |
| no device, constraints not met                                               | `no-camera` / `no-microphone`                                               |
| device in use by another app                                                 | `other` (retryable, with `messages.deviceInUse`)                            |
| `network-connection` interrupted                                             | `reconnecting`, then `joined` again                                         |
| `network-quality-change` `bad` for 4 s                                       | `connectionQuality` `poor`                                                  |

Page requirements:

- HTTPS (a secure context; `http://localhost` and `127.0.0.1` count) for
  camera and microphone.
- `Permissions-Policy` must not deny `camera`, `microphone`, `autoplay` or
  `speaker-selection` to the page (for example
  `camera=(self), microphone=(self), autoplay=(self), speaker-selection=(self)`).
- Content-Security-Policy, from Daily's
  [CSP guide](https://docs.daily.co/docs/guides/privacy-and-security/content-security-policy)
  for a call object with `avoidEval: true` (which the adapter sets, so no
  `'unsafe-eval'` is needed). Every `daily.co` host needs Daily's fallback
  domains beside it, or the failover meant to save a call breaks it:

  ```
  script-src  'self' https://*.daily.co https://*.dailywebrtc.com https://*.dailywebrtc.net;
  connect-src 'self' https://*.daily.co https://*.dailywebrtc.com https://*.dailywebrtc.net
              https://prod-ks.pluot.blue
              wss://*.daily.co wss://*.dailywebrtc.com wss://*.dailywebrtc.net;
  worker-src  'self' blob:;
  media-src   'self' blob: mediastream:;
  ```

  (No Banuba origins or `'wasm-unsafe-eval'`: the adapter uses no
  background effects.)

- Browsers, per
  [`Daily.supportedBrowser()`](https://docs.daily.co/reference/daily-js/static-methods/supported-browser):
  Chrome and Chromium-based Edge 75+, Firefox 91+, Safari 13.1+, iOS Safari
  (and WKWebView browsers) 14.3+, current Android Chrome, Firefox and Samsung
  Internet. Others fail as `provider-unavailable` before any call object is
  made.

Qualified against real Daily on 2026-11-13 ([results](docs/daily-qualification.md#results-2026-11-13)):
two and three people see and hear each other, and every ending and entry
error above was observed as mapped. Still provisional (not yet run): how an
expired token behaves on Daily's own reconnect (Q4), a ban while offline
(Q5 step 3), camera-off joins and blocked or busy devices (Q7), the order of
`camera-error` and `joined-meeting`, the `network-quality-change` values
other than `good`, speaker selection through `setOutputDeviceAsync`, and the
cap with 12 real connections.

## A structured session around the room

Three pieces sit around `<sneat-meeting-room>` for a structured session. Each
one only shows what the server says and sends back what the person pressed:
none of them computes order or durations, and none of them uses `TimerService`.
Every word comes from a label set (`MEETING_*_LABELS_EN`, `_DE`, `_RU`; a set
of your own must be complete: there is no silent English fallback).

### Composition

```html
<sneat-meeting-room ... [recording]="consentRecording()" [recordingAction]="consent.mine && consent.mine !== 'needed' ? consentLabels.changeAnswer : ''" (recordingPressed)="changing.set(true)">
  <!-- 1. the side column: the agenda first, so its summary stays in view on phones -->
  @if (agenda.view() || agenda.unavailable()) {
  <sneat-meeting-agenda [view]="agenda.view()" [unavailable]="agenda.unavailable()" [pending]="agenda.pending()" [clockOffsetMs]="agenda.offsetMs()" [labels]="agendaLabels" [names]="aliases" (adjust)="agenda.adjust($event)" />
  }
  <sneat-meeting-recording-status [state]="consent" [labels]="consentLabels" (changeAnswer)="changing.set(true)" (startRecording)="..." (stopRecording)="..." />
  <!-- 2. the question that outlives Join -->
  <sneat-meeting-consent roomConsent [state]="consent" [labels]="consentLabels" [inCall]="inCall" [notice]="consentClient.notice()" [result]="consentClient.result()" (resultDismissed)="consentClient.dismissResult()" [pending]="consentClient.pending()" [(changing)]="changing" [(deferred)]="deferred" (answered)="consentClient.answer($event)" (withdrawn)="consentClient.answer($event)" (privacy)="openPrivacyNotice()" (wordingMismatch)="report($event)" />
  <!-- 3. under the busy Join while the entry waits to ask again -->
  <sneat-meeting-entry-wait roomPrejoin [state]="entry.state()" [labels]="entryLabels" />
</sneat-meeting-room>
```

| Slot           | Wide (the room is 601 px or more)                                                                                                                                                                                               | Phones                                                                                                                                  |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| default (side) | a column beside the video, up to 420 px (from 900 px)                                                                                                                                                                           | under the people; the stage leaves the first 64 px of it in view (`--smr-aside-peek`)                                                   |
| `roomConsent`  | before the call, a section of the invitation. In the call, a column at the right of the video (up to 440 px, the stage's full height; the video reflows to its left and the stage takes the people row's height while it shows) | before the call the same. In the call, a section of the page directly under the controls; the video gets compact while the prompt shows |
| `roomPrejoin`  | under the invitation's buttons                                                                                                                                                                                                  | the same                                                                                                                                |

The prompt never covers the call's controls: Exit and Mute stay on screen
without scrolling at 390×600, 390×844, 1280×720, 1280×800 and 1366×768.
Wide (the call's column, and the invitation, which fits the window) the
prompt never shows a "yes" while a "no" is out of view: only its text
scrolls (one scroll area, one "Scroll for more" hint), and every answer,
"Decide later", the reassurance and the privacy link are always in view
together. Under 640 px of height the answers stand side by side, one size
and one row ("No" beside the "yes" answers), label only: each note stays
the answer's description for screen readers and repeats the points;
"Decide later" spans the row below with its note. A change from a full yes keeps
its notes stacked (they say what stops; there are no points). Phones keep the page's flow: the
whole text, then the choices with their notes. No answer is ever shown
without the disclosure: where the column or the window leaves less than
the title and three lines of the text above the answers (a short window,
or a laptop at 125–200 % zoom), the prompt leaves the column and lies in
the page's flow as on a phone (`data-flow` on `<sneat-meeting-consent>`;
the stage gets short and the prompt sits under the controls): the whole
text first, then the answers. The prompt decides this as if bounded,
whatever shows, so it returns to the column when the window grows.

The layout guarantee is a Playwright test, `e2e/consent-layout.e2e.ts`,
over a harness that serves this library's sources through Vite (no
backend). CI runs it in the `meeting-e2e` job (`frontend-ci.yml`; it uploads
`test-results/meeting-layout` on failure): every consent state in English
at 1280×720, 1024×576, 960×540, 800×450 and 640×360, German and Russian
at 1024×576 and 800×450, English dark at two sizes, each page resized
through its sizes and back. Each state names what must show (the prompt
with at least two answers and its text, the chip, the "can't be shown"
line, or a notice alone), so a prompt that stops showing fails. `MEETING_LAYOUT_FULL=1` runs every
state at 1280×720, 1280×800, 1366×768, 1440×900, 1920×1080, 1280×600,
1152×648, 1024×576, 960×540, 800×450, 640×360, 390×600 and 390×844 in
English, German and Russian, light, dark and under a toolbar. From the
repo root: `pnpm exec playwright test --config=libs/extensions/meetingus/meeting/e2e/playwright.config.ts`.
The config has two projects: `chromium` (every spec) and `webkit` (only
`room-phone`, `own-tile`, `people-strip`, `recording-pill` and `video-required` in `e2e/`, the phone specs). CI runs each
as its own step of the `meeting-e2e` job (`frontend-ci.yml`) (`--project=chromium`,
`--project=webkit`; WebKit failures upload `test-results/meeting-webkit`).
Locally pick one with `--project=<name>`; WebKit needs
`pnpm exec playwright install webkit` first. Playwright's
WebKit is desktop Safari's engine, not iOS Safari: it does not exercise the
dynamic toolbars, safe areas or the on-screen keyboard. For those, walk the
harness by hand on an iPhone: its `walk=` parameter (`e2e/harness/walk.ts`)
plays the steps for you. `e2e/room-phone.e2e.ts` checks the call with
`fillScreen` in portrait, in landscape and with the page shortened (an Android
keyboard that resizes the page), and a narrow room without it.
`e2e/own-tile.e2e.ts` checks your own tile.

Manual real-device check (iPhone, Safari): open the harness with `fillScreen`,
join, then focus a text field (for example the chat or agenda input) so the
on-screen keyboard opens. iOS keeps the layout viewport at full height and
the keyboard overlays it, so the "keyboard open" e2e (a shortened window)
covers Android only. Confirm Mute, Stop video and Exit stay reachable above
the keyboard and the page can scroll to them. Repeat in landscape.
Beside the video it checks that each choice, the reassurance and the link
are inside the viewport and unclipped, exactly one hint while the text
scrolls (none otherwise) with three lines above it, side-by-side answers of
one size in one row, and Exit and Mute in view; in the flow, the whole text
before the answers, nothing clipped, pinned or over the controls; in both,
no answer in view without a line of the text, and "No" drawn as a "Yes"
(fill, border, weight). The agenda draws itself as a panel
beside the video and as a sheet under the controls on phones, with the
one-line summary ("Maria's turn · 1:45 left") always shown and the list
folded behind it. `plain` takes its border and fill away for a host that
already gives it a card. Nothing inside it is a card.

### Agenda (`<sneat-meeting-agenda>`, `MeetingAgendaClient`)

> **Gate:** the agenda card depends on approval of the D5 wording change in
> the spec (`meeting.md` REQ:facilitator-state-on-read still says "No …
> polling drives the agenda"). It must not ship to `main` before that
> approval.

`MeetingAgendaClient` keeps the agenda current. It is a plain class with
signals and no Angular DI. The host gives it `read(req, signal)` for
`room_agenda`, `adjust(req, signal)` for `room_agenda_adjust` (the location
is the host's), and `id()` for request ids. It reads every 5 s while the
agenda runs or a vote is open, every 15 s before the start and after the
agenda, never more often than every 2 s (the server allows 60 reads a minute
per user across devices), and it stops once the session is closed. It sends
the last `etag`. A `notModified` answer or an equal `etag` leaves the view
untouched and only refreshes `offsetMs`, which comes from the midpoint of
the round trip. The newest answer wins by the order requests were sent, not
by `timelineVersion`. It backs off after failures, waits out a 429's
`Retry-After`, stops while the tab is hidden and reads at once on return.
Adjustments run one at a time: a second press while one is in flight gets
`busy`, and polls wait. A `stale` answer is never resubmitted; its view is
adopted and the person decides again. A `retry` refusal is sent once more
after `retryAfter` with the same request id. `destroy()` aborts everything.

`<sneat-meeting-agenda>` is presentational. Give it
`[view]="client.view()"`, `[pending]="client.pending()"` and
`[clockOffsetMs]="client.offsetMs()"`, and send `(adjust)` to
`client.adjust($event)`. Between reads the pure `agendaStep(timeline, now,
offsetMs, me)` reads the server's projection. While paused, the slot clock
is frozen at `effectiveNow` and the time stays on screen ("Paused · 1:45
left"); an open vote still counts down on wall time. Who is next comes from
the server's `next` and `pending`; extra time starts at `scheduledEnd`; rows
follow the slots' `status`. Across a boundary the server has not confirmed,
it names the next speaker only when `expected` shows them connected, and
otherwise says "Waiting for {name}…".

A button appears only where `view.allowed` says so (keyed by adjustment
kind): in a turn +60 s, I'm done, Skip, and Pause or Resume; under the list
"Propose to end early", "Become meeting master" and "Release meeting
master"; in a vote two equal buttons, "End agenda now" and "Keep going".
Both are real `early_end_vote` adjustments. One decline closes the vote at
once, and who declined is never shown ("Not everyone agreed. The agenda goes
on."). After a reload the approvals, the outcome and whether the viewer may
vote all come from the server. A press emits the wire kind with the
staleness field of what was on screen (`basedOnSlot`, `basedOnVersion`, or
the vote's `requestedAt`). Every button stays busy until that action's own
outcome arrives. The live region speaks only at a turn change, at pause and
resume, when a vote opens or ends, and to the current speaker at one minute
and at ten seconds left.

When the product's plan source fails (`plan_unavailable`, backend decision 16), the read answers `{reason: 'plan_unavailable', class: 'service'}`, or a view with `planUnavailable: true` that keeps the last pinned timeline with every `allowed` flag false; an adjustment is refused with the same reason. `MeetingAgendaClient.unavailable` is true in all of these cases; pass it to `<sneat-meeting-agenda [unavailable]>`, which then says only "The agenda is not available right now." (with the list read-only when a timeline is there) and offers no action. A `stale` adjustment answer carries `staleBecause` (`speaker_changed`, `master_changed`, `paused_changed`, `proposal_changed` or `timeline_changed`): the client adopts its fresh view, never resubmits, and reports the reason in `result().staleBecause` so the host can word it. `adjustment_limit` refusals (a spent budget, or the `master_set` and proposal cooldowns with `retryAfter`) are never retried; `result().retryAfter` gives the wait in seconds.

**Agenda items (topics, backend T1/B1).** A product's plan may hold
timeboxed items besides, or instead of, the turns. They arrive as slots of
`kind: 'topic'` with a `title` and an optional owner who presents them, and
the timeline's `next` may be a topic (`{slotId, ownerId, kind: 'topic',
title}`). While one runs, the agenda shows its title and its countdown
("Budget · 4:59 left"), the next item ("Next: Hiring"), and in the list each
item by title with its presenter as a tag. A topic never waits for its
owner, so a topic is never "Waiting for {owner}…" (the room may still wait
when no queued item fits, `waitingReason: no_fit`, and then says "Waiting
for the next speaker…"). A slot kind this client does not know runs the
same way, as an item by its title with its clock, never as the end of the
session. `agendaStep` reports it as
`kind: 'topic'` with `title` and `presenter` (never `speaker`), and a next
topic as `nextTopic` (then `next` is not set). The server's `allowed` flags
offer `+60 s`, Skip ("Skip Budget") and done, worded for an item ("Done",
"Done, go to the next item"). The label sets gained the
optional `topic`, `topicDoneShort` and `topicDone` (a host's own older set
falls back to its `agenda`, `doneShort` and `done` words).

The wire mirror lives in one file, `meeting-agenda-wire.ts`. A spec parses
the backend's goldens, copied byte for byte to `src/lib/room/testdata/` (the
room's view, adjust and agenda-items bodies, and the core's timelines with
and without topics; the backend commit is named there), and fails on any
key, `allowed` flag or value the mirror does not declare, so a backend wire
change shows up once the goldens are copied again. The mirror covers these
goldens only: re-copy them after every backend wire change. Later work:
a UI to reorder the queue (`reorder` is in the wire and in `allowed`, with
no button yet), and words for a refused or stale press (the client exposes
`result()`).

### Recording consent (`<sneat-meeting-consent>`, `<sneat-meeting-recording-status>`)

**The text is the host's, and it is a draft.** Each label set names its
wording (`wordingId`, `locale`); the built-in sets are
`cm-recording-consent-v1-draft` in `en`, `de` and `ru`, marked with
`draftNotice` ("Draft wording, not yet reviewed") until the attorney
approves it. The request's disclosure names the wording it was issued with
and carries every fact the text needs:

```ts
disclosure: {
  wordingId, locale, version, hash, kind: 'group' | 'one_to_one',
  facts: { company, moderators, privacyEmail, groupName,
           approver: 'mentor' | 'creator', missedMembersCanWatch, oneToOne },
}
```

Pick the set with `consentLabelsFor(disclosure)` (`MEETING_CONSENT_LABEL_SETS`
or your own sets). **Your own sets:** the words added in 0.3.0 for a call
that is or may be recording (`wordingMismatchCapturing`,
`requestUnavailableCapturing`, `noticeUnavailableCapturing`,
`decideLaterNoteCapturing`, `unknown`, `recordingMayBeOn`,
`recordingNeutral`, `askNotAllowed`) are optional: a set without them gets
the English ones, which never say recording is off. Give them in your
language. (`MeetingConsentNotice` also gained members; a host that
switches over it exhaustively must add them.) The component renders a request only when the set's
`wordingId` and `locale` are the disclosure's and every fact is present
(none has a default; `oneToOne` must agree with `kind`). Otherwise it shows
no answer and one line: for a wording it does not have, "We can't show the
recording request in this version of the app. Recording stays off." and
`(wordingMismatch)`; for a missing fact (a server or host defect, which no
update fixes), "The recording request can't be shown right now. Recording
stays off." and, in dev mode, a log naming the fact. "Recording stays
off." is said only while recording is known to be off (`off`, `waiting`,
`failed`); while capture is or may be on (`starting`, `recording`,
`stopping`, `unknown`) the line ends before it (`wordingMismatchCapturing`,
`requestUnavailableCapturing`, via `consentProblemText`): the pill carries
the truth. The line is its own `role="status"`; `meetingConsentRecording`
leaves it out of `spoken`, so it is announced once. The status lines (this
one, the notice beside the prompt and the notice alone) are always in the
page, empty until they have words, and get words only
`MEETING_CONSENT_STATUS_PRIME_MS` (100 ms) after the element first
renders: a live region inserted already filled is not announced by every
screen reader (NVDA in particular; WCAG ARIA22). With nothing to show the
element is visually hidden (`data-empty`), never `[hidden]` or
`display: none`, which would take its status lines out of the
accessibility tree; the room's consent slot does the same. `(answered)` and
`(withdrawn)` echo `wordingId`, `locale`, `version`, `hash` and `kind`
exactly as they came.

`IMeetingConsentState` is `{ request?, mine?, recording,
canControlRecording? }`, with `mine` one of `needed`, `series`, `call`,
`series-except-call`, `no` (by the request's scope), `no-series`,
`no-call`, `withdrawn`, and `recording` one of `off`, `waiting`,
`starting`, `recording`, `stopping`, `failed`, `unknown`. **Recording
fails closed:** any other value, or none, is read as `unknown`
(`consentRecordingState`): the pill stays red and says "Recording may be
on" (`recordingMayBeOn`), the line says "We can't confirm whether this call
is being recorded. Assume it is." (`unknown`), never "stopping", and nobody
is offered Start. Whoever may control recording is offered Stop: act as if
it records (stopping a stopped recording is harmless). A request may carry `unverified` (not what the server hashed, or no
wording in this locale: "can't be shown right now", no answer) and
`withdrawOnly` (no request is open but a yes stands: only taking it back
is offered). **A yes in force can always be taken back:** beside a request
that cannot be shown (unverified, a missing fact, a wording this app does
not have), the viewer's answer and "Change my answer" stay, and the change
offers only the withdrawals.
`askedBy` is a display name; '' reads as the set's neutral
`askedByUnknown` ("Someone in this group", one-to-one "The other
person"). `notice` (`MeetingConsentNotice`, what a running retry says
now) is a line in the prompt's foot, or alone (over the video's foot,
wide) when no prompt is open. `result` (a failure or refusal not closed
yet) is its own status line beside it, never hiding it, with an "OK"
control (`noticeDismiss`) that emits `resultDismissed` (closing the last
one moves the keyboard to the prompt's title, or to the result line, never
to the page);
`pending` disables the answers but never the way out ("Decide later",
"Keep my answer"), and leaves "No, stop recording my calls" pressable: it
replaces a narrower "no" still being retried.

- **Asking** (`mine` is `needed`): a title, the asker, the points of the
  disclosure in full, and the choices, none of them selected. A series: "Yes,
  record all calls", "Only this call", "No". One call: "Yes, record this
  call", "No". Both add "Decide later" ("Recording stays off until you
  answer." while recording is known to be off; while it is or may be on,
  "Not answering counts as no.", `decideLaterNoteCapturing`), the same size as the answers but the quiet one, which puts the
  prompt away without answering (it counts as not agreed) and leaves a small "Recording
  request · Answer" chip that brings it back. One-to-one requests (series
  and single call) leave out every sentence about a group or sharing.
- **Changing** ("Change my answer", 44 px, wherever the person's own answer
  shows; the room's recording pill opens it too via `recordingAction` /
  `recordingPressed`): from "all calls", "Not this call" (this call only,
  the series answer stays) or "No, stop recording my calls" (a full
  withdrawal); from "all calls except this one", "Record this call too" or
  the full withdrawal; from "this call", "No, stop recording this call";
  from "no" or "withdrawn", the yes choices with the full text again.
  "Keep my answer" or Escape closes it unchanged.
- Joining does not dismiss it; Escape never answers it. It is a labelled
  dialog region, not a modal; it takes the keyboard only when nothing else
  has it or when the person asked, and gives it back when it goes. The
  buttons stay disabled from the press until the server's answer changes
  `mine` (or the request); a 15 s guard gives them back if nothing comes.

The status component says one neutral sentence for both a refusal and no
answer yet: "Not recording. Waiting for everyone to agree." No counts, no
"declined", and the person who asked sees the same. Otherwise "This call is
being recorded. Everyone here agreed." (only to a viewer whose yes covers
this call; anyone else reads `recordingNeutral`, "This call is being
recorded."), "Recording could not start. Nothing
is being recorded." (with Start for whoever may control it), or the starting
and stopping sentences. Under it, the person's own answer and "Change my
answer"; after a full withdrawal, how to have earlier recordings deleted
(the privacy e-mail as a link). Start / Stop only when
`canControlRecording` is set.

One source of truth: pass `meetingConsentRecording(state, labels)` as the
room's `[recording]`. The pill shows only while capture is starting, on,
stopping or unknown (its word from the consent set, `IMeetingRecording.label`);
while the room asks or waits it is neutral, not red. The live
region says the status sentence once (`IMeetingRecording.spoken`). Joining
while capture is (or may be) on, with an answer needed, it says that
first, then the request ("This call is being recorded. Recording request:
…").

**Questions for the attorney** (the draft is v1; nothing here is approved):

1. The neutral state deviates from draft v1 §C line 4, which tells the
   person asking how many have not agreed. This build shows no counts and
   no refusal to anyone, so a "no" cannot be singled out in a small group.
2. (Q5) When missed members can't watch (`missedMembersCanWatch: false`),
   this build leaves out the draft's sentence about a member who missed a
   call asking to watch; it shows only while the setting is on.
3. "Decide later" and its line "Recording stays off until you answer.",
   "Scroll for more", the chip, the "can't be shown right now" sentence, "Not this call" / "Record this call too", the
   failure sentence and the wording-mismatch sentence are new text, not in
   the draft.

#### The server (`MeetingConsentClient`, `meeting-consent-wire.ts`)

The server is the reference: sneat-work `meetingus`
(`roomconsent4meetingus`, endpoints `room_consent`,
`room_consent_request` and `room_consent_answer`). The wire mirror lives in
one file, `meeting-consent-wire.ts`; a spec parses the backend's goldens,
copied to `src/lib/room/testdata/` (source commit named there), and fails
on any key or value the mirror does not declare, on any key it requires
that is missing, and on any declared key no golden carries (listed as not
covered yet: the disclosure's `textDigest`, the view's `mineHeld`, the
ask's `locale`, the answer's `recordedAs`).

**Not an exact mirror today.** The goldens are the server's at
`dd5f065`; the server has moved on since (`mineHeld`, `textDigest` and
further goldens, among them one of the client's request bodies). The
mirror types `mineHeld` and `textDigest` as optional, and no UI asks a
viewer to confirm a held answer yet. Re-copying the goldens waits until
the consent storage is settled.

| Server (wire)                                                                                                                                                    | View model / client                                                                                                                        |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `disclosure` (series prompt), `request.disclosure` (the prompt's own; a call request's hash also covers the call)                                                | `request.disclosure`; the answer echoes the request's                                                                                      |
| `request.askedBy` (a contact id)                                                                                                                                 | `request.askedBy` = the host's `name(id)`, or '' (neutral words); never the id                                                             |
| `occurrence {id, revision, start}`                                                                                                                               | kept in `client.view()`; echoed by every answer (a `yes_call` must match it)                                                               |
| `mine`: `none`, `answer_needed`, `yes_series`, `yes_call`, `no_series`, `no_call`, `series_except_call`, `withdrawn`                                             | `mine`: no request shown, `needed`, `series`, `call`, `no-series`, `no-call`, `series-except-call`, `withdrawn`                            |
| `recording`: `off`, `waiting`, `starting`, `recording`, `stopping`, `failed` (only `off`/`waiting` until F25)                                                    | `recording`; any other value, or none, is `unknown`                                                                                        |
| `canRequest`, `canControlRecording`                                                                                                                              | `client.canRequest()`, `canControlRecording`                                                                                               |
| `locales`, `reason: wording_unsupported` (no disclosure)                                                                                                         | read once more in the first of `locales` an app set has; else `unverified`                                                                 |
| `{reason: not_found \| consent_unavailable}`                                                                                                                     | `client.error()`; `not_found` clears the state, `consent_unavailable` keeps it with `recording: 'unknown'`                                 |
| `basedOnSeq`, `etag`, `{notModified: true}`                                                                                                                      | echoed by the answer; sent back by the next read                                                                                           |
| answer `{requestId?, choice, basedOnSeq, disclosure, occurrence}`; `choice` `yes_series`, `yes_call`, `no_series`, `no_call`, `withdraw_series`, `withdraw_call` | from the component's `(answered)` / `(withdrawn)` (`meetingConsentWireChoice`); `requestId` is the open request's id                       |
| answer `{outcome: recorded \| replayed \| refused, reason?, recordedAs?, mismatch?, view}`                                                                       | the view is adopted; a refusal sets `result`                                                                                               |
| ask `{requestID, scope, locale?}` → `{outcome: requested \| refused, reason?, view}` (`request_open`, `request_limit`, `request_conflict`, `not_allowed`)        | `client.ask(scope)`: a fresh `requestID`, the same one on its retries; `result` `ask_open`, `ask_limit`, `ask_not_allowed`, `ask_not_sent` |
| 400 `invalid_request`, 429 `rate_limited` + `Retry-After`, 503 `{error: not_persisted, held}` + `Retry-After`, 503 `service_unavailable`                         | thrown by the host's transport as `{status, error, held?, retryAfter?}`                                                                    |

The disclosure hash (`meetingConsentDisclosureHash`, WebCrypto SHA-256 of
`meetingConsentCanonical`: `JSON.stringify` of `{facts, kind, locale,
occurrence?, scheme, textDigest?, version, wordingId}` with sorted keys and
NFC strings, the start in UTC with microseconds) reproduces the backend's
seven vectors. The client recomputes it for the request it would show and
marks the request `unverified` when it differs: it only notices "what I
show is not what the server hashed"; it never trusts itself over the
server.

`MeetingConsentClient` is a plain class with signals (no Angular DI),
created per room. It reads every 5 s while a request is open or recording
is not off and every 15 s otherwise (never under 2 s), sends the last
`etag`, backs off after failures, waits out `Retry-After`, and stops while
the tab is hidden. After `unknownAfterFailures` (2) failed reads in a row,
or a `consent_unavailable` read, the last state stays with `recording:
'unknown'` (the answer and its withdrawal stay; never "not recording" from
a stale read) until a read succeeds. With nothing shown yet, the state is
`{ recording: 'unknown' }` alone: the "Recording may be on" pill, never no
pill. It exposes `state()` (the component's `state`),
`labels()`, `notice()` (the live retry line), `result()` (the oldest
result not dismissed, closed with `dismissResult()`), `pending()`,
`canRequest()`, `view()` and `error()`. Every read, ask and answer is
bounded by `requestTimeoutMs` (30 s): then its signal aborts and it counts
as no answer, so a hung request never stops the retries or the reads.
Reads also go on while a "no" or a withdrawal is being retried: a retry
never holds the status line back. A 200 read body that is no view, no
`{notModified: true}` and no reason (a proxy, a newer server, a broken
deploy) is a failed read (`error()` `invalid_response`): it counts toward
`unknownAfterFailures`, so the state becomes `unknown`, never a lasting
"Not recording".

- **The person's own "no" or withdrawal not stored yet** is laid over
  `state()` at once, before any reply, and until its `recorded`/`replayed`:
  `mine` is the reduction's (`withdrawn`, `no-series`, `no-call`, or
  `series-except-call` beside a series yes), so the old yes never shows and
  "Everyone here agreed" is never said. Start is never offered meanwhile
  (`canControlRecording` is cleared whenever `consentControl` would say
  `start`; Stop stays). Only ever a reduction: a yes is never shown before
  the server stored it. This is the client doing the host's duty below.
  The backend is the gate for starting a recording (F25, not built yet):
  no app may construct the client before F25 exists.

- **A yes** is sent once, never resubmitted. Refused as
  `stale_disclosure`, `state_changed`, `no_request` or
  `scope_not_offered`: the fresh view is shown and the person is told
  "Your answer was not saved. The recording request changed. Please read
  it again." A yes whose request changed on screen since it was drawn, or
  that is `unverified`, is not sent. No answer: "Your answer was not saved.
  Please try again."; a 429: "Too many tries…"; `consent_unavailable`:
  "…not available right now." ("Recording stays off." added only while
  recording is known to be off).
- **A "no" or a withdrawal** is retried with the same body (so the server
  replays it) until the server answers `recorded` or `replayed` for that
  exact body: after a 503 (`not_persisted`, `held` true or false: the same
  words), a 429, no answer, a timeout, an outcome this build does not know,
  or a refusal with `consent_unavailable` (never dropped: kept and sent
  again), waiting at least
  `Retry-After`, doubling up to 30 s. Meanwhile, for **any withdrawal**
  (notice `retrying_withdrawal`, whatever the recording state, even when
  no reply came at all): "Not saved yet — retrying. Recording stops as
  soon as this is saved." (`noticeRetryingWithdrawal`). For a "no" from
  someone with no yes in force (notice `retrying`): "Not saved yet —
  retrying. Recording stays off." (`noticeRetrying`), or the withdrawal
  sentence while the call is or may be recording. The answers are
  disabled, reads go on. Hosts that render the notice themselves pass the
  state's `recording` to `consentNoticeText(notice, labels, recording)`.
  A view never counts as stored, not even one that shows it in force:
  `mineHeld: true` means the server holds it without having stored it, so
  only the answer to this body ends the retries. Any other refusal (for
  example `not_found`), or a 400, is for good: the retries stop and the
  entry is kept, marked (below).
- **Kept across a reload:** with `pendingKey: {spaceID, meetingID,
userID}`, a pending "no" or withdrawal is kept in `storage` (default
  `localStorage`, every call in try/catch) as exactly `{endpoint:
'room_consent_answer', body, createdAt, at}` (`at`: the `pendingKey` it
  was made under), each under **its own key**
  `sneat.meeting.consent.pending.2:<spaceID>:<meetingID>:<userID>#<operation id>`
  (key format 2), each id encoded with `encodeURIComponent` (so user
  `alice#second` is `alice%23second` and never matches user `alice`). An
  entry is read only when its key is exactly the one its stored `at` gives
  and `at` names this user. No host built the client before key format 2,
  so no device holds an entry in an earlier format: keys of any other
  shape (a bare key, an entry without `at`, the older prefix) are never
  read, sent or removed, and no owner is guessed from an ambiguous key.
  Two tabs never share a slot: a tab removes only the entry it wrote or
  loaded (compared by key and exact stored text), never another tab's, so
  one tab finishing a "no" cannot erase the other's newer withdrawal, and
  neither can overwrite the other's. `start()` lists the storage (the
  storage's `keys()`), and resumes this call's kept entries one after the
  other, oldest first, with the same body and the same notice as above,
  however old they are: a held withdrawal (or "no") never expires, so it is
  never dropped silently. Only unparseable text, or a kept yes, under this
  user's own key is removed unsent; an entry this build does not know (a
  newer build's endpoint or choice, after a rollback) is left as it is.
  Each is removed once stored or replayed; `destroy()` leaves it for the
  next client. A yes is never kept or resumed. A withdrawal also
  replaces a resumed "no" of the same reach (a "no" kept by another tab must
  not block it). What a wider press replaced is removed only once the wider
  one is stored; if the wider one is refused or gets a 400, the replaced
  entries are resumed again. As the page hides (`visibilitychange` → hidden) or goes away
  (`pagehide`), the pending reduction is sent once more through the optional
  `sendBeaconLike(endpoint, body)` hook (the host's `fetch(…, {keepalive:
true})` with its auth); its errors are ignored.
- **When the browser cannot keep it** (private mode, a full quota, storage
  cleared during the retries, or a storage without `keys()`, so a reload
  could not find it): every write is read back, and before every retry the
  entry is written again if it is gone. While it is not kept, the notice is
  `retrying_unkept` / `retrying_withdrawal_unkept`, never the kept one: "Not
  saved yet — retrying. We could not save this on this device: stay on this
  page until it is sent." (then "Recording stops as soon as this is saved."
  or, for a "no" while recording is known off, "Recording stays off."). It
  goes back to the kept notice once a write sticks again. A host that passes
  no `pendingKey` (or `storage: null`) keeps nothing and keeps the plain
  notices: pass a `pendingKey` in every room.
- **A series withdrawal made in another call.** The host's location is
  `{product, spaceID, meetingID}`, and `meetingID` is one call: the series
  is the server's (backend `roomconsent4meetingus`: a meeting without a
  series is its own series), and no view carries a series id. So an entry
  is kept under the call it was made in, and must be sent there ("in the
  meeting it was made in", below): sending it through another call's
  endpoint would misroute it. Instead, `start()` in ANY call also finds this
  user's entries kept under other calls of the host (any space; another
  user's are never read), and sends each once, oldest first, to its own call
  through the host's `answerElsewhere({spaceID, meetingID}, body, signal)`,
  all at once (one that hangs or fails never holds up another), and retries
  each with the same backoff as this call's while the room stays open; it
  is removed only once that call's server stored or replayed it. While one
  is not stored (no answer, a 503, `consent_unavailable`), the result
  `elsewhere_not_saved` shows once: "An answer you gave in another meeting
  is not saved yet — retrying." It goes by itself once none is failing. A
  refusal for good there (`not_found`, any refusal but
  `consent_unavailable`, or a 400) stops its retries and keeps it, marked:
  result `elsewhere_refused` ("…was not saved, and is not sent again. If
  that meeting is still there, please answer in it again."), never sent
  again at any open. That call's view is not adopted. **Without `answerElsewhere`, such an entry waits until
  its own call is opened again**: a host whose calls of one series have
  different `meetingID`s must give `answerElsewhere`.
- **A meeting that is not there:** this route answers it with a 200
  `not_found` refusal, and that ends the retries, with result `gone`:
  "Your answer was not saved: this meeting is no longer available."
  (nothing about recording). A bare HTTP 404 or 410 is a deploy or proxy
  fault (the person may be in a call being recorded), so it is retried like
  a 503: at most `maxRetryMs` apart while visible, at least `hiddenRetryMs`
  while hidden.
- **Two lines: the live retry, and results until closed.** `notice()` is
  only what a running retry says now, so a result never hides "Not saved
  yet — retrying". A failure or refusal (`not_saved`, `gone`, `changed`,
  `unavailable`, `too_many`, the ask notices, `elsewhere_not_saved`,
  `elsewhere_refused`) is a `result()`: it stays through whatever follows
  (the next kept entry, a retry, a press) until `dismissResult()` (the
  component's "OK"). Several wait in order, oldest first.
- **A refusal for good is kept, and shows until closed.** A kept "no" or
  withdrawal refused for good is not removed: its entry is marked
  `refused` (the server's reason, or `invalid_request`) and never sent
  again. Its result shows at every open, even after a reload, until the
  person closes it; closing it removes the entry (only while it is still
  the text written). So no withdrawal that was never stored leaves the
  device without the person having seen that it was not saved.
- **A browser that cannot keep it says so at once:** when the first write
  does not stick, the `_unkept` notice shows before the first reply.
- **A change of signed-in user:** the host must call `destroy()` on the
  client before the signed-in user changes (and build a new one with the
  new `pendingKey`): a client still retrying would otherwise send the old
  user's withdrawal with the new user's credentials. Kept entries stay on
  the device after sign-out (a withdrawal is never lost) and are only ever
  sent for the user who made them.
- **While the tab is hidden** a "no" or withdrawal is retried at most every
  `hiddenRetryMs` (60 s); as the tab shows again the retry goes at once.
- One press at a time: a second one while `pending` is `busy`, except a
  reduction that covers more (every call, after a "no" to one call), which
  replaces the one being retried.
- A refused ask: `request_open` and `request_limit` have their own words;
  `not_allowed` says the viewer cannot ask now (`askNotAllowed`, no "try
  again": it would not help); anything else "Your request was not sent.
  Please try again." (a new press is a new request id).

**What the host injects:** `read`, `ask` and `answer` (its transport for
the three endpoints, with the location `{product, spaceID, meetingID}`;
throw `{status, error, held, retryAfter}` for a non-200, `retryAfter` from
the `Retry-After` header in seconds), `id()` (request ids,
`[A-Za-z0-9_-]{16,64}`), `name(contactId)` (the asker's display name, or
undefined), `locale` (the viewer's language), `pendingKey`, optionally
`storage`, `sendBeaconLike` and `answerElsewhere` (above), and, if the product gives the
server text digests, `textDigest({wordingId, locale, version})`. Call
`remap()` when names arrive later.

**Text digest (pending server field):** the server will add an optional
`textDigest` to the view's disclosures. The client uses
`view.request.disclosure.textDigest`, then `view.disclosure.textDigest`
(same locale), then the host's `textDigest` hook; with none, a hash made
with a digest cannot be reproduced and the request shows as "can't be
shown". The field is optional in `meeting-consent-wire.ts`, so the current
goldens (which lack it) still parse.

Not built yet: a per-member consent list and a "group requires recording"
check at the door.

**The host's duty for a "no" or a withdrawal.** The components only emit
`(answered)` and `(withdrawn)`; the host sends them (`room_consent_answer`).
The server always accepts a refusal or a withdrawal and never rate-limits
one (backend `roomconsent4meetingus`, item 7 and "Obligations of the
recording interlock"), so the host must make sure it is stored:

- Until the server confirms it stored it (`outcome` `recorded` or
  `replayed`), send the **same body** again (same `requestId`, `choice`,
  `basedOnSeq`, `disclosure` and `occurrence`), in the meeting it was made
  in, also after a reload or a reconnect (keep the pending body where the
  page can find it again). This covers HTTP 503 `{"error":
"not_persisted", "held": true | false}` (wait `Retry-After`, the backend's
  stated duty) and, by the same reasoning, an answer that never arrived
  (a timeout, a lost response, `service_unavailable` or another 5xx):
  nothing confirmed the store, and the same body again is safe because a
  "no" already stored comes back `replayed`.
- Stop on any other final answer: a `refused` outcome (for example
  `not_found` or `not_allowed`) or HTTP 400 `invalid_request` will never
  become `recorded`; show the view it carries.
- Meanwhile treat the person as not agreeing: show their "no", never
  "agreed", and never offer to start recording for them.
- `held: true` means the room's own gate also blocks recording for them
  until the entry is stored. `held: false` means nothing on the server
  protects them (the database is down, or no room knows them); until the
  recording interlock (backend F25, not built yet) exists, only this client
  stands between them and a recording they refused.
- When a view carries `mineHeld: true` (a choice made in another meeting
  could not be stored and its series is unknown), ask the person to
  confirm their choice here; `mine` already shows it.

This client's own rule, not the backend's: a "yes" is not sent again as it
was. A refused yes (`stale_disclosure`, `state_changed`) stored nothing,
and the person answers again on the fresh view.

### Entry outcomes (`MeetingEntryFlow`, `<sneat-meeting-entry-wait>`)

```ts
entry = new MeetingEntryFlow({ send: (body, signal) => api.roomEnter(body, signal), labels: MEETING_ENTRY_LABELS_EN, maxDevices: 2, policyText: (reason) => myWords[reason] });
// <sneat-meeting-room [requestEntry]="entry.request" [entryTimeoutMs]="entry.entryTimeoutMs"
//   [opensAt]="entry.opensAt() ?? opensAt">
```

The pure `entryFlow(state, event, limits?)` turns `room_enter` outcomes into
what the room shows:

- Every retry is bounded. It never asks before the server's `retryAfter`
  (it waits up to 20 % longer, so people do not all ask at once); without
  one it waits 2 s for `checking_devices` and `rate_limited`, 5 s for
  `room_busy`, 1 s for `in_progress` and `already_issued`, ±20 %, never
  less than 1 s. It asks at most `maxAttempts` times (40), keeps asking
  after the first `checking_devices` for at most `maxDeviceCheckMs`
  (`MEETING_ENTRY_MAX_DEVICE_CHECK_MS`, 90 s, the life of the server's
  device check, which decides about 45-50 s in), and never longer in all
  than `maxWaitMs` (`MEETING_ENTRY_MAX_WAIT_MS`, 180 s, the backend's
  bound). Then it stops calmly as a service refusal with Try again. Join
  stays busy and Cancel (or the room going away) stops it. The wait's clock
  runs only while it waits.
- Entering never disconnects another connection of the person: the server
  admits on a free device slot, says `checking_devices` while a device that
  just left still looks connected, or refuses `too_many_devices`.
- `checking_devices` says "Checking your other devices… retrying in 4 s",
  `rate_limited` "Lots of people are joining…", `room_busy` "The room is busy
  right now. Trying again…" (no countdown). They ask again with a new
  request id; `in_progress` asks again with the same id, silently.
- `opens_later` gives the room its opening time, and the room shows its
  countdown instead of a failure.
- `too_many_devices` says "You're already in this call on 2 devices. Leave
  the call on one of them to join here." (the count from the refusal's
  `maxDevices` when the server sends it, else the host's `maxDevices`, else
  "on your other devices"), with Back to session first and Try again as
  the second way (`IMeetingFailure.backFirst`): once the person has left on
  the other device, Try again gets `checking_devices` and then gets in.
- Service refusals say "We couldn't check your entry." with the room's Try
  again.
- Policy refusals use the host's own sentence, and "You can't join this
  session. See its details." when the host has none.

The credential goes straight to the room and is never part of `state()`.
The entry it returns carries `issuedAt`, when the admission arrived.

When the room brings back a call the network took (`rejoinWithinMs`), each
try is one `request`: the flow's own waits run inside it (an immediate
rejoin often gets `checking_devices`, because the departed device slot
looks connected for up to about 45 s), the room waits for it to finish
before deciding, and the flow's limits end it as the flow's refusal, never
as another loop. Two bounds apply: a try that times out (`entryTimeoutMs`,
the flow's `entryTimeoutMs` of 210 s by default) counts as a passing network
problem and the room tries again with a fresh flow request, so the room's
`rejoinWithinMs` (180 s by default) is what ends a recovery stuck in
`checking_devices`; it then shows the offline or network ending with
Rejoin, not the flow's own "gave up" words.

`hourCycle` (`'h12' | 'h23'`) on the room, the consent prompt, the agenda
and the entry flow's `time` is the viewer's own clock, when they chose one
("7:00 PM" or "19:00"); left out, the locale decides. Pass a full locale
(`en-GB` for a viewer in Ireland, not `en`): the consent prompt formats the
call's day and time in one go, so the locale orders both ("Tue 17 Nov,
19:00"; `en-US` "Tue, Nov 17, 7:00 PM").

This library was generated with [Nx](https://nx.dev).

## Running unit tests

Run `pnpm exec nx test extension-meetingus-ui` (from the repository root) to execute the unit tests.
