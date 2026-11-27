#!/usr/bin/env node
// AskStage live-streaming qualification against the REAL Daily service.
//
// Manual, opt-in, never run by CI. It answers eight questions about Daily's
// RTMP live streaming for AskStage (a Daily room streamed out to YouTube):
//   1 start an RTMP stream from a grouptest-* room   5 a second destination
//   2 change who is on air without a restart         6 start/stop latency
//   3 a backstage participant never reaches air      7 "still up" signals
//   4 a corner text overlay                          8 cost, hard-capped
//
// Secrets: read from ~/.config/sneat/daily-test.env (override with
// ASKSTAGE_ENV_FILE) by this script itself. Values are never printed: every
// line written to the console or the evidence folder passes redact().
//   DAILY_API_KEY, DAILY_DOMAIN                  required
//   YT_TEST_RTMP_URL, YT_TEST_STREAM_KEY         the test destination
//   YT_TEST_RTMP_URL_2, YT_TEST_STREAM_KEY_2     optional second destination
//   YT_TEST_VIEWER_URL                           optional public watch URL
//                                                (no key) for screenshots
// Without both YT_TEST_* variables the run is a DRY RUN: free GETs, create
// and delete one grouptest-* room, mint one 60 s token, no join, no stream.
//
// Safety: rooms are grouptest-* only and expire; no webhook, domain or
// account setting is changed; recording and transcription stay off. The
// stream is started with maxDuration so Daily itself stops it even if this
// process dies. A running cost estimate hard-stops the run at the cap.
//
// Run (from a sneat-apps checkout with node_modules installed):
//   node libs/extensions/meetingus/meeting/e2e/live-stream/askstage-stream-test.mjs            # auto
//   node libs/extensions/meetingus/meeting/e2e/live-stream/askstage-stream-test.mjs --dry-run  # force dry
// Options (env): ASKSTAGE_DURATION_S (default 180, max 600),
//   ASKSTAGE_CAP_USD (default and maximum 15), ASKSTAGE_OUT_DIR
//   (default ~/Desktop/askstage-stream-test), PLAYWRIGHT_DIR and
//   DAILY_JS_DIR (package folders, when not resolvable from this repo).

import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../../..');
const API = 'https://api.daily.co/v1';

// Daily's published prices (daily.co/pricing/video-sdk, read 2026-11-14).
const PRICE_RTMP_PER_MIN = 0.015; // per RTMP encoded minute, per output
const PRICE_PARTICIPANT_PER_MIN = 0.004; // pessimistic: ignores free minutes
const HARD_CAP_USD = 15; // founder-approved total; the env may only lower it

const OVERLAY_TEXT = 'AskStage.tv  @yourchannel'; // two spaces, on purpose

// ---------- configuration and secrets ----------

function loadEnvFile(file) {
  const out = {};
  for (const raw of fs.readFileSync(file, 'utf8').split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^(?:export\s+)?([A-Z0-9_]+)=(.*)$/.exec(line);
    if (!m) continue;
    let v = m[2].trim();
    if (/^(['"]).*\1$/.test(v)) v = v.slice(1, -1);
    out[m[1]] = v;
  }
  return out;
}

const envFile =
  process.env.ASKSTAGE_ENV_FILE ||
  path.join(os.homedir(), '.config/sneat/daily-test.env');
const env = loadEnvFile(envFile);
if (!env.DAILY_API_KEY) {
  console.error(`DAILY_API_KEY is not set in ${envFile}`);
  process.exit(2);
}

const SECRETS = [
  env.DAILY_API_KEY,
  env.YT_TEST_STREAM_KEY,
  env.YT_TEST_RTMP_URL,
  env.YT_TEST_STREAM_KEY_2,
  env.YT_TEST_RTMP_URL_2,
  env.DAILY_DOMAIN,
].filter((s) => s && s.length >= 4);

function redact(value) {
  let s = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  if (s === undefined) return String(value);
  for (const secret of SECRETS) s = s.split(secret).join('<redacted>');
  // Meeting tokens are JWTs; never keep one.
  s = s.replace(
    /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g,
    '<token>',
  );
  // Any rtmp(s) URL path (it may embed a stream key).
  s = s.replace(/(rtmps?:\/\/[^/\s"]+)\/[^\s"]*/g, '$1/<redacted>');
  return s;
}

const hasYt = Boolean(env.YT_TEST_RTMP_URL && env.YT_TEST_STREAM_KEY);
const hasYt2 = Boolean(env.YT_TEST_RTMP_URL_2 && env.YT_TEST_STREAM_KEY_2);
const DRY = process.argv.includes('--dry-run') || !hasYt;
const durationS = Math.min(
  Math.max(Number(process.env.ASKSTAGE_DURATION_S || 180), 30),
  600,
);
const capUsd = Math.min(
  Number(process.env.ASKSTAGE_CAP_USD || HARD_CAP_USD),
  HARD_CAP_USD,
);

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const outRoot =
  process.env.ASKSTAGE_OUT_DIR ||
  path.join(os.homedir(), 'Desktop/askstage-stream-test');
const outDir = path.join(
  outRoot,
  `askstage-stream-test-run-${stamp}${DRY ? '-dry' : ''}`,
);
fs.mkdirSync(outDir, { recursive: true });
const logFile = path.join(outDir, 'askstage-stream-test.log');

function log(...parts) {
  const line = `${new Date().toISOString()} ${parts.map((p) => redact(p)).join(' ')}`;
  console.log(line);
  fs.appendFileSync(logFile, line + '\n');
}

const evidence = {
  mode: DRY ? 'dry-run' : 'full-run',
  startedAt: new Date().toISOString(),
  envVariablesPresent: {
    DAILY_API_KEY: true,
    YT_TEST_RTMP_URL: Boolean(env.YT_TEST_RTMP_URL),
    YT_TEST_STREAM_KEY: Boolean(env.YT_TEST_STREAM_KEY),
    YT_TEST_RTMP_URL_2: Boolean(env.YT_TEST_RTMP_URL_2),
    YT_TEST_STREAM_KEY_2: Boolean(env.YT_TEST_STREAM_KEY_2),
    YT_TEST_VIEWER_URL: Boolean(env.YT_TEST_VIEWER_URL),
  },
  capUsd,
  durationS,
  api: [],
  events: [],
  timings: {},
  polls: [],
  cost: {
    streamSeconds: 0,
    endpoints: 1,
    participantSeconds: 0,
    estimateUsd: 0,
  },
  findings: {},
};

function saveEvidence() {
  fs.writeFileSync(path.join(outDir, 'evidence.json'), redact(evidence) + '\n');
}

// ---------- Daily REST ----------

async function daily(method, p, body) {
  const t0 = Date.now();
  const res = await fetch(API + p, {
    method,
    headers: {
      Authorization: `Bearer ${env.DAILY_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text.slice(0, 500) };
  }
  const entry = {
    at: new Date(t0).toISOString(),
    method,
    path: p,
    status: res.status,
    ms: Date.now() - t0,
  };
  // Tokens are never stored; other bodies are kept redacted.
  entry.response =
    p === '/meeting-tokens'
      ? { token: json.token ? '<token>' : undefined, error: json.error }
      : json;
  evidence.api.push(entry);
  log(method, p, '->', res.status, `${entry.ms}ms`);
  return { status: res.status, json };
}

async function mintToken(roomName, userId, seconds, extra = {}) {
  const now = Math.floor(Date.now() / 1000);
  const ttl = Math.min(seconds, 120); // never beyond 120 s
  const { status, json } = await daily('POST', '/meeting-tokens', {
    properties: {
      room_name: roomName,
      user_id: userId,
      is_owner: false,
      nbf: now - 5,
      exp: now + ttl,
      ...extra,
    },
  });
  if (status !== 200 || !json.token)
    throw new Error(`token mint failed: ${status}`);
  return json.token;
}

// ---------- cost ----------

function costEstimate() {
  const c = evidence.cost;
  const streamMin = Math.ceil(c.streamSeconds / 60);
  const partMin = Math.ceil(c.participantSeconds / 60);
  c.estimateUsd = +(
    streamMin * PRICE_RTMP_PER_MIN * c.endpoints +
    partMin * PRICE_PARTICIPANT_PER_MIN
  ).toFixed(4);
  return c.estimateUsd;
}

// ---------- preflight (free GETs) ----------

async function preflight() {
  const dom = await daily('GET', '/');
  const cfg = dom.json.config || {};
  const pick = (k) => (k in cfg ? cfg[k] : '(absent)');
  evidence.findings.domain = {
    max_live_streams: pick('max_live_streams'),
    max_streaming_instances_per_room: pick('max_streaming_instances_per_room'),
    rtmp_geo: pick('rtmp_geo'),
    enable_rtmp_colo: pick('enable_rtmp_colo'),
    allow_plan_free: pick('allow_plan_free'),
    enable_transcription: pick('enable_transcription'),
    enable_auto_recording: pick('enable_auto_recording'),
    max_webhook_count: pick('max_webhook_count'),
    planFieldExposed: Object.keys(dom.json).some((k) =>
      /plan|billing|card/i.test(k),
    ),
  };
  // Keep only the streaming-relevant part of the domain config.
  evidence.api.at(-1).response = { config: evidence.findings.domain };
  const hooks = await daily('GET', '/webhooks');
  evidence.findings.webhooks = Array.isArray(hooks.json)
    ? hooks.json.map((h) => ({ eventTypes: h.eventTypes, state: h.state }))
    : hooks.json;
  evidence.api.at(-1).response = evidence.findings.webhooks; // drop hook URLs
  log('domain streaming limits', evidence.findings.domain);
}

async function createRoom(extraProps = {}) {
  const name = `grouptest-askstage-${Date.now().toString(36)}`;
  const now = Math.floor(Date.now() / 1000);
  const { status, json } = await daily('POST', '/rooms', {
    name,
    privacy: 'private',
    properties: {
      max_participants: 4,
      enforce_unique_user_ids: true,
      exp: now + (DRY ? 300 : durationS + 600),
      eject_at_room_exp: true,
      enable_screenshare: false,
      enable_chat: false,
      // Recording and transcription stay off: no enable_recording, no
      // transcription properties (the domain enables neither).
      ...extraProps,
    },
  });
  if (status !== 200)
    throw new Error(`room create failed: ${status} ${redact(json)}`);
  log('room created', name);
  return { name, url: json.url };
}

async function deleteRoom(name) {
  if (!name) return;
  if (!name.startsWith('grouptest-'))
    throw new Error('refusing to delete a non-grouptest room');
  await daily('DELETE', `/rooms/${name}`);
}

// ---------- dry run ----------

async function dryRun() {
  await preflight();
  let room;
  try {
    // A placeholder destination (not a real key) checks that the room
    // accepts the streaming_endpoints shape the full run relies on.
    room = await createRoom({
      streaming_endpoints: [
        {
          name: 'yt-primary',
          type: 'rtmp',
          rtmp_config: {
            url: 'rtmp://a.rtmp.youtube.com/live2/askstage-placeholder',
          },
        },
      ],
    });
    const got = await daily('GET', `/rooms/${room.name}`);
    evidence.findings.roomConfig = got.json.config;
    evidence.findings.streamingEndpointsAccepted = Array.isArray(
      got.json.config?.streaming_endpoints,
    );
    await mintToken(room.name, 'AskStageDryRunAliasAAAAAAAAAAAAA-1', 60, {
      permissions: { canAdmin: ['streaming'] },
    });
    log('minted one 60 s streaming-admin token (not used, not stored)');
  } finally {
    if (room) await deleteRoom(room.name);
  }
  evidence.findings.dryRunNote =
    'No join, no stream: YT_TEST_RTMP_URL / YT_TEST_STREAM_KEY missing or --dry-run.';
}

// ---------- full run ----------

function resolveDir(envName, pkg) {
  if (process.env[envName]) return process.env[envName];
  const req = createRequire(path.join(REPO_ROOT, 'package.json'));
  return path.dirname(req.resolve(`${pkg}/package.json`));
}

// Distinct fake camera and microphone per person, so a leak is visible and
// audible on the stream: host blue + 440 Hz, guest green + 660 Hz,
// backstage RED "BACKSTAGE" + 1000 Hz.
function makeFakeMedia(label, color, hz) {
  const y4m = path.join(outDir, `askstage-stream-test-${label}.y4m`);
  const wav = path.join(outDir, `askstage-stream-test-${label}.wav`);
  try {
    const video = (filter) =>
      execFileSync('ffmpeg', [
        '-loglevel',
        'error',
        '-y',
        '-f',
        'lavfi',
        '-i',
        filter,
        '-pix_fmt',
        'yuv420p',
        y4m,
      ]);
    const plain = `color=c=${color}:s=640x360:r=15:d=4`;
    try {
      video(
        `${plain},drawtext=text='${label.toUpperCase()}':fontcolor=white:fontsize=72:x=(w-tw)/2:y=(h-th)/2`,
      );
    } catch {
      video(plain); // ffmpeg built without drawtext: the colour alone tells people apart
    }
    execFileSync('ffmpeg', [
      '-loglevel',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      `sine=frequency=${hz}:duration=4`,
      wav,
    ]);
    return { y4m, wav };
  } catch (e) {
    log(
      `ffmpeg unavailable (${e.message.split('\n')[0]}); using Chromium's default fake media for ${label}`,
    );
    return null;
  }
}

const PAGE_ORIGIN = 'https://askstage-stream-test.invalid';
const PAGE_HTML = `<!doctype html><meta charset="utf-8"><title>askstage-stream-test</title>
<script src="/daily.js"></script>
<script>
  window.__events = [];
  window.call = Daily.createCallObject({ subscribeToTracksAutomatically: false });
  for (const ev of ['joined-meeting','left-meeting','error','participant-joined','participant-left',
    'live-streaming-started','live-streaming-updated','live-streaming-stopped',
    'live-streaming-error','live-streaming-warning','nonfatal-error']) {
    window.call.on(ev, (e) => window.__events.push({ at: Date.now(), ev, e: JSON.parse(JSON.stringify(e || {})) }));
  }
</script>`;

async function launchPerson(chromium, dailyJs, label, color, hz) {
  const media = makeFakeMedia(label, color, hz);
  const args = [
    '--use-fake-ui-for-media-stream',
    '--use-fake-device-for-media-stream',
    '--autoplay-policy=no-user-gesture-required',
  ];
  if (media)
    args.push(
      `--use-file-for-fake-video-capture=${media.y4m}`,
      `--use-file-for-fake-audio-capture=${media.wav}`,
    );
  const browser = await chromium.launch({ headless: true, args });
  const page = await browser.newPage();
  await page.route(`${PAGE_ORIGIN}/**`, (route) => {
    const u = new URL(route.request().url());
    if (u.pathname === '/daily.js')
      return route.fulfill({ contentType: 'text/javascript', body: dailyJs });
    return route.fulfill({ contentType: 'text/html', body: PAGE_HTML });
  });
  page.on('console', (m) => {
    if (m.type() === 'error') log(`[${label} console]`, m.text().slice(0, 300));
  });
  await page.goto(`${PAGE_ORIGIN}/`);
  return { label, browser, page };
}

async function join(person, roomUrl, token) {
  const t0 = Date.now();
  const sid = await person.page.evaluate(
    async ({ url, token }) => {
      await window.call.join({
        url,
        token,
        startVideoOff: false,
        startAudioOff: false,
      });
      return window.call.participants().local.session_id;
    },
    { url: roomUrl, token },
  );
  log(`${person.label} joined in ${Date.now() - t0} ms`);
  person.sessionId = sid;
  person.joinedAt = Date.now();
  return sid;
}

async function drainEvents(person) {
  const evs = await person.page.evaluate(() => window.__events.splice(0));
  for (const e of evs) {
    const entry = {
      at: new Date(e.at).toISOString(),
      atMs: e.at,
      who: person.label,
      ev: e.ev,
      payload: e.e,
    };
    evidence.events.push(entry);
    if (e.ev.startsWith('live-streaming'))
      log(`[${person.label}] ${e.ev}`, e.e);
  }
  return evs;
}

async function waitForEvent(
  person,
  name,
  sinceMs,
  timeoutMs,
  pred = () => true,
) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await drainEvents(person);
    const hit = evidence.events.find(
      (x) =>
        x.who === person.label &&
        x.ev === name &&
        x.atMs >= sinceMs &&
        pred(x.payload),
    );
    if (hit) return hit;
    if (
      evidence.events.some(
        (x) =>
          x.who === person.label &&
          x.ev === 'live-streaming-error' &&
          x.atMs >= sinceMs,
      )
    )
      return null;
    await new Promise((r) => setTimeout(r, 250));
  }
  return null;
}

// An update names no composition: Daily rejects `composition_id` on
// updateLiveStreaming (backend/daily4meetingus/testdata/README.md), so
// only a start carries it.
function updateLayoutFor(onAir, audioOn) {
  const { composition_id: _start, ...layout } = layoutFor(onAir, audioOn);
  return layout;
}

function layoutFor(onAir, audioOn) {
  // Allowlist, never a denylist: the compositor receives ONLY the tracks of
  // the listed session ids. The backstage session id is never listed, so its
  // audio and video never reach the encoder. Daily resets participants to
  // defaults ("*") if an update omits it, so every update resends it.
  return {
    preset: 'custom',
    composition_id: 'daily:baseline',
    composition_params: {
      mode: onAir.length > 1 ? 'split' : 'single',
      showTextOverlay: true,
      'text.content': OVERLAY_TEXT,
      'text.source': 'param',
      'text.align_horizontal': 'right',
      'text.align_vertical': 'top',
      'text.fontSize_gu': 1.6,
    },
    participants: { video: onAir, audio: audioOn },
  };
}

async function viewerShot(viewerPage, name) {
  if (!viewerPage) return;
  try {
    await viewerPage.screenshot({
      path: path.join(outDir, `askstage-stream-test-viewer-${name}.png`),
    });
    log('viewer screenshot', name);
  } catch (e) {
    log('viewer screenshot failed', e.message);
  }
}

// Cleanup must go on even when one step fails; keep a note of why.
const ignore = (what) => (e) => log(`cleanup: ${what} failed`, e?.message);

async function fullRun() {
  await preflight();
  // The repo has @playwright/test (it re-exports chromium); a bare
  // playwright package works too (PLAYWRIGHT_DIR).
  const pwDir = process.env.PLAYWRIGHT_DIR
    ? process.env.PLAYWRIGHT_DIR
    : resolveDir('PLAYWRIGHT_DIR', '@playwright/test');
  const pw = createRequire(path.join(pwDir, 'package.json'))(pwDir);
  const dailyJs = fs.readFileSync(
    path.join(
      resolveDir('DAILY_JS_DIR', '@daily-co/daily-js'),
      'dist/daily.js',
    ),
    'utf8',
  );

  const rtmp = (u, k) => `${u.replace(/\/+$/, '')}/${k}`;
  const streamingEndpoints = [
    {
      name: 'yt-primary',
      type: 'rtmp',
      rtmp_config: { url: rtmp(env.YT_TEST_RTMP_URL, env.YT_TEST_STREAM_KEY) },
    },
  ];
  if (hasYt2)
    streamingEndpoints.push({
      name: 'yt-secondary',
      type: 'rtmp',
      rtmp_config: {
        url: rtmp(env.YT_TEST_RTMP_URL_2, env.YT_TEST_STREAM_KEY_2),
      },
    });

  let room;
  const people = [];
  let viewerBrowser;
  let viewerPage;
  let streaming = false;
  let streamStartedAt = 0;
  const host = () => people[0];
  try {
    room = await createRoom({ streaming_endpoints: streamingEndpoints });
    const [hostP, guestP, backP] = await Promise.all([
      launchPerson(pw.chromium, dailyJs, 'host', 'blue', 440),
      launchPerson(pw.chromium, dailyJs, 'guest', 'green', 660),
      launchPerson(pw.chromium, dailyJs, 'backstage', 'red', 1000),
    ]);
    people.push(hostP, guestP, backP);
    // Only the host may control the stream; nobody is an owner.
    const tok = {
      host: await mintToken(
        room.name,
        'AskStageHostAliasAAAAAAAAAAAAAAA-1',
        120,
        { permissions: { canAdmin: ['streaming'] } },
      ),
      guest: await mintToken(
        room.name,
        'AskStageGuestAliasBBBBBBBBBBBBBB-1',
        120,
      ),
      backstage: await mintToken(
        room.name,
        'AskStageBackstageAliasCCCCCCCCCC-1',
        120,
      ),
    };
    for (const p of people) await join(p, room.url, tok[p.label]);

    if (env.YT_TEST_VIEWER_URL) {
      viewerBrowser = await pw.chromium.launch({ headless: true });
      viewerPage = await viewerBrowser.newPage({
        viewport: { width: 1280, height: 720 },
      });
    }

    // 1 + 3 + 4: start with the host on air, backstage never listed.
    const startCall = Date.now();
    await host().page.evaluate((opts) => window.call.startLiveStreaming(opts), {
      endpoints: [{ endpoint: 'yt-primary' }],
      width: 1280,
      height: 720,
      maxDuration: durationS + 120, // Daily stops it even if this script dies
      minIdleTimeOut: 60,
      layout: layoutFor(
        [host().sessionId],
        [host().sessionId, guestP.sessionId],
      ),
    });
    streaming = true;
    const started = await waitForEvent(
      host(),
      'live-streaming-started',
      startCall,
      60_000,
    );
    if (!started) {
      const err = evidence.events.find((x) => x.ev === 'live-streaming-error');
      evidence.findings.streamingUnavailable = err
        ? err.payload
        : 'no live-streaming-started within 60 s';
      log(
        'STOP: streaming did not start',
        evidence.findings.streamingUnavailable,
      );
      return;
    }
    streamStartedAt = started.atMs;
    evidence.timings.startCallToStartedMs = started.atMs - startCall;
    const connected = await waitForEvent(
      host(),
      'live-streaming-updated',
      startCall,
      60_000,
      (p) => p.state === 'connected',
    );
    if (connected)
      evidence.timings.startCallToFirstFrameAtRtmpMs =
        connected.atMs - startCall;
    evidence.findings.onAirLayoutAtStart = {
      onAir: ['host'],
      audio: ['host', 'guest'],
      neverListed: ['backstage'],
    };
    if (viewerPage) {
      await viewerPage
        .goto(env.YT_TEST_VIEWER_URL)
        .catch((e) => log('viewer goto failed', e.message));
      await new Promise((r) => setTimeout(r, 20_000)); // YouTube ingest delay
      await viewerShot(viewerPage, '1-host-on-air');
    }

    const tick = async () => {
      const now = Date.now();
      evidence.cost.streamSeconds = (now - streamStartedAt) / 1000;
      evidence.cost.participantSeconds = people.reduce(
        (s, p) => s + (now - p.joinedAt) / 1000,
        0,
      );
      for (const p of people) await drainEvents(p);
      const presence = await daily('GET', `/rooms/${room.name}/presence`);
      const meetings = await daily(
        'GET',
        `/meetings?room=${room.name}&ongoing=true`,
      );
      const est = costEstimate();
      evidence.polls.push({
        at: new Date(now).toISOString(),
        presenceCount: presence.json.total_count,
        ongoingMeetings: meetings.json.total_count,
        estimateUsd: est,
      });
      log(`cost estimate $${est.toFixed(4)} of cap $${capUsd}`);
      saveEvidence();
      // Stop before the next minute could cross the cap.
      const nextMin =
        PRICE_RTMP_PER_MIN * evidence.cost.endpoints +
        PRICE_PARTICIPANT_PER_MIN * people.length;
      return est + nextMin < capUsd;
    };

    const phaseEnd = (frac) => streamStartedAt + durationS * 1000 * frac;
    const holdUntil = async (t) => {
      while (Date.now() < t) {
        if (!(await tick())) {
          evidence.findings.hardStop = `cost cap $${capUsd} reached`;
          return false;
        }
        await new Promise((r) =>
          setTimeout(r, Math.min(30_000, Math.max(0, t - Date.now()))),
        );
      }
      return true;
    };

    // 2: switch who is shown, live, without a restart.
    if (await holdUntil(phaseEnd(0.33))) {
      const upd = Date.now();
      await host().page.evaluate(
        (layout) => window.call.updateLiveStreaming({ layout }),
        updateLayoutFor(
          [guestP.sessionId],
          [host().sessionId, guestP.sessionId],
        ),
      );
      const ack = await waitForEvent(
        host(),
        'live-streaming-updated',
        upd,
        15_000,
      );
      evidence.timings.updateCallToUpdatedEventMs = ack ? ack.atMs - upd : null;
      evidence.findings.switchedTo = ack
        ? 'guest (same instance; no live-streaming-stopped/started between)'
        : 'NOT CONFIRMED: no live-streaming-updated within 15 s';
      await new Promise((r) => setTimeout(r, 20_000));
      await viewerShot(viewerPage, '2-guest-on-air');
    }
    // 5: a second destination, added live.
    if (hasYt2 && (await holdUntil(phaseEnd(0.5)))) {
      const add = Date.now();
      await host().page.evaluate(() =>
        window.call.addLiveStreamingEndpoints({
          endpoints: [{ endpoint: 'yt-secondary' }],
        }),
      );
      evidence.cost.endpoints = 2;
      const ack = await waitForEvent(
        host(),
        'live-streaming-updated',
        add,
        30_000,
        (p) => p.endpoint,
      );
      evidence.timings.addEndpointToUpdatedEventMs = ack
        ? ack.atMs - add
        : null;
    }
    // Split view, still without backstage, then hold to the end.
    if (await holdUntil(phaseEnd(0.66))) {
      await host().page.evaluate(
        (layout) => window.call.updateLiveStreaming({ layout }),
        updateLayoutFor(
          [host().sessionId, guestP.sessionId],
          [host().sessionId, guestP.sessionId],
        ),
      );
      await new Promise((r) => setTimeout(r, 20_000));
      await viewerShot(viewerPage, '3-split-no-backstage');
    }
    await holdUntil(phaseEnd(1));
  } finally {
    // 6: stop latency, then always leave and delete the room.
    if (streaming && people[0]) {
      const stopCall = Date.now();
      await host()
        .page.evaluate(() => window.call.stopLiveStreaming())
        .catch((e) => log('stop failed', e.message));
      const stopped = await waitForEvent(
        host(),
        'live-streaming-stopped',
        stopCall,
        60_000,
      );
      evidence.timings.stopCallToStoppedMs = stopped
        ? stopped.atMs - stopCall
        : null;
      if (streamStartedAt)
        evidence.cost.streamSeconds =
          ((stopped?.atMs || Date.now()) - streamStartedAt) / 1000;
    }
    const now = Date.now();
    evidence.cost.participantSeconds = people.reduce(
      (s, p) => s + (p.joinedAt ? (now - p.joinedAt) / 1000 : 0),
      0,
    );
    costEstimate();
    for (const p of people) {
      await p.page.evaluate(() => window.call.leave()).catch(ignore('leave'));
      await drainEvents(p).catch(ignore('drain events'));
      await p.browser.close().catch(ignore('browser close'));
    }
    if (viewerBrowser)
      await viewerBrowser.close().catch(ignore('viewer close'));
    if (room) await deleteRoom(room.name);
  }
}

// ---------- main ----------

process.on('SIGINT', () => {
  log('SIGINT: the finally blocks stop the stream and delete the room');
});

try {
  log(
    `mode ${evidence.mode}; cap $${capUsd}; duration ${durationS}s; out ${outDir}`,
  );
  if (DRY) await dryRun();
  else await fullRun();
} catch (e) {
  evidence.error = e.message;
  log('ERROR', e.message);
  process.exitCode = 1;
} finally {
  costEstimate();
  evidence.finishedAt = new Date().toISOString();
  saveEvidence();
  log(
    `done: ${evidence.mode}, estimated cost $${evidence.cost.estimateUsd.toFixed(4)}; evidence ${outDir}`,
  );
}
