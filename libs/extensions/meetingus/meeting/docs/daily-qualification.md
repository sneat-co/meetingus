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
   node node_modules/vite/bin/vite.js --config libs/meeting/e2e/harness/vite.config.mts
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
`exp` it was refused (clock skew allowance).

### Q2. Can a token be replayed?

1. Mint for A with 120 s. Join, Exit, then Rejoin with the same token within
   the 120 s.
2. Open a second profile and join with the same token while the first is
   still in.

Record: whether each join succeeds. With `enforce_unique_user_ids` the second
join should eject the first, so also Q3.

### Q3. Duplicate user: does the newer connection displace the older one?

1. Profile 1 joins as A. Profile 2 joins as A with its own fresh token.

Record: in profile 1, the Daily error type (expected `ejected`), its
message, and the room's state (expected `left` with cause `removed`). Note
whether Daily's error says anything that tells displacement apart from a
moderator eject (the room has no in-call "connected elsewhere" state; if it
does, that is a follow-up). Record the time from profile 2's `joined` to
profile 1 being out.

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
`left`/`removed`, then refused at join), and whether step 3 gets back in.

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

## Where results go

Write the answers back into the F02 open questions of the group-room plan
(with dates and browsers), and fix the README's "Provisional" list and the
fake (`src/lib/room/fake-daily.test.ts`) where Daily behaved differently.
