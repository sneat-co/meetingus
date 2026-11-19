# Daily qualification (manual, real Daily)

The F02 questions a client can answer, each with steps on the qualification
page and what to write down. The unit specs run against an in-memory fake of
daily-js. This run is what confirms the fake (and the adapter's provisional
mappings, listed in the README) against the real service.

## Setup

1. Have a Daily domain and API key that are not production. Keep the key out
   of the repo, the shell history (`read -s DAILY_KEY`) and the notes.
2. Create a private room shaped like the backend's (`client.go`):

   ```sh
   curl -s -X POST https://api.daily.co/v1/rooms \
     -H "Authorization: Bearer $DAILY_KEY" -H 'Content-Type: application/json' \
     -d '{"name":"qual-'"$(date +%s)"'","privacy":"private","properties":{
           "max_participants":12,"enforce_unique_user_ids":true,
           "eject_at_room_exp":true,"exp":'"$(( $(date +%s) + 3600 ))"',
           "enable_screenshare":false,"enable_chat":false}}'
   ```

   Note the room's `url`.

3. Mint tokens like the backend does: non-owner, no recording, no
   `user_name`, `user_id` = `{alias}-{slot}` (alias: 32 base64url characters),
   `nbf` now, `exp` 60 s ahead (120 s at most), no `eject_at_token_exp`.
   Use test aliases only, never a real person's id:

   ```sh
   mint() { # mint <room-name> <user_id> [seconds]
     now=$(date +%s)
     curl -s -X POST https://api.daily.co/v1/meeting-tokens \
       -H "Authorization: Bearer $DAILY_KEY" -H 'Content-Type: application/json' \
       -d '{"properties":{"room_name":"'"$1"'","user_id":"'"$2"'","is_owner":false,
             "nbf":'"$now"',"exp":'"$(( now + ${3:-60} ))"'}}' | jq -r .token
   }
   A=QualAliasAAAAAAAAAAAAAAAAAAAAAAA-1   # 32 characters, then -slot
   B=QualAliasBBBBBBBBBBBBBBBBBBBBBBB-1
   ```

4. Serve the page from the repo root and open it:

   ```sh
   node node_modules/vite/bin/vite.js --config libs/extensions/meetingus/meeting/e2e/harness/vite.config.mts
   # http://127.0.0.1:4291/qualify.html?room=<room url>
   ```

   `127.0.0.1` is a secure context, so camera and microphone work. A phone or
   a second machine needs HTTPS (for example a tunnel) — note which was used.
   Use two browser profiles (or two browsers) for two people.

The page is the real `<sneat-meeting-room>` with the real
`DailyRoomAdapter`. Paste the room URL and a token, then use the room's own
buttons. The log shows each adapter state change, each room event and each
Daily error as the adapter logs it (redacted). "Record participants" adds
the participants and devices. "Copy log" copies the log with the pasted
token cut out. Token claims and seconds left show under the fields. Paste a
fresh token before every Try again or Rejoin: the page never mints one.

For every run, record: date, browser and version, OS, network (wired, Wi-Fi,
phone), daily-js version (0.94.0), and the copied log.

## Questions

### Q1. Is the token's `exp` checked only at join?

1. Mint for A with 60 s. Join at once. Stay in the call for 3 minutes.
2. Mint for A with 10 s. Wait 20 s, then press Join.

Record: whether step 1 stays `joined` past `exp` (the backend sets no
`eject_at_token_exp`), and the exact Daily error type and message in step 2
(expected `exp-token` → room failed `entry-expired`, with one silent entry
retry visible as a second "entry asked" line), and how many seconds after
`exp` it was refused (clock skew allowance). The page cannot mint, so it
refuses to hand the same expired token to that retry ("That token has
expired. Paste a fresh one, then Try again."); a real host mints a fresh one.

### Q2. Can a token be replayed?

1. Mint for A with 120 s. Join, Exit, then Rejoin with the same token within
   the 120 s.
2. Open a second profile and join with the same token while the first is
   still in.

Record: whether each join succeeds. With `enforce_unique_user_ids` the second
join should eject the first, so also Q3.

### Q3. Duplicate user: does the newer connection displace the older one?

1. Profile 1 joins as A. Profile 2 joins with **the same token** (the same
   entry opened in a second window).

A fresh entry from the server is a different credential on its own free
device slot (sneat-work PR 83), so it never displaces anyone: the server
admits it on a free slot, answers `checking_devices` (retry after
`retryAfter`) or refuses `too_many_devices`. "Duplicate user_id" happens only
when the SAME slot is used twice: one credential in two windows or
connections, or a reconnect that opens a new session.

Record: in profile 1, the Daily error type (expected `ejected`), its
message (expected "Duplicate user_id"), and the room's state (expected
`left` with cause `displaced`: "This call was opened in another window or
device." with "Rejoin here"). Record the time from profile 2's `joined` to
profile 1 being out. Then, in profile 1, press Rejoin here: a fresh entry,
its own slot; profile 2 must stay in the call.

### Q4. Does a reconnect need a fresh token?

1. Mint A with 60 s. Join. After `exp` has passed, take the network away for
   about 20 s (DevTools Network "Offline", or Wi-Fi off), then back.
2. Same, but about 2 minutes offline.

Record: the state sequence (expected `reconnecting` then `joined`, or a
fatal error); if fatal, the Daily error type. If an expired token blocks the
reconnect, the room should show it as entry expired, and Try again goes back
through the entry flow (`room_enter`) — never with the old token. Note
Daily's own docs: "If the meeting token has expired (and the room is not
public) the user will not be able to rejoin the room."

### Q5. Does a ban stop Daily's own reconnect?

Use the backend's ban, or Daily's REST eject with ban:
`POST /v1/rooms/<name>/eject` with `{"user_ids":["<user_id>"],"ban":true}`
(record which).

1. A joins. Eject and ban A's user id.
2. Then, with a fresh token for A, Join again.
3. A joins; take A offline; ban while A is offline; bring A back.

Record: the Daily error type at each step and the room state (expected
`left`/`ended-for-you`, or what "When Daily ejects…, the host answers"
says, then refused at join), and whether step 3 gets back in.

### Q6. Presence latency

1. A is in. B joins. Note B's `joined` time in B's log and the time A's log
   shows "2 people".
2. B presses Exit; note the time A's log shows "1 people".
3. B closes the tab without Exit; note the time A shows "1 people".
4. B goes offline (network off) for good; same.

Record: each delay in seconds (three runs each; give the range).

### Q7. Camera-off join, and audio only

1. Uncheck "Camera on at entry" and join. Then turn the camera on and off in
   the call.
2. Block the camera in the browser's site settings and join: expect the room
   to fail `permission-denied-camera` and offer "Join without camera"; press
   it.
3. Do the same with the microphone blocked.
4. Close every other app using the camera, then open one that holds it
   (another browser with a camera page) and join.

Record: whether the browser shows a camera prompt or light in step 1 before
the camera is turned on, what B sees for A (placeholder tile, no stall), the
room's reason in steps 2 to 4, the Daily `camera-error` type and message, and
whether audio flows both ways in each.

### Q8. The 12-person cap

1. Join 12 connections (profiles, or tabs with distinct user ids and tokens;
   camera off is fine). Then a 13th.

Record: the 13th's Daily error type (expected `meeting-full` → `room-full`),
and the first 12's tiles and layout (4 columns at 10 or more). Note CPU and
whether video stays smooth on the test machine.

## Also check while doing the above

- "Check camera", then Hide: the browser's camera light goes off within
  about a second. Check camera, then Join: one camera prompt, and the picture
  carries into the call.
- Choose another camera, microphone and speaker in the settings, in the call:
  the change takes effect and the selection survives. Record the browser:
  speaker choice needs `setSinkId`.
- `network-quality-change`: on a throttled network (DevTools "Slow 3G"),
  record the `networkState` values seen (typed `good | warning | bad |
unknown`; only `bad` counts as poor) and whether the room says "Your
  connection is unstable" after about 4 s.
- In profile 1 the log never shows a token, and the page's DOM never has one
  (DevTools: search the Elements panel for the token's first 12 characters).

## Results 2026-11-13

First run: daily-js 0.94.0, headless Chromium 156 (Playwright 1.64, fake
camera and beep microphone), one wired datacentre VM (Hetzner, Nuremberg),
rooms and tokens byte-for-byte as `daily4meetingus` makes them. Full report
and raw logs: `~/.wb/reports/cm-peer-groups-park/daily-qualification-20261113.md`
on the VM. **Two and three people see and hear each other: PASS.**

| Question                 | Observed                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Q1 token `exp`           | Checked only at join: a production token (no `eject_at_token_exp`) was still `joined`, video running, at exp + 90 s. With `eject_at_token_exp` the person is out 0.4 s after exp with `ejected` "Meeting has ended". Joining after exp: `exp-token` "This meeting is no longer available" → `entry-expired`. Skew below 10 s not probed.                                                                                                                                       |
| Q2 token reuse           | A token with time left works again after Exit (Rejoin). The same token in a second tab displaces the first (Q3).                                                                                                                                                                                                                                                                                                                                                               |
| Q3 duplicate user        | Measured with two separately minted tokens for the same `user_id` (what one slot looks like to Daily; today's server never mints two credentials for one slot, so in production this is the same credential opened twice, as in Q2, which also displaced): the newer connection wins: the older gets `ejected` "Duplicate user_id" 12 ms after the newer joins. The message is what tells displacement apart: now `displaced`. Presence lists both sessions for a few seconds. |
| Q5 steps 1-2 ban         | In the call: `ejected` "Meeting has ended", the same as any eject. A fresh-token rejoin is refused before joining with `ejected` → `entry-refused`. A ban sent while nobody is in the call returns 404 and records nothing: the banned user then joins normally.                                                                                                                                                                                                               |
| Q6 presence              | Another person's tile appears in 0.01-0.2 s and goes in 0.3-0.4 s. Daily's REST presence shows a join in 0.4-0.8 s but keeps a departed person for **29-34 s** (Exit 31 s, tab closed 29 s, offline 34 s).                                                                                                                                                                                                                                                                     |
| Q8 cap                   | Qualified with `max_participants: 2`: the third gets `meeting-full` "Meeting is full" → `room-full` ("This call is full."). The first two are unaffected.                                                                                                                                                                                                                                                                                                                      |
| Server eject             | `POST /eject {"ids":[sid]}` with a live session: `ejected` "Meeting has ended" within 1 s. With a stale session id from presence: 200 `{"ejectedIds":[]}` and nobody is ejected.                                                                                                                                                                                                                                                                                               |
| Room `exp` in the call   | Everyone gets `ejected` "Meeting has ended" 0.7-1.1 s after exp (`eject_at_room_exp`), never `exp-room`. A later join gets `exp-room` "This room is no longer available" → `room-closed`.                                                                                                                                                                                                                                                                                      |
| Room deleted in the call | Everyone gets `no-room` "Exiting meeting because room was deleted" (`errorMsg` "Meeting has ended") 1.3-1.7 s later: the normal end of a call, now `ended`.                                                                                                                                                                                                                                                                                                                    |
| Offline                  | `network-connection` interrupted about 10 s after going offline → `reconnecting`; about 22 s later `connection-error` "signaling connection failed" → `offline`.                                                                                                                                                                                                                                                                                                               |
| Media path               | UDP straight to Daily's SFU (eu-central-1), RTT 4-6 ms, topology `sfu` even for two. No TURN was needed from this host. First remote frame 1.8 s after Join.                                                                                                                                                                                                                                                                                                                   |
| CSP                      | The README policy (no `'unsafe-eval'`): two people with live audio and video, no `securitypolicyviolation`. `avoidEval` works.                                                                                                                                                                                                                                                                                                                                                 |
| Origins contacted        | `https://c.daily.co` (call machine), `https://gs.daily.co`, `wss://…wss.daily.co` (signalling), UDP media to the SFU's IP. All covered by `*.daily.co`.                                                                                                                                                                                                                                                                                                                        |

Every ending arrives as `error` followed by `call-instance-destroyed`;
`left-meeting` fires only on our own leave. In the call, Daily's `ejected`
says "Meeting has ended" for a server eject, a ban, the room's exp and a
token's exp alike, so the adapter reports `ended-for-you` and the room asks
the host (`explainEnding`). The fake (`src/lib/room/fake-daily.test.ts`,
`DAILY_ERRORS`) sends these errors word for word, and
`e2e/harness/endings.html` shows each ending through the real room and
adapter (`e2e/daily-endings.e2e.ts`).

### Real devices, 2026-11-13

Chrome 157 and Safari on one Mac, real camera and microphone, a real Daily
room. The basics passed. Found, and what changed:

1. A peer who left while the lid was closed stayed in Safari's list 11+
   minutes (3 shown, Daily presence and Chrome said 2): the roster was not
   rebuilt after the reconnect. The adapter now redraws from
   `participants()` on every reconnect, on `visibilitychange`, on `online`
   and every 5 s, and logs once when `participants()` and
   `participantCounts().present` disagree for 10 s. Not yet known: whether
   Safari's daily-js snapshot itself kept the ghost (then only that log
   shows it). Re-test below.
2. Wi-Fi off 20 s: `reconnecting`, then about 11.5 s later `connection-error`
   "signaling connection failed (on reconnect)", and the room ended as
   offline. The room now brings the call back by itself (README, "When the
   network takes the call").
3. Chrome, lid closed: the page reloaded. Most likely Vite's dev client,
   which reloads the page once its websocket comes back; the harness now
   serves without it (`server.ws: false`). Not established.
4. Once, Safari: `not-allowed` at join with a 30 s old token. Unexplained;
   a refused join now logs Daily's type and the entry's age.

Re-test on real devices (two browsers, two people):

- Ghost: A and B in; close A's lid; B leaves; wait 1 min; open A. Within
  5 s of A being back, A shows 2. If not, copy A's log: a `roster` line
  means Daily's own snapshot kept B.
- Wi-Fi off 20 s, then on (each browser): "You're offline. Reconnecting…"
  over the stage, then back in the call without a press; the other person
  sees one tile for you (not two). Note how long until back in, and
  whether "Checking your other devices…" waits happened (log: room_enter).
- Wi-Fi off 4 min: after 3 min the offline ending with Rejoin; Rejoin gets
  in once the network is back.
- Mute, then Wi-Fi off 20 s: back in muted.
- Exit while "Reconnecting…": the left state; no rejoin when Wi-Fi returns.
- Lid closed 1 min on the qualification page (no dev websocket now): no
  reload; note whether Daily reconnects by itself or the room re-enters.
- Any `not-allowed`: copy the `join refused` line (type and entry age).

### Not yet tested

- Q4: an expired token across a real network loss (Playwright's
  `setOffline` cut signalling; it is not a true network loss). The room now
  treats `exp-token` in the call as the network's doing and re-enters with a
  fresh entry; still to be seen from real Daily.
- Q5 step 3: a ban while the person is offline; whether a ban outlives the
  call session.
- Q7: camera-off join, blocked or missing camera or microphone, a device in
  use; device and speaker switching; "Check camera".
- Q8 with 12 real connections (CPU, layout, smoothness).
- `network-quality-change` other than `good`, and the "unstable" hint.
- Clock skew below 10 s past a token's exp.
- Real cameras and microphones, Firefox, Safari, phones, and networks other
  than one datacentre VM (TURN was never exercised).

## Where results go

Write the answers back into the F02 open questions of the group-room plan
(with dates and browsers), and fix the README's "Provisional" list and the
fake (`src/lib/room/fake-daily.test.ts`) where Daily behaved differently.
