#!/usr/bin/env bash
# The C locale FIRST: under a UTF-8 locale bash's bracket ranges ([a-z] in
# the =~ checks below) also match non-ASCII letters.
export LC_ALL=C
# Refuse xtrace before any secret is expanded: under bash -x (or
# SHELLOPTS=xtrace) every expansion below would print the API key and tokens.
case "$-" in *x*) echo "refusing to run with xtrace on (it would print the secrets)" >&2; exit 2 ;; esac
case ":${SHELLOPTS:-}:" in *:xtrace:*) echo "refusing to run with xtrace on (it would print the secrets)" >&2; exit 2 ;; esac
# Real-account probe for the PROVISIONAL viewer-receive questions of README
# item 48 (UpdateReceive, viewer tokens with canReceive.byUserId). Tests and
# CI never run it against an account: they run it only against a fake curl
# on PATH (receive_probe_test.go). Run it once, by hand, with a TEST Daily
# key, before AskStage viewers go live. It answers:
#   (a) the update-permissions data key is the SESSION id (not the user id);
#   (b) whether an update REPLACES or MERGES a session's canReceive;
#   (c) canReceive.byUserId in a meeting token is honoured at join;
#   (d) the SERVER enforces it (no media reaches the viewer), not only the UI;
#   (e) what an update names a session that is not live (a departed viewer),
#       alone and mixed with a live one (is the live entry still applied?).
# and the send-revocation questions of item 48a (RevokeSend, a
# {"canSend": false}-only entry per session):
#   48a (a) a canSend-only entry is MERGED (the session keeps receiving);
#   48a (b) the server stops the session's tracks at once, and turning the
#       camera or microphone back on in that window stays refused;
#   48a (c) what a revoke naming a session that is not live answers, alone
#       and mixed with a live one (is the live session still revoked?);
#   48a (d) REST presence still lists a revoked session.
#
# Required environment:
#   DAILY_API_KEY   test account API key (read from the environment only)
#   DAILY_DOMAIN    the account's room host, e.g. acme.daily.co
#                   (^[a-z0-9][a-z0-9-]*\.daily\.co$)
# It needs an interactive terminal: an operator opens three join links
# (sender A, sender B, viewer V) in three browser windows (V in its own
# profile), and answers y/n after each step, printed as EVIDENCE lines.
#
# Output: for every call ONLY the label, the HTTP status and the provider's
# `error` code when it is one of Daily's documented error types (else
# "unlisted", or "-"); never a response body. The three join links (they
# carry tokens) are written to a file in a private temporary directory, never
# printed; the EXIT trap deletes that directory and the probe room. Bodies
# are built by jq and piped to curl; curl's headers come from a
# process-substitution config file, so no secret reaches the process list.
set -euo pipefail

: "${DAILY_API_KEY:?}" "${DAILY_DOMAIN:?}"
export DAILY_API_KEY
case $DAILY_API_KEY in *$'\n'* | *$'\r'*) echo "DAILY_API_KEY must be one line" >&2; exit 2 ;; esac
DOMAIN_NAME='^[a-z0-9][a-z0-9-]*\.daily\.co$'
[[ $DAILY_DOMAIN =~ $DOMAIN_NAME ]] || { echo "DAILY_DOMAIN must match $DOMAIN_NAME" >&2; exit 2; }
command -v jq >/dev/null || { echo "jq is required" >&2; exit 2; }
(exec </dev/tty) 2>/dev/null || { echo "the probe needs an interactive terminal (an operator records the evidence)" >&2; exit 2; }
API="https://api.daily.co/v1"

# STATUS, ERR and BODY hold the outcome of the last call (BODY only for
# callers that extract one validated field; it is never printed).
STATUS="" ERR="" BODY=""

cfgq() {
	local s=${1//\\/\\\\}
	printf '"%s"' "${s//\"/\\\"}"
}

safe_code() {
	local code
	code=$(printf '%s' "$1" | jq -r 'if type == "object" and (.error | type) == "string" then .error else "" end' 2>/dev/null || true)
	case $code in
	"") printf -- '-' ;;
	authentication-error | authorization-error | json-parsing-error | invalid-request-error | not-found | rate-limit-error | server-error)
		printf '%s' "$code" ;;
	*) printf 'unlisted' ;;
	esac
}

SAFE_PATH='^(/[A-Za-z0-9_-]+)+$'
SESSION_ID='^[A-Za-z0-9-]{1,64}$'
TOKEN='^[A-Za-z0-9._-]{1,4096}$'

# call LABEL METHOD PATH [BODY_FUNCTION ARGS...]
call() {
	local label=$1 method=$2 path=$3 out
	shift 3
	[[ $path =~ $SAFE_PATH ]] || { echo "unsafe request path refused" >&2; exit 2; }
	local cfg
	cfg=$(
		printf 'header = %s\n' "$(cfgq "Authorization: Bearer $DAILY_API_KEY")"
		printf 'header = "Content-Type: application/json"\n'
		printf 'request = %s\n' "$(cfgq "$method")"
		printf 'url = %s\n' "$(cfgq "$API$path")"
		printf 'write-out = "\\n%%{http_code}"\n'
		printf 'silent\n'
	)
	if [ $# -gt 0 ]; then
		out=$("$@" | curl --config <(printf '%s\n' "$cfg") --data-binary @- || true)
	else
		out=$(curl --config <(printf '%s\n' "$cfg") </dev/null || true)
	fi
	STATUS=${out##*$'\n'}
	case $STATUS in [0-9][0-9][0-9]) ;; *) STATUS="000" ;; esac
	BODY=${out%$'\n'*}
	ERR=$(safe_code "$BODY")
	out=""
	printf '%s -> HTTP %s error=%s\n' "$label" "$STATUS" "$ERR"
}

USER_A="probe-sender-a" USER_B="probe-sender-b" USER_V="probe-viewer"

room_body() {
	jq -cn --arg name "$1" --argjson exp "$(($(date +%s) + 900))" \
		'{name: $name, privacy: "private", properties: {exp: $exp, max_participants: 4, eject_at_room_exp: true, enforce_unique_user_ids: true}}'
}
# token_body ROOM USER VIEW_JSON: a sender token for VIEW_JSON null, else a
# view-only token receiving byUserId VIEW_JSON (the client's exact shape).
token_body() {
	jq -cn --arg room "$1" --arg user "$2" --argjson by "$3" --argjson exp "$(($(date +%s) + 900))" '
		{properties: ({room_name: $room, user_id: $user, exp: $exp, is_owner: false}
		+ if $by == null then {permissions: {hasPresence: true, canSend: true, canReceive: {base: true}, canAdmin: false}}
		  else {start_audio_off: true, start_video_off: true,
		        permissions: {hasPresence: true, canSend: false, canReceive: {base: false, byUserId: $by}, canAdmin: false}} end)}'
}
# perm_body KEY BYUSER_JSON: the body UpdateReceive sends, keyed by KEY.
perm_body() {
	jq -cn --arg key "$1" --argjson by "$2" \
		'{data: {($key): {hasPresence: true, canSend: false, canAdmin: false, canReceive: {base: false, byUserId: $by}}}}'
}
# perm_body_mixed KEY1 KEY2 BYUSER_JSON: one update naming two sessions.
perm_body_mixed() {
	jq -cn --arg k1 "$1" --arg k2 "$2" --argjson by "$3" \
		'{hasPresence: true, canSend: false, canAdmin: false, canReceive: {base: false, byUserId: $by}} as $e | {data: {($k1): $e, ($k2): $e}}'
}
# revoke_body KEY...: the body RevokeSend sends, one canSend-only entry per key.
revoke_body() { jq -cn '{data: ($ARGS.positional | map({(.): {canSend: false}}) | add)}' --args "$@"; }
by() { jq -cn --arg a "$USER_A" --arg b "$USER_B" --argjson ra "$1" --argjson rb "$2" '{($a): $ra} + (if $rb == null then {} else {($b): $rb} end)'; }

observe() {
	local answer=""
	while :; do
		printf '\n  OBSERVE %s: %s [y/n]: ' "$1" "$2" >/dev/tty
		read -r answer </dev/tty || { echo "no answer at $1: aborted" >&2; exit 1; }
		case $answer in y | n) break ;; esac
	done
	printf 'EVIDENCE %s %s: %s\n' "$1" "$2" "$answer"
}
# listed ID SESSION: records, from the last presence BODY, whether it still
# lists SESSION (no operator answer needed); "?" when that read was not a 2xx
# (a failed read is no evidence that the session was dropped).
listed() {
	local answer=n
	printf '%s' "$BODY" | jq -e --arg s "$2" 'any(.data[]?; .id == $s)' >/dev/null 2>&1 && answer=y
	[ "${STATUS:0:1}" = 2 ] || answer="?"
	printf 'EVIDENCE %s presence still lists the revoked session: %s\n' "$1" "$answer"
}
pause() { printf '\n  %s, then press Enter: ' "$1" >/dev/tty; read -r _ </dev/tty || exit 1; }

# session_of USER: the live session id of USER from the last presence BODY.
session_of() {
	local id
	id=$(printf '%s' "$BODY" | jq -r --arg u "$1" '[.data[]? | select(.userId == $u)] | last | .id // ""' 2>/dev/null || true)
	[[ $id =~ $SESSION_ID ]] || { echo "no valid session for $1 in presence" >&2; exit 1; }
	printf '%s' "$id"
}

room="grouptest-recv-$(date +%s)"
dir=$(umask 077 && mktemp -d)
cleanup() {
	set +e
	rm -rf "$dir"
	call "trap: delete $room" DELETE "/rooms/$room"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

call "create $room" POST /rooms room_body "$room"
[ "${STATUS:0:1}" = 2 ] || { echo "room not created" >&2; exit 1; }
links="$dir/join-links.txt"
for who in A B V; do
	case $who in
	A) call "mint sender A" POST /meeting-tokens token_body "$room" "$USER_A" null ;;
	B) call "mint sender B" POST /meeting-tokens token_body "$room" "$USER_B" null ;;
	V) call "Q47c mint viewer V receiving A only" POST /meeting-tokens token_body "$room" "$USER_V" "$(by true null)" ;;
	esac
	tok=$(printf '%s' "$BODY" | jq -r '.token // ""' 2>/dev/null || true)
	BODY=""
	[[ $tok =~ $TOKEN ]] || { echo "no token for $who" >&2; exit 1; }
	printf '%s https://%s/%s?t=%s\n' "$who" "$DAILY_DOMAIN" "$room" "$tok" >>"$links"
	tok=""
done
echo "== join links (with tokens) are in $links; it is deleted on exit"
pause "Open A and B (camera AND microphone on; each shows and says its letter) and V (its own browser profile)"

call "presence" GET "/rooms/$room/presence"
SA=$(session_of "$USER_A") SB=$(session_of "$USER_B") SV=$(session_of "$USER_V")
BODY=""
echo "== sessions: A=$SA B=$SB V=$SV"

echo "== Q47c/Q47d: the viewer token receives A only"
observe Q47c "V sees AND hears A, and neither sees NOR hears B"
observe Q47d-mint "in V's chrome://webrtc-internals, inbound-rtp shows growing bytesReceived for ONE video and ONE audio track only"

echo "== Q47e: an update naming a session that is not live"
call "Q47e update, unknown session" POST "/rooms/$room/update-permissions" perm_body "probe-no-such-session" "$(by false true)"

echo "== Q47a: keyed by V's USER id (negative control)"
call "Q47a update keyed by user id" POST "/rooms/$room/update-permissions" perm_body "$USER_V" "$(by false true)"
observe Q47a-user-key "NOTHING changed for V: still A only"
echo "== Q47a: keyed by V's SESSION id: A off, B on"
call "Q47a update keyed by session id" POST "/rooms/$room/update-permissions" perm_body "$SV" "$(by false true)"
observe Q47a-session-key "WITHOUT reconnecting, V now sees and hears B, and no longer A"
observe Q47d-update "in V's webrtc-internals, A's inbound tracks stopped growing (only B's grow)"

echo "== Q47b: an update that names A only (B, true before, left out)"
call "Q47b update, A only" POST "/rooms/$room/update-permissions" perm_body "$SV" "$(by true null)"
observe Q47b "V STILL receives B (y = the update MERGES; n = it REPLACES)"
echo "== restore: explicit false for B"
call "Q47b update, A true B false" POST "/rooms/$room/update-permissions" perm_body "$SV" "$(by true false)"
observe Q47b-explicit "V receives A and NOT B"
echo "== Q47e-mixed: one update naming live V AND a departed session"
call "Q47e-mixed update, V plus unknown session" POST "/rooms/$room/update-permissions" perm_body_mixed "$SV" "probe-no-such-session" "$(by false true)"
observe Q47e-mixed "V now receives B and NOT A (y = Daily applies the live entry; n = the whole update was refused: note the HTTP status above)"
call "Q47e-mixed restore" POST "/rooms/$room/update-permissions" perm_body "$SV" "$(by true false)"

echo "== 48a: send revocation (RevokeSend's exact body); V receives A only again"
pause "In A's window open chrome://webrtc-internals in a new tab and check outbound-rtp bytesSent grows for one video and one audio track"
echo "== Q48a-c: a revoke naming a session that is not live"
call "Q48a-c revoke, unknown session" POST "/rooms/$room/update-permissions" revoke_body "probe-no-such-session"
echo "== Q48a-a/b: revoke A"
call "Q48a revoke A" POST "/rooms/$room/update-permissions" revoke_body "$SA"
observe Q48a-b-stop "WITHOUT reconnecting, V no longer sees NOR hears A"
observe Q48a-b-rtp "in A's webrtc-internals, outbound-rtp bytesSent stopped growing for video AND audio"
observe Q48a-a-merge "A STILL sees and hears B (y = the canSend-only entry MERGED; n = it REPLACED and dropped receive)"
pause "In A's window turn the camera OFF and ON again, and the microphone OFF and ON again (if the controls are missing or refuse, note that next to the EVIDENCE line)"
observe Q48a-b-client "V STILL neither sees nor hears A, and A's outbound bytesSent stays flat"
call "Q48a-d presence after revoke" GET "/rooms/$room/presence"
listed Q48a-d "$SA"
BODY=""
observe Q48a-d-window "A's window is still in the call (not ejected, no error page)"
echo "== Q48a-c-mixed: one revoke naming live B AND a departed session"
call "Q48a-c-mixed revoke, B plus unknown session" POST "/rooms/$room/update-permissions" revoke_body "$SB" "probe-no-such-session"
observe Q48a-c-mixed "B's media stopped (A no longer sees NOR hears B; if Q48a-a-merge was n, judge by B's own chrome://webrtc-internals outbound-rtp bytesSent going flat instead) (y = Daily applies the live entry; n = the whole batch was refused: note the HTTP status above)"
echo "== done: copy every EVIDENCE line and the Q47e/Q48a-c HTTP lines into testdata/README.md items 48 and 48a"
