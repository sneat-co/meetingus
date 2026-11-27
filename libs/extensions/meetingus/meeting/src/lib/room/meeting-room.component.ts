import {
  booleanAttribute,
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  LOCALE_ID,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import {
  IMeetingFailure,
  MEETING_MEDIA_ADAPTER,
  MEETING_MEDIA_ADAPTER_FACTORY,
  MeetingConnectionState,
  MeetingDeviceKind,
  MeetingEndingExplanation,
  MeetingLeftCause,
  MeetingMediaAdapter,
  MeetingMediaFailureReason,
} from './meeting-media-adapter';
import {
  IMeetingAction,
  IMeetingRecording,
  IMeetingRoomDelight,
  IMeetingRoomLabels,
  IMeetingStatusInput,
  meetingActions,
  MEETING_CONTROL_LABEL_BUDGET,
  meetingControlLabelProblems,
  meetingFailureText,
  meetingNamesLine,
  meetingPeople,
  meetingRecordingText,
  meetingStatus,
  MEETING_ROOM_LABELS_EN,
  minutesUntilOpen,
  resolveMeetingLabels,
} from './meeting-room-view';
import {
  IMeetingRoomButton,
  MeetingRoomActionsComponent,
} from './meeting-room-actions.component';
import { MeetingRoomBadgesComponent } from './meeting-room-badges.component';
import { MeetingRoomControlsComponent } from './meeting-room-controls.component';
import { MeetingRoomPeopleComponent } from './meeting-room-people.component';
import { MeetingRoomRosterComponent } from './meeting-room-roster.component';
import { MeetingSpinnerComponent } from './meeting-spinner.component';
import { MeetingRoomConsentSlotComponent } from './meeting-room-consent-slot.component';
import { watchRoomMotion } from './meeting-room-motion';
import { MeetingRoomCameraNoticeComponent } from './meeting-room-camera-notice.component';
import { MeetingRoomCheckComponent } from './meeting-room-check.component';

let nextId = 0;

/**
 * The person gave up before getting in: `entry` pressed Cancel while the
 * entry was being asked for; `joining` pressed Exit while the call was
 * connecting.
 */
export interface IMeetingCancel {
  readonly stage: 'entry' | 'joining';
}

declare const ngDevMode: boolean | object | undefined;

/**
 * How a joined call ended: `user` pressed Exit, `failed` lost the
 * connection for good, or a `MeetingLeftCause` (`ended`, `removed`,
 * `displaced`, `ended-for-you`), after the host's `explainEnding` answered.
 */
export interface IMeetingExit {
  readonly cause: 'user' | 'failed' | MeetingLeftCause;
}

/** How long the room waits for `explainEnding` before it says what it knows. */
export const MEETING_EXPLAIN_ENDING_TIMEOUT_MS = 4000;

/**
 * How long the room keeps bringing a person back by itself after the
 * network took a joined call (`rejoinWithinMs`): 3 min. Long enough for a
 * Wi-Fi drop, a lift or a tunnel, and above the entry's own bounds (the
 * server's device check frees a departed slot within about 45 s); past it,
 * the person has most likely walked away and the offline ending offers
 * Rejoin.
 */
export const MEETING_REJOIN_WITHIN_MS = 180000;

/**
 * How long a join the person pressed for (Start, Join, Try again, Rejoin)
 * may stay "Joining…" (`joinTimeoutMs`): 45 s. A join on a quiet host takes
 * 1–3 s and a slow network a few more; past this the media layer is not
 * going to finish, so the room lets go of the half-open join and says so,
 * with Try again.
 */
export const MEETING_JOIN_TIMEOUT_MS = 45000;
/** How long "Joining…" shows before it adds that this takes longer than usual. */
export const MEETING_JOIN_SLOW_MS = 10000;

/** Waits between tries while online, ±20 %: the network is back but the way in is not. */
const REJOIN_BACKOFF_MS = [2000, 4000, 8000, 15000];
/** The heartbeat of an awake page while the call is alive (see `rejoin`). */
const ALIVE_BEAT_MS = 5000;
/**
 * A heartbeat older than this reads as a frozen page. Wide enough for
 * Chrome's intensive throttling of a hidden tab (timers about once a minute).
 */
const ALIVE_STALE_MS = 70000;

/** In-call failures that mean the network took the call, not that it ended. */
const LOST_TO_NETWORK: readonly MeetingMediaFailureReason[] = [
  'network',
  'offline',
  // Daily checks a token only at join, so in a call it is its own reconnect
  // being refused with the old one: a fresh entry is the cure.
  'entry-expired',
];

/** Failures of one try at coming back that a later try can get past. */
const TRANSIENT: readonly MeetingMediaFailureReason[] = [
  'network',
  'offline',
  'timeout',
];

const RECONNECTING: MeetingConnectionState = { status: 'reconnecting' };

/**
 * Video required: how long a camera that is on but sends nothing (starting
 * at entry, or interrupted) still counts as on.
 */
export const MEETING_CAMERA_ALLOWANCE_MS = 5000;
/** Video required: how long Turn camera on waits for a picture. */
export const MEETING_CAMERA_START_TIMEOUT_MS = 10000;
/** Video required: how long "You're in. Your microphone is off…" shows after a cut-off. */
export const MEETING_BACK_IN_CALL_MS = 8000;

/** What kind of call the host marks: decides who a video-required call cuts off. */
export type MeetingCallKind = 'group' | 'one-to-one';

/** What the host's entry call returns for the person who pressed Start or Join. */
export interface IMeetingRoomEntry {
  /** Short-lived; handed to the adapter and forgotten. */
  readonly credential: string;
  readonly roomUrl?: string;
  readonly roomRef?: string;
  /**
   * When the credential was issued (or received), if the host knows. Only
   * for diagnostics: the adapter may log the credential's age with a
   * refused join. `MeetingEntryFlow` sets it.
   */
  readonly issuedAt?: number | Date | string;
  /**
   * The admission decision's video-required value for this call, when the
   * server gives one: it wins over the page's `videoRequired` input. Left
   * out: the input applies.
   */
  readonly videoRequired?: boolean;
}

/** One try at bringing a lost call back, made by the room itself. */
interface IRejoinTry {
  readonly signal: AbortSignal;
  readonly mic: boolean;
  readonly camera: boolean;
}

function toEpochMs(t: number | Date | string | undefined): number | undefined {
  if (t === undefined) return undefined;
  const ms = typeof t === 'number' ? t : new Date(t).getTime();
  return Number.isFinite(ms) ? ms : undefined;
}

const KNOWN_REASONS: readonly MeetingMediaFailureReason[] = [
  'permission-denied-camera',
  'permission-denied-microphone',
  'no-camera',
  'no-microphone',
  'room-full',
  'room-closed',
  'entry-expired',
  'network',
  'offline',
  'timeout',
  'provider-unavailable',
  'authority-unavailable',
  'entry-refused',
  'other',
];

/** What a rejected entry call means: its own typed refusal, else "network" (or offline). */
function failureFromRejection(error: unknown): IMeetingFailure {
  const e = error as Partial<IMeetingFailure> | null;
  if (e && typeof e.reason === 'string') {
    // A reason this version does not know is `other`, with the host's words.
    return {
      reason: KNOWN_REASONS.includes(e.reason as MeetingMediaFailureReason)
        ? (e.reason as MeetingMediaFailureReason)
        : 'other',
      message: e.message || undefined,
      retryable: e.retryable,
      ...(e.backFirst === true ? { backFirst: true } : {}),
    };
  }
  const offline =
    typeof navigator !== 'undefined' && navigator.onLine === false;
  return { reason: offline ? 'offline' : 'network' };
}

const abortError = () => new Error('aborted');

function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal.aborted) return reject(abortError());
    signal.addEventListener('abort', () => reject(abortError()), {
      once: true,
    });
    promise.then(resolve, reject);
  });
}

/** Stands in until the factory's adapter exists (browser, after first render). */
const INERT: MeetingMediaAdapter = {
  connection: signal<MeetingConnectionState>({ status: 'idle' }),
  participants: signal([]),
  cameraOn: signal(false),
  micOn: signal(false),
  devices: signal({ cameras: [], microphones: [], speakers: [] }),
  join: () => Promise.reject(new Error('adapter not ready')),
  leave: () => Promise.resolve(),
  destroy: () => undefined,
  setCameraOn: () => undefined,
  setMicOn: () => undefined,
  selectDevice: () => undefined,
};

const IN_CALL = ['joining', 'joined', 'reconnecting'];
/** The actions that enter the call (they carry the video-required note). */
const ENTERS: readonly string[] = [
  'start',
  'join',
  'retry',
  'rejoin',
  'rejoin-here',
];
const NOT_IN_CALL = ['idle', 'left', 'failed'];

/**
 * The in-app video room. Before entry it is an invitation inside the stage
 * (who is here, one Start or Join button, an optional camera check); in the
 * call it is the stage, one row of Mute, Stop video, Settings and Exit, and
 * the people; after a failure it is a calm notice with the next action and a
 * way back.
 *
 * Provider-neutral: the call is carried by an adapter. Provide
 * `MEETING_MEDIA_ADAPTER_FACTORY` and the room creates and destroys its own
 * adapter per mount; an adapter given as `MEETING_MEDIA_ADAPTER` is only
 * left, never destroyed. The host decides who may enter (`requestEntry`
 * calls its authenticated endpoint; the credential never touches a signal,
 * a template, a URL, storage or a log) and what surrounds the room: side
 * content is projected and never remounts the media; `[roomPrejoin]` content
 * shows in the invitation.
 *
 * Colours come from `--sneat-meeting-room-*` custom properties, mapped by
 * `meeting-room-theme.css` (see the README); without it the room falls back
 * to the browser's system colours.
 */
@Component({
  selector: 'sneat-meeting-room',
  imports: [
    MeetingSpinnerComponent,
    MeetingRoomConsentSlotComponent,
    MeetingRoomActionsComponent,
    MeetingRoomBadgesComponent,
    MeetingRoomControlsComponent,
    MeetingRoomPeopleComponent,
    MeetingRoomRosterComponent,
    MeetingRoomCameraNoticeComponent,
    MeetingRoomCheckComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '[attr.data-state]': 'connection().status',
    '[attr.data-view]': 'view()',
    '[attr.lang]': 'text().lang',
    '[style.--smr-auto-offset]': "autoOffset() + 'px'",
    '[attr.data-cut-off]': "cutOffShown() ? '' : null",
    '[attr.data-fill]': "fillScreen() ? '' : null",
    '[attr.data-motion]': "effects().layoutTransition ? '' : null",
  },
  template: `
    <svg class="sprite" aria-hidden="true" focusable="false">
      <symbol id="smr-mic" viewBox="0 0 24 24">
        <path
          d="M12 14a3 3 0 0 0 3-3V6a3 3 0 0 0-6 0v5a3 3 0 0 0 3 3Zm5-3a5 5 0 0 1-10 0M12 16v4m-3 0h6"
        />
      </symbol>
      <symbol id="smr-mic-off" viewBox="0 0 24 24">
        <path
          d="M12 14a3 3 0 0 0 3-3V6a3 3 0 0 0-6 0v5a3 3 0 0 0 3 3Zm5-3a5 5 0 0 1-10 0M12 16v4m-3 0h6M4 4l16 16"
        />
      </symbol>
      <symbol id="smr-cam" viewBox="0 0 24 24">
        <path
          d="M3 7.5A1.5 1.5 0 0 1 4.5 6h9A1.5 1.5 0 0 1 15 7.5v9a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 3 16.5v-9ZM15 10l6-3v10l-6-3"
        />
      </symbol>
      <symbol id="smr-cam-off" viewBox="0 0 24 24">
        <path
          d="M3 7.5A1.5 1.5 0 0 1 4.5 6h9A1.5 1.5 0 0 1 15 7.5v9a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 3 16.5v-9ZM15 10l6-3v10l-6-3M4 4l16 16"
        />
      </symbol>
      <symbol id="smr-info" viewBox="0 0 24 24">
        <path d="M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Zm0-10v5m0-8v.01" />
      </symbol>
      <symbol id="smr-gear" viewBox="0 0 24 24">
        <path d="M4 7h10M18 7h2M4 17h2M10 17h10M16 4v6M8 14v6" />
      </symbol>
      <symbol id="smr-pin" viewBox="0 0 24 24">
        <path d="M9 4h6l-1 6 3 3H7l3-3-1-6Zm3 9v7" />
      </symbol>
      <symbol id="smr-leave" viewBox="0 0 24 24">
        <path d="M10 4H5v16h5M15 8l4 4-4 4M19 12H9" />
      </symbol>
      <symbol id="smr-close" viewBox="0 0 24 24">
        <path d="M6 6l12 12M18 6 6 18" />
      </symbol>
      <symbol id="smr-weak" viewBox="0 0 24 24">
        <path d="M5 19v-2m5 2v-5" />
        <path d="M15 19v-9m5 9V5" opacity=".35" />
      </symbol>
    </svg>

    <div class="room">
      <div class="main">
        <div class="stage">
          <div
            #media
            class="media"
            data-testid="room-media"
            [style.visibility]="cutOffShown() ? 'hidden' : null"
          ></div>
          <sneat-meeting-room-badges
            [recording]="recordingText()"
            [state]="recording()?.state"
            [test]="testLabel()"
            [pulse]="effects().recordingPulse"
            [action]="recordingAction()"
            (pressed)="recordingPressed.emit()"
          />
          @if (view() === 'invite') {
            <div class="overlay" data-testid="invite">
              @if (previewOn()) {
                <!-- With the setup check under it, the whole picture, no
                     taller than a third of the window (Join stays on the
                     screen): narrower rather than cropped. -->
                <div
                  class="preview"
                  [style.width]="checkShown() ? previewWidth : null"
                  [style.align-self]="checkShown() ? 'center' : null"
                >
                  <div #preview class="feed" data-testid="preview"></div>
                  @if (checkShown() && !checkMedia().camera) {
                    <!-- The camera stays on for the check only: dimmed, it
                         says the call starts without it. -->
                    <p
                      class="waiting"
                      style="background: rgb(0 0 0 / 0.62)"
                      data-testid="preview-off"
                    >
                      <svg
                        class="icon big"
                        aria-hidden="true"
                        focusable="false"
                      >
                        <use href="#smr-cam-off" />
                      </svg>
                    </p>
                  }
                  @if (previewPending()) {
                    <p class="waiting" data-testid="preview-waiting">
                      <sneat-meeting-spinner />
                      {{ text().waitingForCamera }}
                    </p>
                  }
                </div>
              } @else {
                <svg class="icon big" aria-hidden="true" focusable="false">
                  <use href="#smr-cam" />
                </svg>
              }
              @if (namesLine()) {
                <p class="names" data-testid="names">{{ namesShown() }}</p>
              }
              @if (showStatusLine()) {
                <p aria-hidden="true" data-testid="count">
                  {{ status().text }}
                </p>
              }
              @if (statusNote()) {
                <p class="note" aria-hidden="true">{{ statusNote() }}</p>
              }
              @if (previewProblem()) {
                <p
                  class="note"
                  aria-hidden="true"
                  data-testid="preview-problem"
                >
                  {{ previewProblem() }}
                </p>
              }
              @if (requiredNotice(); as n) {
                <p
                  class="required"
                  aria-hidden="true"
                  data-testid="video-required-line"
                >
                  {{ n.line }}
                </p>
                @if (n.detail) {
                  <p
                    class="note"
                    aria-hidden="true"
                    data-testid="video-required-detail"
                  >
                    {{ n.detail }}
                  </p>
                }
              }
              @if (checkShown()) {
                <sneat-meeting-room-check
                  [labels]="text()"
                  [open]="previewOn()"
                  [pictureShown]="previewOn() && !previewPending()"
                  [level]="micLevel()"
                  [levelSupported]="!!adapter().micLevel"
                  [mic]="checkMedia().mic"
                  [camera]="checkMedia().camera"
                  [devices]="devices()"
                  [busy]="requesting()"
                  [toggleLabel]="checkToggleLabel()"
                  [primary]="actions().primary?.kind === 'opens-later'"
                  [cameraOffNote]="cameraOffNote()"
                  (toggle)="togglePreview()"
                  (micChange)="choose({ mic: $event })"
                  (cameraChange)="choose({ camera: $event })"
                  (selectDevice)="selectDevice($event.kind, $event.id)"
                />
              }
              <sneat-meeting-room-actions
                [buttons]="buttons()"
                [hint]="actions().hint"
                (pressed)="run($event)"
              />
              <ng-content select="[roomPrejoin]" />
            </div>
          } @else if (connection().status === 'joining') {
            <div class="overlay" data-testid="joining">
              <sneat-meeting-spinner [big]="true" />
              <p aria-hidden="true">{{ text().joining }}</p>
              @if (joiningWho() && !cutOffShown()) {
                <p class="note" data-testid="joining-who">{{ joiningWho() }}</p>
              }
              <!-- Always there, unseen until the join is slow: nothing moves. -->
              <p
                class="note slow"
                aria-hidden="true"
                data-testid="joining-slow"
                [class.on]="joiningSlow()"
              >
                {{ slowWords() }}
              </p>
            </div>
          } @else if (rejoining()) {
            <!-- The network took the call: the room brings it back. -->
            <div class="overlay over-stage" data-testid="rejoining">
              <sneat-meeting-spinner [big]="true" />
              <p aria-hidden="true">{{ status().text }}</p>
            </div>
          }
          @if (cutOffScreen()) {
            <!-- Video required, camera off: nothing of the call shows. -->
            <sneat-meeting-room-camera-notice
              mode="cut-off"
              data-testid="cut-off"
              [message]="text().cutOffMessage"
              [hint]="cameraHint()"
              [buttons]="cameraButtons()"
              [problem]="cameraStartProblem()"
              (pressed)="run($event)"
            />
          } @else if (oneToOneShown()) {
            <!-- One-to-one, camera off: a notice that stays until it is on. -->
            <sneat-meeting-room-camera-notice
              mode="one-to-one"
              data-testid="one-to-one-notice"
              [message]="oneToOneText()"
              [buttons]="cameraButtons()"
              [problem]="cameraStartProblem()"
              (pressed)="run($event)"
            />
          }
          @if (rosterOpen() && view() === 'call' && !cutOffShown()) {
            <sneat-meeting-room-roster
              [id]="rosterId"
              [tiles]="people()"
              [label]="text().participants"
              [closeLabel]="text().close"
              [speakingRing]="effects().speakingRing"
              (pin)="pin($event)"
              (closed)="closeRoster($event)"
            />
          }
        </div>

        <div class="sr" role="status" aria-live="polite" data-testid="live">
          <span>{{ announcement() }}</span>
          <span>{{ recordingSpoken() }}</span>
          <span>{{ cutOffShown() ? '' : statusNote() }}</span>
          <span>{{ previewProblem() }}</span>
          <span>{{ previewPending() ? text().waitingForCamera : '' }}</span>
          <span>{{ requiredSpoken() }}</span>
          <span>{{ joiningSlow() ? slowWords() : '' }}</span>
        </div>
        <!-- The call clock: stays in view on a cut-off device. -->
        <ng-content select="[roomClock]" />

        @if (view() === 'call') {
          <!-- Always there, empty while joining (the stage says it), so
               the row below never moves when the call connects. -->
          <p
            class="line"
            aria-hidden="true"
            [attr.data-tone]="status().tone"
            data-testid="status"
          >
            @if (
              connection().status !== 'joining' &&
              !rejoining() &&
              !(cutOffShown() && connection().status === 'joined')
            ) {
              @if (status().tone === 'busy') {
                <sneat-meeting-spinner />
              } @else if (status().tone === 'problem') {
                <svg class="icon" aria-hidden="true" focusable="false">
                  <use href="#smr-weak" />
                </svg>
              }
              {{ status().text }}
            }
          </p>
          @if (statusNote() && !cutOffShown()) {
            <p class="note" aria-hidden="true">{{ statusNote() }}</p>
          }
          @if (backInCallShown()) {
            <p class="note" aria-hidden="true" data-testid="back-in-call">
              {{ text().backInCall }}
            </p>
          }
          <sneat-meeting-room-controls
            [labels]="text()"
            [peek]="effects().controlPeek"
            [micOn]="micOn()"
            [cameraOn]="cameraOn()"
            [devices]="devices()"
            [ownControls]="!!adapter().drawsOwnControls"
            [cutOff]="cutOffControls()"
            [viewOnly]="sendBlocked()"
            [exiting]="exiting()"
            (micToggle)="toggleMic()"
            (cameraToggle)="toggleCamera()"
            (exit)="exit()"
            (selectDevice)="selectDevice($event.kind, $event.id)"
          />
          @if (showRoster() && !cutOffShown()) {
            <sneat-meeting-room-people
              [tiles]="people()"
              [label]="text().participants"
              [moreLabel]="text().showEveryone(people().length)"
              [expanded]="rosterOpen()"
              [listId]="rosterId"
              [speakingRing]="effects().speakingRing"
              [animate]="effects().layoutTransition"
              (pin)="pin($event)"
              (showAll)="rosterOpen.set(!rosterOpen())"
            />
          }
        } @else if (view() === 'ended') {
          <div class="ended">
            <p
              class="notice"
              tabindex="-1"
              [attr.data-tone]="status().tone"
              data-testid="status"
            >
              @if (status().tone === 'problem') {
                <svg class="icon" aria-hidden="true" focusable="false">
                  <use href="#smr-info" />
                </svg>
              } @else if (status().tone === 'busy') {
                <sneat-meeting-spinner />
              }
              <span>{{ status().text }}</span>
            </p>
            @if (statusNote()) {
              <p class="note" aria-hidden="true">{{ statusNote() }}</p>
            }
            @if (requiredNotice(); as n) {
              <p
                class="required"
                aria-hidden="true"
                data-testid="video-required-line"
              >
                {{ n.line }}
              </p>
              @if (n.detail) {
                <p
                  class="note"
                  aria-hidden="true"
                  data-testid="video-required-detail"
                >
                  {{ n.detail }}
                </p>
              }
            }
            <sneat-meeting-room-actions
              [buttons]="buttons()"
              (pressed)="run($event)"
            />
          </div>
        }
        <!-- The same element before and in the call: joining never
             dismisses what it asks. Before joining the invitation's last
             section; in the call a panel over the lower part of the video
             (wide) or a section under the controls (narrow). Never over
             the controls. -->
        <sneat-meeting-room-consent-slot
          class="consent"
          data-testid="room-consent"
        >
          <ng-content select="[roomConsent]" />
        </sneat-meeting-room-consent-slot>
      </div>
      <!-- A cut-off device sees no agenda and no names (the clock stays). -->
      <div class="aside" [style.display]="cutOffShown() ? 'none' : null">
        <ng-content />
      </div>
    </div>
  `,
  styleUrls: [
    './meeting-room.component.scss',
    './meeting-room-viewport.component.scss',
    './meeting-room-motion.component.scss',
  ],
})
export class MeetingRoomComponent {
  private readonly factory = inject(MEETING_MEDIA_ADAPTER_FACTORY, {
    optional: true,
  });
  private readonly shared = inject(MEETING_MEDIA_ADAPTER, { optional: true });
  private readonly injector = inject(Injector);
  /** The surface made this adapter, so it destroys it. */
  private readonly ownsAdapter = !!this.factory;
  /** Made after the first render (browser only) when a factory is provided. */
  private readonly adapterRef = signal<MeetingMediaAdapter | undefined>(
    this.factory ? undefined : (this.shared ?? undefined),
  );
  protected readonly adapter = computed(() => this.adapterRef() ?? INERT);

  /**
   * Called when Start, Join or Try again is pressed: ask the host's
   * authenticated endpoint for the entry. The signal aborts on timeout,
   * Cancel and destroy. Reject with `{ reason, message?, retryable? }` (or a
   * `MeetingEntryError`) to say exactly why: a reason the surface does not
   * know reads as `other` with your message; anything untyped reads as a
   * network problem (or offline). An `entry-expired` rejection is retried
   * once, silently, per press.
   */
  readonly requestEntry =
    input.required<(signal: AbortSignal) => Promise<IMeetingRoomEntry>>();
  /** Every word, a complete set (see `MEETING_ROOM_LABELS_EN`). */
  readonly labels = input.required<IMeetingRoomLabels>();
  /** How long the entry call may take. */
  readonly entryTimeoutMs = input(20000);
  /** People in the room now, from the server: "Start" only when 0, else "Join". Unknown shows no count. */
  readonly presentCount = input<number | undefined>(undefined);
  /** Names of people present, only as supplied by the host. */
  readonly presentNames = input<readonly string[] | undefined>(undefined);
  /** When the room opens; before it the entry is disabled with a countdown. */
  readonly opensAt = input<Date | string | undefined>(undefined);
  /** The current time, from the host; left out, the room ticks by itself. */
  readonly now = input<Date | undefined>(undefined);
  readonly timeZone = input<string | undefined>(undefined);
  /** Time locale; default: the label set's language. */
  readonly locale = input<string | undefined>(undefined);
  readonly hourCycle = input<'h12' | 'h23' | undefined>(undefined);
  /**
   * The host's own words when this person may not enter. Shown instead of a
   * failure's words, and it stops bringing a lost call back.
   */
  readonly refusal = input<string | undefined>(undefined);
  /** A host line such as "Waiting for Daniel…". */
  readonly statusNote = input<string | undefined>(undefined);
  /** A prominent label such as "TEST" for simulated media. */
  readonly testLabel = input<string | undefined>(undefined);
  readonly recording = input<IMeetingRecording | undefined>(undefined);
  /**
   * When set, the recording pill is a button with this action (e.g.
   * "Change my answer"); pressing it emits `recordingPressed`.
   */
  readonly recordingAction = input('');
  /** Offer audio-only when the camera is missing or blocked. */
  readonly allowAudioOnly = input(true);
  /** `auto`: the list of people is hidden when the provider writes names on tiles. */
  readonly roster = input<'auto' | 'always' | 'never'>('auto');
  /**
   * The host gives the room the whole screen (a session page, not a sidebar,
   * a modal or a card in a longer page): on phones the call then fills the
   * screen's height and the controls sit where a thumb reaches. Off by
   * default, so a room in a narrow column keeps a bounded stage.
   */
  readonly fillScreen = input(false, { transform: booleanAttribute });
  /** Offer "Back to session" in the failed, refused and left states. */
  readonly showBack = input(true);
  readonly startCameraOn = input(true);
  readonly startMicOn = input(true);
  /**
   * A viewer: watches the call, sends nothing. No camera check, no camera or
   * microphone request or control (and no Settings); joins with both off and
   * says so to the adapter (`IMeetingJoinRequest.viewOnly`). Exit and the
   * people stay. For a credential that cannot send (e.g. Daily
   * `canSend: false`).
   */
  readonly viewOnly = input(false);
  /** The mode the call (re)joined with: a flip mid-call waits for a rejoin. */
  private readonly joinedViewOnly = signal(false);
  /** No mic or camera control or choice: a viewer now, or joined as one. */
  protected readonly sendBlocked = computed(
    () => this.viewOnly() || this.joinedViewOnly(),
  );
  /**
   * The setup check before joining: "Check your camera and mic", with a
   * short why, then the preview, Camera and Microphone switches (what the
   * call starts with), the microphone's level, the device pickers and a
   * test sound. On by default where the adapter can preview; `false`
   * keeps the plain "Check camera" button.
   */
  readonly setupCheck = input(true);
  /** How long "Check camera" may wait for the picture before it gives up. */
  readonly previewTimeoutMs = input(20000);
  /** The small touches, each on unless set to `false` here (see `IMeetingRoomDelight`). */
  readonly delight = input<IMeetingRoomDelight>({});
  /**
   * Optional: asked when the adapter reports that the call ended for this
   * person without saying why (`ended-for-you`; with Daily, every eject but
   * a displaced device). Answer from the server's room state: `ended` (the
   * room is closing, closed, cancelled or moved), `removed` (the person's
   * entry was revoked) or `unknown`. Meanwhile the notice shows a quiet
   * spinner and "Back to session"; the room waits at most
   * `MEETING_EXPLAIN_ENDING_TIMEOUT_MS`, and a rejection, a timeout or
   * `unknown` keeps "You're no longer in the call." with Try again as the
   * second way. `exited` fires once the answer is in, with it as the cause.
   */
  readonly explainEnding = input<
    ((signal: AbortSignal) => Promise<MeetingEndingExplanation>) | undefined
  >(undefined);
  /**
   * How long the room keeps bringing the person back by itself when the
   * network takes a joined call (the adapter fails it as `network`,
   * `offline`, or `entry-expired` on its own reconnect): it says
   * "You're offline. Reconnecting…" (or "Connection lost. Reconnecting…"),
   * waits for the browser to be online, and enters again through
   * `requestEntry` (a fresh entry, never the old credential), one try at a
   * time, backing off between tries. A refusal on the way back (too many
   * devices, the session closed, the entry flow's own limits) is shown as
   * it is and ends it; so do Exit and the room going away. Past this time it
   * shows the offline ending with Rejoin. No `failed` or `exited` is told
   * while it tries, and none when it gets back in. 0: show the ending at
   * once. Default `MEETING_REJOIN_WITHIN_MS` (3 min).
   */
  readonly rejoinWithinMs = input(MEETING_REJOIN_WITHIN_MS);
  /**
   * How long a join the person pressed for may stay "Joining…" when the
   * adapter's `join()` does not finish. After `MEETING_JOIN_SLOW_MS` it says
   * "Still connecting… This is taking longer than usual." (`joiningSlow`);
   * at the limit it leaves the half-open join (`leave()`; an adapter this
   * room made that will not leave is destroyed and made again) and shows
   * the `timeout` ending with Try again, telling `failed` (`timeout`). The
   * room's own tries at bringing a lost call back are bounded by
   * `rejoinWithinMs` instead. 0: no limit. Default `MEETING_JOIN_TIMEOUT_MS`
   * (45 s).
   */
  readonly joinTimeoutMs = input(MEETING_JOIN_TIMEOUT_MS);
  /**
   * The meeting requires video (default `false`: the room as before). In a
   * group call a device whose camera is off, blocked, lost or not sending
   * for more than `MEETING_CAMERA_ALLOWANCE_MS` is cut off: its microphone
   * and camera are switched off (and recorded so), nothing from others
   * plays or shows, and only the person's own Turn camera on brings it
   * back. In a one-to-one call (`callKind`) nobody is cut off; a camera that
   * is off shows a notice. The admission's `IMeetingRoomEntry.videoRequired`
   * wins over this input for the call. Needs an adapter with `setReceiving`
   * that does not draw its own controls.
   */
  readonly videoRequired = input(false);
  /**
   * The kind of call the host marks (not the headcount). No default: only
   * `group` cuts anyone off and only `one-to-one` shows the one-to-one
   * notice; a call of unknown kind gets neither.
   */
  readonly callKind = input<MeetingCallKind | undefined>(undefined);

  /** The person is in the room. */
  readonly entered = output<void>();
  /**
   * A call that had been joined ended. `user` pressed Exit (navigate on
   * this); `ended` the room closed; `removed` the host removed the person;
   * `failed` the connection was lost for good. Never emitted for a failure
   * while joining: that is only `failed`.
   */
  readonly exited = output<IMeetingExit>();
  /**
   * The person gave up before getting in: Cancel while the entry was asked
   * for (`stage: 'entry'`), or Exit while joining (`stage: 'joining'`). The
   * room is back at the invitation; a host that navigates away on Exit does
   * so here too. Never together with `exited`.
   */
  readonly cancelled = output<IMeetingCancel>();
  readonly failed = output<IMeetingFailure>();
  /** "Back to session" was pressed; the host decides where that goes. */
  readonly back = output<void>();
  /** The recording pill was pressed (see `recordingAction`). */
  readonly recordingPressed = output<void>();

  private readonly media = viewChild.required<ElementRef<HTMLElement>>('media');
  private readonly previewBox = viewChild<ElementRef<HTMLElement>>('preview');
  private readonly ticked = signal(new Date());
  private readonly inBrowser = signal(false);
  protected readonly requesting = signal(false);
  /** The entry being asked for was pressed as "Join without camera". */
  private readonly withoutCamera = signal(false);
  protected readonly exiting = signal(false);
  private readonly entryError = signal<IMeetingFailure | undefined>(undefined);
  /** The call was ended here although the adapter did not say so. */
  private readonly localEnd = signal(false);
  /** Exit was pressed while joining: show the invitation again. */
  private readonly joinCancelled = signal(false);
  /** A host-provided adapter rejected `leave()`: it may still be running. */
  private readonly leaveUnconfirmed = signal(false);
  /** Hide the first `entry-expired` failure while it is retried silently. */
  private readonly maskExpiry = signal(false);
  /** Focus moved to the ended notice, which then speaks for itself. */
  private readonly noticeFocused = signal(false);
  /** The host is being asked why the call ended for this person. */
  private readonly explaining = signal(false);
  /** The host's answer for the current `ended-for-you`. */
  private readonly explained = signal<MeetingLeftCause | undefined>(undefined);
  /** The adapter state the host was asked about (asked once each). */
  private explainedFor: MeetingConnectionState | undefined;
  private explainAbort: AbortController | undefined;
  protected readonly pinned = signal<string | undefined>(undefined);
  protected readonly previewOn = signal(false);
  /** The preview was asked for and has not shown yet. */
  protected readonly previewPending = signal(false);
  private readonly previewError = signal<IMeetingFailure | undefined>(
    undefined,
  );
  protected readonly rosterOpen = signal(false);
  protected readonly rosterId = `smr-roster-${nextId++}`;
  /** The room's distance from the top of the page, when the host sets none. */
  protected readonly autoOffset = signal(0);
  /** The browser says it is offline. */
  private readonly browserOffline = signal(false);
  /** A joined call is on (from `entered` until `exited`). */
  private readonly callJoined = signal(false);
  /** The room is bringing a call the network took back by itself. */
  private readonly rejoinRunning = signal(false);
  /** No more coming back by itself, until the person enters again. */
  private readonly rejoinStopped = signal(false);
  /** The join has taken longer than `MEETING_JOIN_SLOW_MS`. */
  private readonly joinSlow = signal(false);
  /** The join hit `joinTimeoutMs` and was let go: its ending shows. */
  private readonly joinTimedOut = signal(false);
  private joinTimers: ReturnType<typeof setTimeout>[] = [];
  /** The room gave up bringing the call back: Try again says Rejoin. */
  private readonly lostCall = signal(false);
  /** Microphone and camera as the person had them in the call. */
  private readonly heldMic = signal<boolean | undefined>(undefined);
  private readonly heldCamera = signal<boolean | undefined>(undefined);
  /**
   * The person's own last microphone and camera choice in this room (their
   * presses of Mute / Stop video). Privacy invariant: every later entry of
   * this room (an automatic rejoin, Try again, Rejoin, Join) starts with
   * it, whatever ended the call before; only their own later press changes
   * it. See `entryMedia`.
   */
  private readonly chosenMic = signal<boolean | undefined>(undefined);
  private readonly chosenCamera = signal<boolean | undefined>(undefined);
  /** The provider's own microphone and camera as last seen in the call. */
  private seenInCall: { mic: boolean; camera: boolean } | undefined;
  private rejoinAbort: AbortController | undefined;
  /** Wall-clock time the call was last seen alive (joined or reconnecting) by an awake page. */
  private aliveAt = 0;
  /** The leave of a try the limit cut off: the next join waits for it. */
  private rejoinLeave: Promise<void> | undefined;
  /** Video required: the admission's value, as the server last gave it. */
  private readonly admittedRequired = signal<boolean | undefined>(undefined);
  /** Video required: the value fixed for the current (or last) entry. */
  private readonly entryRequired = signal(false);
  /** Video required, group call: this device is cut off. */
  protected readonly cutOff = signal(false);
  /** A camera that is on but not sending has had its allowance. */
  private readonly allowanceOver = signal(false);
  /** Turn camera on: idle, waiting for the picture, or it did not come. */
  private readonly cameraStart = signal<'idle' | 'starting' | 'failed'>('idle');
  private readonly cameraStartFailure = signal<IMeetingFailure | undefined>(
    undefined,
  );
  private cameraStartTimer: ReturnType<typeof setTimeout> | undefined;
  /** A cut-off has just ended: the microphone stays off until Unmute. */
  private readonly backInCall = signal(false);
  private backInCallTimer: ReturnType<typeof setTimeout> | undefined;
  /**
   * Video required: an admitted entry held while the joining notice waits
   * for the person's press (a plain field, never a signal or template; used
   * once, or dropped with the room). Asked for again only if it expired.
   */
  private heldEntry: IMeetingRoomEntry | undefined;
  /** Aborted when the room goes. */
  private readonly life = new AbortController();
  private destroyed = false;
  private joinStarted = false;
  private cancelled_ = false;
  /** Numbers each entry; `entryOwner` is the one whose state the room shows (0: none). */
  private entrySeq = 0;
  private entryOwner = 0;
  private userExit = false;
  private hasJoined = false;
  private abort: AbortController | undefined;
  private previewAbort: AbortController | undefined;
  private lastConnection: MeetingConnectionState | undefined;
  /** Settles when teardown after destroy has finished. */
  teardown: Promise<void> = Promise.resolve();

  protected readonly text = computed(() => resolveMeetingLabels(this.labels()));
  protected readonly effects = computed<Required<IMeetingRoomDelight>>(() => ({
    speakingRing: true,
    layoutTransition: true,
    joiningPeople: true,
    connectionHint: true,
    recordingPulse: true,
    controlPeek: true,
    ...this.delight(),
  }));
  private readonly clock = computed(() => this.now() ?? this.ticked());

  protected readonly connection = computed<MeetingConnectionState>(() => {
    const a = this.adapter().connection();
    if (
      this.joinCancelled() &&
      !this.leaveUnconfirmed() &&
      (a.status === 'left' || this.localEnd())
    ) {
      return { status: 'idle' };
    }
    if (this.localEnd()) return { status: 'left' };
    if (this.rejoining()) return RECONNECTING;
    if (
      this.maskExpiry() &&
      a.status === 'failed' &&
      a.reason === 'entry-expired'
    ) {
      return { status: 'idle' };
    }
    const failure = this.entryError();
    // At the rejoin limit a cut-off try may still be leaving its join: the
    // offline ending shows at once, not "Joining…" until the leave settles.
    // So does a join let go at `joinTimeoutMs`.
    const cutOff =
      (this.lostCall() || this.joinTimedOut()) &&
      a.status === 'joining' &&
      !this.requesting();
    if (
      failure &&
      (NOT_IN_CALL.includes(a.status) || cutOff) &&
      !this.opensLater()
    ) {
      return { status: 'failed', ...failure };
    }
    const why = this.explained();
    return why && a.status === 'left' && a.cause === 'ended-for-you'
      ? { status: 'left', cause: why }
      : a;
  });
  private readonly inCall = computed(() =>
    IN_CALL.includes(this.connection().status),
  );
  /** The adapter says the network took the joined call. */
  private readonly lostToNetwork = computed(() => {
    const a = this.adapter().connection();
    return (
      a.status === 'failed' &&
      LOST_TO_NETWORK.includes(a.reason) &&
      this.callJoined() &&
      !this.rejoinStopped() &&
      !this.refusal() &&
      this.rejoinWithinMs() > 0
    );
  });
  /** The call is gone and the room is bringing it back: shown as reconnecting. */
  protected readonly rejoining = computed(() => {
    const s = this.adapter().connection().status;
    return (
      (this.rejoinRunning() || this.lostToNetwork()) &&
      s !== 'joined' &&
      s !== 'reconnecting' &&
      !this.localEnd()
    );
  });
  /** invite: before entry; call: joining or in the room; ended: failed, refused, left. */
  protected readonly view = computed<'invite' | 'call' | 'ended'>(() => {
    const s = this.connection().status;
    if (this.inCall()) return 'call';
    if (this.requesting()) return 'invite';
    if (s === 'failed' || s === 'left' || this.refusal()) return 'ended';
    return 'invite';
  });
  private readonly localeId = inject(LOCALE_ID);
  private readonly statusInput = computed<IMeetingStatusInput>(() => ({
    connection: this.connection(),
    presentCount: this.presentCount(),
    joinedCount: this.adapter().participants().length,
    requesting: this.requesting(),
    opensAt: this.opensAt(),
    now: this.clock(),
    time: {
      timeZone: this.timeZone(),
      locale: this.locale() ?? this.text().lang ?? this.localeId,
      hourCycle: this.hourCycle(),
    },
    refusal: this.refusal(),
    allowAudioOnly: this.allowAudioOnly(),
    showBack: this.showBack(),
    leaveUnconfirmed: this.leaveUnconfirmed(),
    connectionPoor:
      this.effects().connectionHint &&
      this.adapter().connectionQuality?.() === 'poor',
    explainingEnding: this.explaining(),
    offline: this.browserOffline(),
    lostCall: this.lostCall(),
    labels: this.text(),
  }));
  protected readonly status = computed(() => meetingStatus(this.statusInput()));
  protected readonly actions = computed(() =>
    meetingActions(this.statusInput()),
  );
  /** The adapter can show the camera before joining. */
  private readonly canPreview = computed(
    () => !!this.adapter().preview && !this.requesting() && !this.viewOnly(),
  );
  /** The buttons of the invitation or the ended notice, primary first. */
  protected readonly buttons = computed<IMeetingRoomButton[]>(() => {
    const a = this.actions();
    const t = this.text();
    const list: IMeetingRoomButton[] = [];
    const add = (x: IMeetingAction | undefined, primary: boolean) => {
      if (x) list.push({ ...x, testId: this.testId(x.kind), primary });
    };
    // The camera check found no usable camera: offer to join without it.
    // None at all: a plain Join cannot work, so it goes. Blocked, or not
    // started in time: it may still work, so Join stays as the second way.
    // Never while an entry is being asked for: the pressed button stays busy.
    const blocked = this.previewError()?.reason;
    const missing = blocked === 'no-camera';
    // Video required (group call): joining without a camera is joining cut
    // off, so it is "Join anyway", with what that means, whatever
    // `allowAudioOnly` says.
    const required = this.groupRequiredBefore();
    const cutOffNote =
      required && this.requiredNotice()?.cutOff ? t.joinAnywayNote : undefined;
    /** The entry starts with the camera off: Join, Rejoin or Try again says what that means. */
    const withCutOffNote = (x: IMeetingAction | undefined) =>
      x && cutOffNote && ENTERS.includes(x.kind)
        ? { ...x, note: x.note ? `${x.note} ${cutOffNote}` : cutOffNote }
        : x;
    if (
      this.view() === 'invite' &&
      !this.requesting() &&
      !this.viewOnly() &&
      (this.allowAudioOnly() || required) &&
      (missing ||
        blocked === 'timeout' ||
        blocked === 'permission-denied-camera' ||
        (required && !!blocked)) &&
      a.primary &&
      (a.primary.kind === 'join' || a.primary.kind === 'start')
    ) {
      list.push({
        kind: 'audio-only',
        label: required ? t.joinAnyway : t.joinWithoutCamera,
        testId: 'audio-only',
        primary: true,
        ...(required ? { note: t.joinAnywayNote } : {}),
      });
      if (!missing) add(a.primary, false);
    } else if (this.requesting() && this.withoutCamera() && a.primary?.busy) {
      // Busy, it keeps the words that were pressed.
      add(
        { ...a.primary, label: required ? t.joinAnyway : t.joinWithoutCamera },
        true,
      );
    } else {
      add(withCutOffNote(a.primary), true);
    }
    add(withCutOffNote(a.secondary), false);
    if (a.cancel) {
      list.push({
        kind: 'cancel',
        label: t.cancel,
        testId: 'cancel',
        primary: false,
      });
    }
    if (this.view() === 'invite' && this.canPreview() && !this.checkShown()) {
      list.push({
        kind: 'preview',
        label: this.previewOn()
          ? t.hidePreview
          : blocked === 'timeout' ||
              blocked === 'no-camera' ||
              (required && !!blocked)
            ? t.checkCameraAgain
            : t.checkCamera,
        testId: 'preview-toggle',
        primary: false,
        expanded: this.previewOn(),
      });
    }
    if (a.back) {
      list.push({
        kind: 'back',
        label: t.backToSession,
        testId: 'back',
        primary: false,
      });
    }
    return list;
  });
  /**
   * Under "Joining…" once the join is slow. A set in another language
   * without its own words says nothing more: never English inside it.
   */
  protected readonly slowWords = computed(() => {
    const l = this.labels();
    if (l.joiningSlow) return l.joiningSlow;
    return l.lang.startsWith('en')
      ? (MEETING_ROOM_LABELS_EN.joiningSlow ?? '')
      : '';
  });
  protected readonly joiningSlow = computed(
    () =>
      this.joinSlow() &&
      this.connection().status === 'joining' &&
      !!this.slowWords(),
  );
  /** What is said aloud: the status, unless the focused notice says it already. */
  protected readonly announcement = computed(() => {
    // A cut-off device is told nothing about the others.
    if (this.cutOffShown() && this.connection().status === 'joined') return '';
    return this.view() === 'ended' && this.noticeFocused()
      ? ''
      : this.status().text;
  });
  protected readonly namesLine = computed(() =>
    meetingNamesLine(this.presentNames(), this.presentCount(), this.text()),
  );
  /**
   * The names line as shown: its last two words never part (no orphan), nor
   * a number and the word after it ("1 weitere").
   */
  protected readonly namesShown = computed(() =>
    this.namesLine()
      .replace(/(\d) /g, '$1\u00a0')
      .replace(/ (\S+)$/, '\u00a0$1'),
  );
  /** One "who is here" line: names when given, else the count. */
  protected readonly showStatusLine = computed(() => {
    const s = this.status();
    return (
      !!s.text &&
      this.actions().primary?.kind !== 'opens-later' &&
      !(this.namesLine() && s.isCount)
    );
  });
  /** Under "Joining…": who is there already. */
  protected readonly joiningWho = computed(() => {
    if (!this.effects().joiningPeople) return '';
    const n = this.presentCount();
    return this.namesLine() || (n ? this.text().peopleHere(n) : '');
  });
  protected readonly previewProblem = computed(() => {
    const e = this.previewError();
    // Video required (group call): the joining notice says it in its words.
    if (!e || this.view() !== 'invite' || this.groupRequiredBefore()) return '';
    return e.reason === 'timeout' && !e.message
      ? this.text().previewTimeout
      : meetingFailureText(e, this.text());
  });
  protected readonly recordingText = computed(() =>
    meetingRecordingText(this.recording(), this.text()),
  );
  /** What the live region says about recording: the host's sentence, else the pill. */
  protected readonly recordingSpoken = computed(
    () => this.recording()?.spoken ?? this.recordingText(),
  );
  /** Before the opening time the invitation shows its countdown, whatever an early try said. */
  private readonly opensLater = computed(() => {
    const opens = this.opensAt();
    return !!opens && !!minutesUntilOpen(opens, this.clock());
  });
  protected readonly people = computed(() =>
    meetingPeople({
      participants: this.adapter().participants(),
      pinnedAlias: this.pinned(),
      labels: this.text(),
    }),
  );
  protected readonly showRoster = computed(() => {
    const mode = this.roster();
    if (mode === 'never') return false;
    return (
      this.people().length > 0 &&
      (mode === 'always' || !this.adapter().drawsParticipantNames)
    );
  });
  /**
   * While an entry is on its way (the call coming back, or a pressed Join,
   * Try again or Rejoin being asked for or joining): what it starts with.
   * In the call: the adapter's own state.
   */
  private readonly shownMedia = computed(() => {
    const a = this.adapter();
    if (this.rejoining()) {
      return this.entryMedia({
        mic: this.startMicOn(),
        camera: this.startCameraOn(),
      });
    }
    if (this.requesting() || a.connection().status === 'joining') {
      return this.entryMedia();
    }
    return { mic: a.micOn(), camera: a.cameraOn() };
  });
  /**
   * Video required, before an entry: the admission's value, else the input.
   * Never for a viewer: it sends no camera, so it cannot be cut off.
   */
  private readonly requiredBefore = computed(
    () =>
      !this.viewOnly() && (this.admittedRequired() ?? this.videoRequired()),
  );
  /**
   * Only a call the host marks `group` cuts anyone off; a call of unknown
   * kind gets the non-cutting (one-to-one) behaviour.
   */
  private readonly groupCall = computed(() => this.callKind() === 'group');
  /** The joining notice applies: a video-required group call, not yet in it. */
  private readonly groupRequiredBefore = computed(
    () => this.requiredBefore() && this.groupCall(),
  );
  /** The camera test runs: a video-required call, joined (never while it comes back). */
  private readonly watchingCamera = computed(
    () =>
      this.entryRequired() &&
      this.view() === 'call' &&
      this.adapter().connection().status === 'joined' &&
      !this.rejoining(),
  );
  /** The camera is off, blocked or lost, or on but not sending past its allowance. */
  private readonly cameraTestFailed = computed(() => {
    if (!this.watchingCamera()) return false;
    return !this.adapter().cameraOn() || this.allowanceOver();
  });
  /** The cut-off screen shows (group call, in the call's layout). */
  protected readonly cutOffShown = computed(
    () =>
      this.cutOff() &&
      this.entryRequired() &&
      this.groupCall() &&
      this.view() === 'call',
  );
  /** The cut-off screen over the stage (not while joining or coming back). */
  protected readonly cutOffScreen = computed(
    () =>
      this.cutOffShown() &&
      this.connection().status !== 'joining' &&
      !this.rejoining(),
  );
  /** Mute and Stop video go (also while the call comes back). */
  protected readonly cutOffControls = computed(
    () => this.cutOffShown() && !this.adapter().drawsOwnControls,
  );
  protected readonly oneToOneShown = computed(
    () =>
      this.entryRequired() &&
      this.callKind() === 'one-to-one' &&
      this.watchingCamera() &&
      (this.cameraTestFailed() || this.cameraStart() !== 'idle'),
  );
  protected readonly oneToOneText = computed(() => {
    const other = this.adapter()
      .participants()
      .find((p) => !p.isLocal)?.displayName;
    const name = other || this.presentNames()?.[0] || this.text().otherPerson;
    return this.text().oneToOneCameraOff(name);
  });
  protected readonly backInCallShown = computed(
    () =>
      this.backInCall() &&
      this.view() === 'call' &&
      !this.cutOff() &&
      !this.adapter().micOn(),
  );
  /** Turn camera on: only once the call is there (not while it comes back). */
  protected readonly cameraButtons = computed<IMeetingRoomButton[]>(() => {
    if (!this.watchingCamera()) return [];
    const starting = this.cameraStart() === 'starting';
    return [
      {
        kind: 'camera-on',
        label: starting ? this.text().startingCamera : this.text().turnCameraOn,
        testId: 'turn-camera-on',
        primary: true,
        busy: starting,
        disabled: starting,
      },
    ];
  });
  /** Turn camera on failed: the words and the join screen's help. */
  protected readonly cameraStartProblem = computed(() => {
    if (this.cameraStart() !== 'failed') return '';
    const t = this.text();
    return `${t.cameraStartFailed}. ${this.cameraHelp(this.cameraStartFailure())}`;
  });
  /** After a permission or device loss: the existing device hint. */
  protected readonly cameraHint = computed(() => {
    if (this.cameraStart() === 'failed') return '';
    const p = this.adapter().cameraProblem?.();
    return p ? meetingFailureText(p, this.text()) : '';
  });
  /**
   * The joining notice of a video-required group call: on the invitation,
   * and on the screen after Exit or a failed call.
   */
  protected readonly requiredNotice = computed(() => {
    const view = this.view();
    if (!this.groupRequiredBefore() || view === 'call') return undefined;
    if (view === 'ended' && !this.actions().primary) return undefined;
    const t = this.text();
    const check = view === 'invite' ? this.previewError()?.reason : undefined;
    const failed = check ? this.cameraHelp({ reason: check }) : '';
    const detail =
      failed || (this.entryMedia().camera ? '' : t.videoRequiredCameraOff);
    return { line: t.videoRequiredLine, detail, cutOff: !!detail };
  });
  /** What the live region says of the video-required states. */
  protected readonly requiredSpoken = computed(() => {
    if (this.cutOffShown()) {
      return [
        this.text().cutOffMessage,
        this.cameraHint(),
        this.cameraStart() === 'starting' ? this.text().startingCamera : '',
        this.cameraStartProblem(),
      ]
        .filter(Boolean)
        .join(' ');
    }
    if (this.oneToOneShown()) {
      return [this.oneToOneText(), this.cameraStartProblem()]
        .filter(Boolean)
        .join(' ');
    }
    if (this.backInCallShown()) return this.text().backInCall;
    const n = this.requiredNotice();
    return n ? [n.line, n.detail].filter(Boolean).join(' ') : '';
  });
  protected readonly micOn = computed(() => this.shownMedia().mic);
  protected readonly cameraOn = computed(() => this.shownMedia().camera);
  protected readonly devices = computed(() => this.adapter().devices());
  /** The setup check replaces the plain "Check camera" in the invitation. */
  protected readonly checkShown = computed(
    () =>
      this.setupCheck() &&
      !this.viewOnly() &&
      !!this.adapter().preview &&
      this.view() === 'invite',
  );
  /** What the next entry starts with, as the check's switches show it. */
  protected readonly previewWidth =
    'min(calc(100% + 32px), calc(max(160px, 32dvh) * 16 / 9))';
  protected readonly checkMedia = computed(() => this.entryMedia());
  protected readonly micLevel = computed(() => this.adapter().micLevel?.());
  protected readonly checkToggleLabel = computed(() => {
    const t = this.text();
    if (this.previewOn()) return t.hideCheck;
    const blocked = this.previewError()?.reason;
    return blocked === 'timeout' || blocked === 'no-camera'
      ? t.checkCameraAgain
      : t.checkSetup;
  });
  /**
   * Under the check's camera switch when it is off. Seam for video-required
   * groups (sneat-apps#3572): there, the words the call uses for joining
   * with the camera off (`videoRequiredCameraOff` with `joinAnywayNote`).
   */
  protected readonly cameraOffNote = computed(
    () => this.text().checkJoinCameraOff,
  );

  constructor() {
    const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    const destroyRef = inject(DestroyRef);
    const injector = this.injector;
    if (!this.factory && !this.shared) {
      throw new Error(
        'sneat-meeting-room needs MEETING_MEDIA_ADAPTER_FACTORY (or MEETING_MEDIA_ADAPTER) to be provided',
      );
    }

    destroyRef.onDestroy(() => {
      this.destroyed = true;
      this.life.abort();
      this.rejoinAbort?.abort('destroy');
      this.abort?.abort();
      this.explainAbort?.abort();
      clearTimeout(this.cameraStartTimer);
      clearTimeout(this.backInCallTimer);
      this.clearJoinLimit();
      this.heldEntry = undefined;
      this.stopPreview();
      // A join in flight finishes first; `enter()` then tears down.
      if (!this.joinStarted) this.teardown = this.release();
    });

    // Role resolved late: a viewer has no camera check, open or failed.
    effect(() => {
      if (!this.viewOnly()) return;
      untracked(() => {
        this.stopPreview();
        this.previewError.set(undefined);
      });
    });

    afterNextRender(() => {
      this.inBrowser.set(true);
      if (this.factory && !this.destroyed) this.adapterRef.set(this.factory());
      destroyRef.onDestroy(
        watchRoomMotion(host, () => this.effects().layoutTransition),
      );
      this.watchOffset(host, destroyRef);
      this.watchOnline(host, destroyRef);
    });

    // Remember the microphone and camera as they are in the call: a call
    // brought back by the room starts as the person left it.
    effect(() => {
      const a = this.adapter();
      const status = a.connection().status;
      if (status !== 'joined' && status !== 'reconnecting') {
        this.seenInCall = undefined;
        return;
      }
      const mic = a.micOn();
      const camera = a.cameraOn();
      // Seen alive now (the heartbeat keeps this fresh while it stays so).
      this.aliveAt = Date.now();
      untracked(() => {
        // A provider that draws its own controls: a change in the call is
        // the person's press there, recorded like the room's own toggles.
        const seen = this.seenInCall;
        if (a.drawsOwnControls && seen) {
          this.choose({
            mic: mic !== seen.mic ? mic : undefined,
            camera: camera !== seen.camera ? camera : undefined,
          });
        }
        this.seenInCall = { mic, camera };
        this.heldMic.set(mic);
        this.heldCamera.set(camera);
      });
    });

    // Video required: a camera that is on but sends nothing (starting at
    // entry, or interrupted) counts as on for its allowance, never longer.
    // The allowance starts again whenever the call is back (a connection
    // loss never cuts anyone off by itself).
    effect((onCleanup) => {
      const a = this.adapter();
      const watching = this.watchingCamera();
      const on = a.cameraOn();
      const sending = a.cameraSending?.() ?? on;
      untracked(() => this.allowanceOver.set(false));
      if (!watching || !on || sending) return;
      const timer = setTimeout(
        () => this.allowanceOver.set(true),
        MEETING_CAMERA_ALLOWANCE_MS,
      );
      onCleanup(() => clearTimeout(timer));
    });
    // Video required, group call: the camera test failed, so this device is
    // cut off, with no pause.
    effect(() => {
      if (this.cameraTestFailed() && this.groupCall()) {
        untracked(() => this.startCutOff());
      }
    });
    // Turn camera on was pressed: back once the camera is sending; a camera
    // the browser refuses fails at once.
    effect(() => {
      const state = this.cameraStart();
      if (state === 'idle') return;
      const a = this.adapter();
      const on = a.cameraOn();
      const sending = a.cameraSending?.() ?? on;
      const problem = a.cameraProblem?.();
      const joined = a.connection().status === 'joined';
      untracked(() => {
        if (state === 'starting') {
          if (on && sending && joined) this.cameraBack();
          else if (problem && !on) this.cameraStartFailed(problem);
        } else if (on && sending && joined && !this.groupCall()) {
          // One-to-one: after a refused press, the ordinary Start video
          // worked; the notice and its failure go.
          this.endCameraStart();
        }
      });
    });
    // Video required, cut off: a microphone or camera that comes on by any
    // other route (a device picked in Settings, the provider) goes off again.
    effect(() => {
      if (!this.cutOffShown()) return;
      const a = this.adapter();
      const mic = a.micOn();
      const camera = a.cameraOn() && this.cameraStart() !== 'starting';
      untracked(() => {
        if (mic) a.setMicOn(false);
        if (camera) a.setCameraOn(false);
      });
    });
    // Dev mode: a video-required room needs the host to say what kind of
    // call it is; without it nobody is cut off.
    effect(() => {
      if (typeof ngDevMode === 'undefined' || !ngDevMode) return;
      if (this.videoRequired() && !this.callKind()) {
        console.warn(
          'sneat-meeting-room: videoRequired without callKind: nobody is cut off (set callKind to "group" or "one-to-one")',
        );
      }
    });
    // Video required: nothing from others plays or shows on a cut-off device.
    effect(() => {
      const a = this.adapter();
      const receive = !(
        this.cutOff() &&
        this.entryRequired() &&
        this.groupCall()
      );
      untracked(() => a.setReceiving?.(receive));
    });

    // The network took the call: bring it back (one loop at a time).
    effect(() => {
      if (this.lostToNetwork() && !this.rejoinRunning()) {
        untracked(() => void this.rejoin());
      }
    });
    // The host refused entry (`[refusal]`): recovery stops, its ending shows.
    effect(() => {
      if (this.refusal()) untracked(() => this.rejoinAbort?.abort('refused'));
    });

    // Dev mode: say which control words will not fit on a phone (the short
    // words, or the full ones a set without short words falls back to).
    effect(() => {
      if (typeof ngDevMode === 'undefined' || !ngDevMode) return;
      const problems = meetingControlLabelProblems(this.labels());
      if (problems.length) {
        console.warn(
          `sneat-meeting-room: control labels over the ${MEETING_CONTROL_LABEL_BUDGET}-character phone budget (they will wrap; give short words): ${problems.join('; ')}`,
        );
      }
    });

    // Tick each 30 s while a future opening is on show and the host supplies
    // no clock, and re-arm a one-shot for the opening instant until the clock
    // really has passed it (a timer can fire a few ms early).
    effect((onCleanup) => {
      const opens = this.opensAt();
      if (!this.inBrowser() || this.now() || !opens) return;
      const opensMs = new Date(opens).getTime();
      const tick = () => this.ticked.set(new Date());
      const interval = setInterval(tick, 30000);
      let once: ReturnType<typeof setTimeout> | undefined;
      const arm = () => {
        const wait = opensMs - Date.now();
        if (wait <= 0) return;
        once = setTimeout(
          () => {
            tick();
            arm();
          },
          Math.min(wait + 50, 2 ** 31 - 1),
        );
      };
      arm();
      onCleanup(() => {
        clearInterval(interval);
        clearTimeout(once);
      });
    });

    // The pressed button is replaced by the next step: keep the keyboard
    // where the person is. Focus moves only when it would otherwise be lost
    // (it was on the page body or on a control that is going away), never
    // away from something the person chose elsewhere.
    let lastKey: string | undefined;
    effect(() => {
      const view = this.view();
      const c = this.connection();
      const status = c.status;
      const cause = c.status === 'left' ? (c.cause ?? '') : '';
      const key = `${view}|${status}`;
      const first = lastKey === undefined;
      if (`${key}|${cause}` === lastKey) return;
      const sameView = lastKey?.startsWith(`${key}|`);
      lastKey = `${key}|${cause}`;
      if (first || status === 'reconnecting') {
        untracked(() => this.noticeFocused.set(false));
        return;
      }
      // Only the reason changed (the host explained the ending): focus stays
      // on the notice, and the live region says the new words.
      if (sameView) {
        untracked(() => this.noticeFocused.set(false));
        return;
      }
      const doc = host.ownerDocument;
      const active = doc.activeElement;
      const main = host.querySelector('.main');
      const willMove =
        !active || active === doc.body || !!main?.contains(active);
      untracked(() => this.noticeFocused.set(view === 'ended' && willMove));
      if (view !== 'invite') untracked(() => this.stopPreview());
      if (view !== 'call') untracked(() => this.rosterOpen.set(false));
      if (!willMove) return;
      afterNextRender(
        () => {
          const now = doc.activeElement;
          if (now && now !== doc.body) return;
          // A question still waiting for the person comes first.
          const asked = host.querySelector<HTMLElement>(
            '.consent [role="dialog"] [tabindex="-1"]',
          );
          if (view === 'call' && asked) return asked.focus();
          const target =
            view === 'call'
              ? '[data-testid="mic-toggle"], [data-testid="exit"]'
              : view === 'ended'
                ? '.notice'
                : '[data-testid="entry"], [data-testid="back"]';
          host.querySelector<HTMLElement>(target)?.focus();
        },
        { injector },
      );
    });

    // Report arrivals, failures and departures once each.
    effect(() => {
      const c = this.connection();
      // A departure waits for the host's explanation, so it is told once.
      const holding = this.explaining();
      if (c === this.lastConnection && (holding || !this.hasJoined)) return;
      const before = this.lastConnection?.status;
      const changed = c !== this.lastConnection;
      this.lastConnection = c;
      if (
        changed &&
        c.status === 'joined' &&
        before !== 'joined' &&
        before !== 'reconnecting'
      ) {
        this.hasJoined = true;
        untracked(() => {
          this.clearJoinLimit();
          this.callJoined.set(true);
        });
        this.entered.emit();
      }
      if (changed && c.status === 'failed') {
        this.failed.emit({
          reason: c.reason,
          message: c.message,
          retryable: c.retryable,
        });
      }
      if (this.hasJoined && !holding && !IN_CALL.includes(c.status)) {
        // An ending the adapter cannot explain: ask the host first, once.
        const explain = untracked(this.explainEnding);
        if (
          explain &&
          !this.userExit &&
          c.status === 'left' &&
          c.cause === 'ended-for-you' &&
          c !== this.explainedFor
        ) {
          this.explainedFor = c;
          untracked(() => void this.explainWhy(explain));
          return;
        }
        this.hasJoined = false;
        untracked(() => this.callJoined.set(false));
        const cause: IMeetingExit['cause'] =
          c.status === 'failed'
            ? 'failed'
            : this.userExit
              ? 'user'
              : ((c.status === 'left' ? c.cause : undefined) ?? 'ended');
        this.userExit = false;
        this.exited.emit({ cause });
      }
    });

    // Keep the pin only while that person is still in the room.
    effect(() => {
      const alias = this.pinned();
      if (
        alias !== undefined &&
        !this.adapter()
          .participants()
          .some((p) => p.alias === alias)
      ) {
        this.pinned.set(undefined);
        this.adapter().focusParticipant?.(undefined);
      }
    });
  }

  /**
   * Keeps the stage cap honest when the host sets no
   * `--smr-viewport-offset`: measures how far the room starts below the top
   * of its scrolling page, at the first render, when the call starts, and
   * whenever the window, the visual viewport, or anything from the room up to
   * its scrolling container changes size (a header above it that loads late).
   */
  private watchOffset(host: HTMLElement, destroyRef: DestroyRef): void {
    const win = host.ownerDocument.defaultView;
    if (!win) return;
    let frame: ReturnType<typeof setTimeout> | undefined;
    const up = (n: Element): Element | null =>
      (n as HTMLElement).assignedSlot ??
      n.parentElement ??
      ((n.getRootNode() as ShadowRoot).host || null);
    const measure = () => {
      frame = undefined;
      if (
        win
          .getComputedStyle(host)
          .getPropertyValue('--smr-viewport-offset')
          .trim()
      ) {
        return;
      }
      let top = host.getBoundingClientRect().top;
      // Add back what the page and any scrolling ancestor have scrolled away.
      for (let n = up(host); n; n = up(n)) top += n.scrollTop;
      this.autoOffset.set(Math.max(0, Math.round(top)));
    };
    // At most once a frame, however many resizes arrive.
    const schedule = () => {
      if (frame === undefined) frame = setTimeout(measure, 16);
    };
    measure();
    win.addEventListener('resize', schedule);
    win.visualViewport?.addEventListener('resize', schedule);
    const ro =
      typeof ResizeObserver === 'undefined'
        ? undefined
        : new ResizeObserver(schedule);
    if (ro) {
      // The room's ancestors up to (and including) the first that scrolls:
      // content above the room changes one of their sizes.
      for (let n = up(host); n; n = up(n)) {
        ro.observe(n);
        const y = win.getComputedStyle(n).overflowY;
        if (n === host.ownerDocument.body || y === 'auto' || y === 'scroll') {
          break;
        }
      }
    }
    // The call starting changes what sits around the room (a host may hide
    // its pre-join content): measure again.
    const onCall = effect(
      () => {
        if (this.view() === 'call') untracked(schedule);
      },
      { injector: this.injector },
    );
    destroyRef.onDestroy(() => {
      win.removeEventListener('resize', schedule);
      win.visualViewport?.removeEventListener('resize', schedule);
      ro?.disconnect();
      onCall.destroy();
      clearTimeout(frame);
    });
  }

  /** Follows `navigator.onLine`, for the words and for coming back. */
  private watchOnline(host: HTMLElement, destroyRef: DestroyRef): void {
    const win = host.ownerDocument.defaultView;
    if (!win) return;
    const sync = () => this.browserOffline.set(win.navigator.onLine === false);
    sync();
    win.addEventListener('online', sync);
    win.addEventListener('offline', sync);
    // A heartbeat of the awake page while the call is alive: a frozen tab
    // (a closed lid) stops it, so the rejoin limit counts the freeze.
    const beat = win.setInterval(() => {
      const status = this.adapter().connection().status;
      if (status === 'joined' || status === 'reconnecting') {
        this.aliveAt = Date.now();
      }
    }, ALIVE_BEAT_MS);
    destroyRef.onDestroy(() => win.clearInterval(beat));
    destroyRef.onDestroy(() => {
      win.removeEventListener('online', sync);
      win.removeEventListener('offline', sync);
    });
  }

  /**
   * Brings back a joined call the network took: waits for the browser to be
   * online, then enters again through the host's `requestEntry` (via
   * `enter`, so its timeout, its silent retry of an expired entry and the
   * host's own entry flow, with its `checking_devices` waits and limits, all
   * apply), one try at a time, backing off between tries. A try that is
   * refused for another reason ends it as that refusal. Bounded by
   * `rejoinWithinMs`; Exit and the room going away abort it.
   */
  private async rejoin(): Promise<void> {
    const ac = new AbortController();
    this.rejoinAbort = ac;
    this.rejoinRunning.set(true);
    // Wall-clock bound from when the call was last seen alive: an awake page
    // saw it moments ago (its heartbeat is recent); a page waking from a
    // freeze (a closed lid) has the freeze counted.
    const now = Date.now();
    if (!this.aliveAt || now - this.aliveAt <= ALIVE_STALE_MS) {
      this.aliveAt = now;
    }
    const deadline = this.aliveAt + this.rejoinWithinMs();
    const limit = setTimeout(
      () => ac.abort('limit'),
      Math.max(0, deadline - now),
    );
    /** Timers run late after a freeze: the clock decides before each step. */
    const pastDeadline = () => {
      if (Date.now() >= deadline) ac.abort('limit');
      return ac.signal.aborted;
    };
    const aborted = this.until(ac.signal, () => () => undefined).catch(
      () => undefined,
    );
    let end: 'joined' | 'refused' | 'limit' | 'stopped' = 'stopped';
    try {
      for (let attempt = 0; ; attempt++) {
        if (pastDeadline()) {
          end = this.abortEnd(ac.signal);
          return;
        }
        if (attempt > 0) await this.rejoinPause(attempt, ac.signal);
        await this.whenOnline(ac.signal);
        if (pastDeadline()) {
          end = this.abortEnd(ac.signal);
          return;
        }
        // The limit is hard: a try still asking or joining at the limit is
        // not waited for (the limit leaves an adapter still joining).
        await Promise.race([
          this.enter(false, {
            signal: ac.signal,
            mic: this.startMicOn(),
            camera: this.startCameraOn(),
          }),
          aborted,
        ]);
        await this.joinSettled(ac.signal);
        if (this.destroyed) return;
        const a = this.adapter().connection();
        if (a.status === 'joined' || a.status === 'reconnecting') {
          end = 'joined';
          return;
        }
        if (ac.signal.aborted) {
          end = this.abortEnd(ac.signal);
          return;
        }
        const failure =
          this.entryError() ?? (a.status === 'failed' ? a : undefined);
        if (!failure || !TRANSIENT.includes(failure.reason)) {
          end = 'refused';
          return;
        }
      }
    } catch (e) {
      // Aborted while waiting for the network or between tries.
      if (!ac.signal.aborted) console.error('meeting room: rejoin failed', e);
      end = this.abortEnd(ac.signal);
    } finally {
      clearTimeout(limit);
      if (this.rejoinAbort === ac) this.rejoinAbort = undefined;
      if (!this.destroyed) this.rejoinEnded(end);
    }
  }

  /** How an aborted recovery ends: at the limit, on a host refusal, or stopped. */
  private abortEnd(signal: AbortSignal): 'refused' | 'limit' | 'stopped' {
    if (signal.reason === 'limit') return 'limit';
    return signal.reason === 'refused' ? 'refused' : 'stopped';
  }

  private rejoinEnded(end: 'joined' | 'refused' | 'limit' | 'stopped'): void {
    if (end !== 'joined') {
      this.rejoinStopped.set(true);
      this.cutOffTry(end === 'limit' || end === 'refused');
    }
    if (end === 'limit') {
      this.lostCall.set(true);
      this.entryError.set({
        reason: this.browserOffline() ? 'offline' : 'network',
        retryable: true,
      });
    }
    this.rejoinRunning.set(false);
  }

  /**
   * Lets go of a recovery try that may still be in flight: its late result
   * and its clean-up no longer touch the room (`entryOwner`), and with
   * `leave` an adapter still joining is left (a Rejoin press waits for it).
   */
  private cutOffTry(leave: boolean): void {
    const adapter = this.adapterRef();
    if (leave && adapter?.connection().status === 'joining') {
      this.rejoinLeave = adapter.leave().catch(() => undefined);
    }
    this.entryOwner = 0;
    this.joinStarted = false;
    this.abort = undefined;
    this.requesting.set(false);
    this.maskExpiry.set(false);
  }

  /**
   * Bounds a join the person pressed for (`joinTimeoutMs`): the slow hint
   * after `MEETING_JOIN_SLOW_MS`, then, if it is still joining, lets go.
   */
  private armJoinLimit(adapter: MeetingMediaAdapter, mine: () => boolean) {
    this.clearJoinLimit();
    const joining = () =>
      mine() &&
      !this.destroyed &&
      (this.joinStarted || adapter.connection().status === 'joining');
    this.joinTimers.push(
      setTimeout(() => {
        if (joining()) this.joinSlow.set(true);
      }, MEETING_JOIN_SLOW_MS),
    );
    const limit = this.joinTimeoutMs();
    if (limit > 0) {
      this.joinTimers.push(
        setTimeout(() => {
          if (joining()) this.abandonJoin(adapter);
        }, limit),
      );
    }
  }

  private clearJoinLimit(): void {
    this.joinTimers.forEach(clearTimeout);
    this.joinTimers = [];
    this.joinSlow.set(false);
  }

  /**
   * The join hit its limit: its late result no longer touches the room, the
   * adapter is left (the next join waits for that; a room-made adapter that
   * will not leave is replaced), and the `timeout` ending shows at once.
   */
  private abandonJoin(adapter: MeetingMediaAdapter): void {
    this.clearJoinLimit();
    this.cutOffTry(false);
    this.joinTimedOut.set(true);
    this.entryError.set({ reason: 'timeout', retryable: true });
    this.rejoinLeave = adapter.leave().catch(() => {
      if (
        this.ownsAdapter &&
        !this.destroyed &&
        this.adapterRef() === adapter
      ) {
        adapter.destroy();
        this.adapterRef.set(this.factory?.());
      }
    });
  }

  /** Stops bringing the call back (Exit). */
  private stopRejoin(): void {
    this.rejoinStopped.set(true);
    this.rejoinAbort?.abort('stopped');
  }

  /** Resolves once the browser is online; rejects when `signal` aborts. */
  private whenOnline(signal: AbortSignal): Promise<void> {
    const win = this.media().nativeElement.ownerDocument.defaultView;
    if (!win || win.navigator.onLine !== false) return Promise.resolve();
    return this.until(signal, (done) => {
      win.addEventListener('online', done);
      return () => win.removeEventListener('online', done);
    });
  }

  /** The wait before try `attempt` (1, 2…), cut short when the browser comes online. */
  private rejoinPause(attempt: number, signal: AbortSignal): Promise<void> {
    const win = this.media().nativeElement.ownerDocument.defaultView;
    const base =
      REJOIN_BACKOFF_MS[Math.min(attempt, REJOIN_BACKOFF_MS.length) - 1];
    const ms = Math.round(base * (0.8 + 0.4 * Math.random()));
    return this.until(signal, (done) => {
      const timer = setTimeout(done, ms);
      win?.addEventListener('online', done);
      return () => {
        clearTimeout(timer);
        win?.removeEventListener('online', done);
      };
    });
  }

  /** Resolves once the adapter is past `joining` (or `signal` aborts, or the room goes). */
  private joinSettled(signal: AbortSignal): Promise<void> {
    if (signal.aborted || this.adapter().connection().status !== 'joining') {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', done);
        this.life.signal.removeEventListener('abort', done);
        // Never from inside the effect's own run.
        queueMicrotask(() => ref.destroy());
        resolve();
      };
      const ref = effect(
        () => {
          if (this.adapter().connection().status !== 'joining') {
            untracked(done);
          }
        },
        { injector: this.injector },
      );
      signal.addEventListener('abort', done, { once: true });
      this.life.signal.addEventListener('abort', done, { once: true });
    });
  }

  /**
   * A wait that `start` ends by calling `done` (and cleans up after with
   * what it returns); rejects when `signal` aborts.
   */
  private until(
    signal: AbortSignal,
    start: (done: () => void) => () => void,
  ): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      if (signal.aborted) return reject(abortError());
      let stop: () => void = () => undefined;
      const onAbort = () => {
        stop();
        reject(abortError());
      };
      stop = start(() => {
        stop();
        signal.removeEventListener('abort', onAbort);
        resolve();
      });
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  /** Asks the host why the call ended; bounded, and only the latest counts. */
  private async explainWhy(
    explain: (signal: AbortSignal) => Promise<MeetingEndingExplanation>,
  ): Promise<void> {
    this.explainAbort?.abort();
    const ac = new AbortController();
    this.explainAbort = ac;
    this.explaining.set(true);
    const timer = setTimeout(
      () => ac.abort('timeout'),
      MEETING_EXPLAIN_ENDING_TIMEOUT_MS,
    );
    let answer: MeetingEndingExplanation | undefined;
    try {
      answer = await abortable(explain(ac.signal), ac.signal);
    } catch {
      answer = undefined;
    } finally {
      clearTimeout(timer);
    }
    if (this.explainAbort !== ac || this.destroyed) return;
    this.explainAbort = undefined;
    if (answer === 'ended' || answer === 'removed') this.explained.set(answer);
    this.explaining.set(false);
  }

  /** Leaves the call if there is one, then destroys an adapter this room made. */
  private async release(): Promise<void> {
    const adapter = this.adapterRef();
    if (!adapter) return;
    if (IN_CALL.includes(adapter.connection().status) || this.joinStarted) {
      await adapter.leave().catch(() => undefined);
    }
    if (this.ownsAdapter) adapter.destroy();
  }

  protected testId(kind: string): string {
    return kind === 'audio-only' || kind === 'back' ? kind : 'entry';
  }

  protected run(kind: string): Promise<void> | void {
    switch (kind) {
      case 'back':
        return this.back.emit();
      case 'cancel':
        return this.cancel();
      case 'preview':
        return this.togglePreview();
      case 'camera-on':
        return this.turnCameraOn();
      default:
        return this.enter(kind === 'audio-only');
    }
  }

  /** "Check camera": the adapter's own preview, only on this press. */
  protected togglePreview(): void {
    if (this.viewOnly()) return;
    if (this.previewOn()) return this.stopPreview();
    this.previewError.set(undefined);
    this.previewOn.set(true);
    this.previewPending.set(true);
    afterNextRender(() => void this.startPreview(), {
      injector: this.injector,
    });
  }

  private async startPreview(): Promise<void> {
    const adapter = this.adapterRef();
    const box = this.previewBox()?.nativeElement;
    if (
      !adapter?.preview ||
      !box ||
      !this.previewOn() ||
      this.destroyed ||
      this.viewOnly()
    ) {
      return;
    }
    // Check, Hide, Check in one frame: the first preview must still let go.
    this.previewAbort?.abort();
    const ac = new AbortController();
    this.previewAbort = ac;
    const timer = setTimeout(() => {
      if (ac.signal.aborted) return;
      ac.abort('timeout');
      this.previewFailed(ac, { reason: 'timeout' });
    }, this.previewTimeoutMs());
    try {
      await adapter.preview(
        box,
        ac.signal,
        this.setupCheck() ? { microphone: true } : undefined,
      );
      if (!ac.signal.aborted) this.previewPending.set(false);
    } catch (e) {
      if (!ac.signal.aborted) this.previewFailed(ac, failureFromRejection(e));
    } finally {
      clearTimeout(timer);
    }
  }

  private previewFailed(ac: AbortController, failure: IMeetingFailure): void {
    if (this.previewAbort === ac) this.previewAbort = undefined;
    if (this.destroyed) return;
    this.previewError.set(failure);
    this.previewOn.set(false);
    this.previewPending.set(false);
  }

  /**
   * Lets go of the preview. `join`: `adapter.join` is called next, in the
   * same task, with the camera on, so the adapter may keep its camera.
   */
  private stopPreview(reason?: 'join'): void {
    if (reason) this.previewAbort?.abort(reason);
    else this.previewAbort?.abort();
    this.previewAbort = undefined;
    if (this.destroyed) return;
    this.previewOn.set(false);
    this.previewPending.set(false);
  }

  protected closeRoster(refocus: boolean): void {
    this.rosterOpen.set(false);
    if (!refocus) return;
    const host = this.media().nativeElement.closest('sneat-meeting-room');
    // Back to the chip that opened it; if everyone fits now and it is gone,
    // to the first person, else to the row.
    afterNextRender(
      () => {
        for (const sel of [
          '[data-testid="people-more"]',
          'sneat-meeting-room-people li button',
          '[data-testid="mic-toggle"]',
          '[data-testid="exit"]',
        ]) {
          const target = host?.querySelector<HTMLElement>(sel);
          if (target) return target.focus();
        }
      },
      { injector: this.injector },
    );
  }

  protected async enter(
    audioOnly: boolean,
    rejoin?: IRejoinTry,
  ): Promise<void> {
    const adapter = this.adapterRef();
    if (this.requesting() || this.destroyed || !adapter) return;
    if (rejoin?.signal.aborted) return;
    if (!rejoin) {
      // The person's own press: a later loss may be brought back again.
      this.rejoinStopped.set(false);
      this.lostCall.set(false);
      // "Join without camera" is their video-off choice, for every later
      // entry, until they press Start video.
      if (audioOnly) this.choose({ camera: false });
    }
    /** What the screen before this press said of video required. */
    const pageRequired = this.requiredBefore();
    const gen = ++this.entrySeq;
    this.entryOwner = gen;
    /** This entry still owns the room's state (not cut off, not replaced). */
    const mine = () => this.entryOwner === gen;
    // The self-view stays up while the entry is asked for; it is let go
    // just before `join` (or on any way out before it).
    this.previewError.set(undefined);
    this.withoutCamera.set(audioOnly);
    this.requesting.set(true);
    this.entryError.set(undefined);
    this.clearJoinLimit();
    this.joinTimedOut.set(false);
    this.localEnd.set(false);
    this.joinCancelled.set(false);
    this.leaveUnconfirmed.set(false);
    this.explainAbort?.abort();
    this.explainAbort = undefined;
    this.explaining.set(false);
    this.explained.set(undefined);
    this.maskExpiry.set(true);
    this.userExit = false;
    this.cancelled_ = false;
    let timedOut = false;
    const ac = new AbortController();
    this.abort = ac;
    const timer = setTimeout(() => {
      timedOut = true;
      ac.abort();
    }, this.entryTimeoutMs());
    const stopped = () => ac.abort();
    rejoin?.signal.addEventListener('abort', stopped, { once: true });
    try {
      // A press may silently retry once when the entry had already expired.
      for (let attempt = 0; attempt < 2; attempt++) {
        if (attempt === 1) this.maskExpiry.set(false);
        let entry: IMeetingRoomEntry;
        try {
          // The entry admitted before the joining notice's press, if any:
          // used as it is (an expired one fails its join, and the retry
          // below asks for a fresh entry).
          const held = attempt === 0 && !rejoin ? this.heldEntry : undefined;
          this.heldEntry = undefined;
          entry = held
            ? held
            : await abortable(this.requestEntry()(ac.signal), ac.signal);
        } catch (e) {
          if (
            this.destroyed ||
            this.cancelled_ ||
            rejoin?.signal.aborted ||
            !mine()
          ) {
            return;
          }
          const failure = timedOut
            ? ({ reason: 'timeout' } as IMeetingFailure)
            : failureFromRejection(e);
          if (attempt === 0 && failure.reason === 'entry-expired') continue;
          this.entryError.set(failure);
          return;
        }
        if (
          this.destroyed ||
          this.cancelled_ ||
          this.refusal() ||
          rejoin?.signal.aborted ||
          !mine()
        ) {
          return;
        }
        // Video required: the admission's value is the call's. A group call
        // the page did not know requires video waits for the person's own
        // press on the joining notice; that press uses this entry.
        const admitted = entry.videoRequired;
        const viewOnlyEntry = this.viewOnly();
        if (admitted !== undefined) this.admittedRequired.set(admitted);
        if (
          admitted === true &&
          !pageRequired &&
          !rejoin &&
          !viewOnlyEntry &&
          this.groupCall()
        ) {
          this.heldEntry = entry;
          return;
        }
        this.entryRequired.set(!viewOnlyEntry && (admitted ?? pageRequired));
        // A try the room cut off: whatever it left behind goes first.
        if (this.rejoinLeave) {
          await this.rejoinLeave;
          this.rejoinLeave = undefined;
          if (
            this.destroyed ||
            this.cancelled_ ||
            this.refusal() ||
            rejoin?.signal.aborted ||
            ac.signal.aborted ||
            !mine()
          ) {
            return;
          }
        }
        this.joinStarted = true;
        let joinError = false;
        // Read now: a change made while this entry waited for it counts.
        const viewOnly = this.viewOnly();
        // The role this join sends decides: a viewer is never cut off,
        // even when it became one while an earlier try was leaving.
        if (viewOnly) this.entryRequired.set(false);
        this.joinedViewOnly.set(viewOnly);
        const { mic: micOn, camera: cameraOn } = this.entryMedia(rejoin);
        if (this.entryRequired() && this.groupCall() && !cameraOn) {
          // An entry that starts with the camera off is cut off from the
          // first moment: nothing from others plays while it joins.
          this.cutOff.set(true);
          this.backInCall.set(false);
          this.choose({ mic: false, camera: false });
        }
        // `'join'` only when `join` is called next, in this same task, with
        // the camera on: the adapter may hand its camera to the call.
        this.stopPreview(cameraOn ? 'join' : undefined);
        this.previewError.set(undefined);
        // A join the person pressed for is bounded; the room's own tries are
        // bounded by the rejoin limit.
        if (!rejoin) this.armJoinLimit(adapter, mine);
        try {
          // The credential goes straight to the adapter, held in no field.
          const issuedAt = toEpochMs(entry.issuedAt);
          await adapter.join({
            credential: entry.credential,
            roomUrl: entry.roomUrl,
            roomRef: entry.roomRef,
            ...(issuedAt === undefined ? {} : { credentialIssuedAt: issuedAt }),
            startCameraOn: cameraOn,
            startMicOn: micOn,
            selfLabel: this.labels().you,
            ...(viewOnly ? { viewOnly: true } : {}),
            container: this.media().nativeElement,
          });
        } catch {
          joinError = true;
        } finally {
          if (mine()) this.joinStarted = false;
        }
        if (this.destroyed) {
          // A try cut off before the room went away was released with it.
          if (mine()) {
            this.teardown = this.release();
            await this.teardown;
          }
          return;
        }
        if (rejoin?.signal.aborted || !mine()) {
          // Cut off (the limit, a refusal, Exit) or replaced: a late join must
          // not stay, unless a newer entry owns the room (its call now).
          if (
            (mine() || this.entryOwner === 0) &&
            IN_CALL.includes(adapter.connection().status)
          ) {
            await adapter.leave().catch(() => undefined);
          }
          return;
        }
        if (!joinError && !viewOnly) {
          // Mute or camera pressed while the adapter was joining: apply it.
          const now = this.entryMedia(rejoin);
          if (now.mic !== micOn) adapter.setMicOn(now.mic);
          if (now.camera !== cameraOn) adapter.setCameraOn(now.camera);
        }
        if (joinError) {
          // Whatever the adapter managed to start must not keep running.
          await adapter.leave().catch(() => undefined);
          if (adapter.connection().status !== 'failed') {
            this.entryError.set({ reason: 'network' });
          }
          return;
        }
        const after = adapter.connection();
        if (
          attempt === 0 &&
          after.status === 'failed' &&
          after.reason === 'entry-expired'
        ) {
          await adapter.leave().catch(() => undefined);
          continue;
        }
        return;
      }
    } finally {
      clearTimeout(timer);
      rejoin?.signal.removeEventListener('abort', stopped);
      // A try the room cut off may end after a newer entry began: the
      // room's state is the newer one's.
      if (mine()) {
        // Refused, timed out, failed, cancelled or destroyed before `join`:
        // the adapter lets go of the preview camera (no reason given).
        this.stopPreview();
        this.abort = undefined;
        this.maskExpiry.set(false);
        if (!this.destroyed) this.requesting.set(false);
      }
    }
  }

  /** Stops waiting for the entry (or, once joining began, leaves). */
  protected cancel(): void {
    if (this.joinStarted) {
      void this.exit();
      return;
    }
    this.cancelled_ = true;
    this.abort?.abort();
    this.stopPreview();
    this.requesting.set(false);
    this.cancelled.emit({ stage: 'entry' });
    // Cancel goes with the wait: give the keyboard to the entry button again.
    const room = this.media().nativeElement.closest('sneat-meeting-room');
    afterNextRender(
      () => {
        const doc = room?.ownerDocument;
        const active = doc?.activeElement;
        if (active && active !== doc.body && active.isConnected) return;
        room?.querySelector<HTMLElement>('[data-testid="entry"]')?.focus();
      },
      { injector: this.injector },
    );
  }

  protected async exit(): Promise<void> {
    const adapter = this.adapterRef();
    if (this.exiting() || !adapter) return;
    if (this.rejoining()) {
      // The person gives up waiting for the call to come back: that is
      // their Exit. Nothing is asked or joined after this.
      this.userExit = true;
      this.stopRejoin();
      this.localEnd.set(true);
      this.exiting.set(true);
      try {
        await adapter.leave();
      } catch {
        // A try may have started media: tear down here, as a plain Exit does.
        if (this.ownsAdapter) {
          adapter.destroy();
          this.adapterRef.set(this.factory?.());
        } else {
          this.leaveUnconfirmed.set(true);
        }
      } finally {
        this.exiting.set(false);
      }
      return;
    }
    // Still joining: the person never got in, so this is a cancel.
    this.clearJoinLimit();
    const joining = !this.hasJoined;
    this.exiting.set(true);
    this.userExit = !joining;
    if (joining) this.joinCancelled.set(true);
    try {
      await adapter.leave();
    } catch {
      // Leaving failed: tear down here so nothing keeps capturing.
      this.localEnd.set(true);
      if (this.ownsAdapter) {
        adapter.destroy();
        this.adapterRef.set(this.factory?.());
      } else {
        this.leaveUnconfirmed.set(true);
      }
    } finally {
      this.exiting.set(false);
    }
    if (joining) this.cancelled.emit({ stage: 'joining' });
  }

  /**
   * The microphone and camera an entry starts with: the person's own last
   * choice in this room first (the privacy invariant, whatever ended the
   * call before), then, for an automatic rejoin, the call as it was, then
   * the host's defaults. "Join without camera" starts without the camera.
   */
  private entryMedia(rejoin?: {
    readonly mic: boolean;
    readonly camera: boolean;
  }): { mic: boolean; camera: boolean } {
    // A viewer sends nothing, whatever was chosen or defaulted.
    if (this.viewOnly()) return { mic: false, camera: false };
    const mic =
      this.chosenMic() ??
      (rejoin ? (this.heldMic() ?? rejoin.mic) : this.startMicOn());
    const camera =
      this.chosenCamera() ??
      (rejoin ? (this.heldCamera() ?? rejoin.camera) : this.startCameraOn());
    // Video required (group call): an entry without the camera is cut off,
    // so it never starts with the microphone on.
    const required = rejoin ? this.entryRequired() : this.requiredBefore();
    if (required && this.groupCall() && !camera) return { mic: false, camera };
    return { mic, camera };
  }

  /** The join screen's help for a camera that would not start, in the notice's words. */
  private cameraHelp(failure: IMeetingFailure | undefined): string {
    const t = this.text();
    switch (failure?.reason) {
      case 'permission-denied-camera':
        return t.videoRequiredBlocked;
      case 'no-camera':
        return t.videoRequiredNoCamera;
      default:
        return t.videoRequiredNotStarted;
    }
  }

  /**
   * Video required, group call: the cut-off starts. Both the microphone and
   * the camera go off and are recorded so (whatever caused it), so a late
   * or resumed camera sends nothing and every later entry starts cut off.
   */
  private startCutOff(): void {
    if (this.cutOff()) return;
    this.cutOff.set(true);
    this.backInCall.set(false);
    this.endCameraStart();
    this.choose({ mic: false, camera: false });
    const a = this.adapter();
    a.setMicOn(false);
    a.setCameraOn(false);
    this.focusCameraButton();
  }

  /** The keyboard goes to Turn camera on when the pressed control went away. */
  private focusCameraButton(): void {
    const host = this.media().nativeElement.closest('sneat-meeting-room');
    afterNextRender(
      () => {
        const doc = host?.ownerDocument;
        const active = doc?.activeElement;
        if (active && active !== doc.body && active.isConnected) return;
        host
          ?.querySelector<HTMLElement>(
            '[data-testid="turn-camera-on"], [data-testid="exit"]',
          )
          ?.focus();
      },
      { injector: this.injector },
    );
  }

  /**
   * Turn camera on: the person's own press, the only way a cut-off ends
   * (and the one-to-one notice's button). It ends once the camera is
   * sending; a refusal, or no picture within
   * `MEETING_CAMERA_START_TIMEOUT_MS`, says so and the person may press again.
   */
  protected turnCameraOn(): void {
    if (this.cameraStart() === 'starting') return;
    this.cameraStart.set('starting');
    this.cameraStartFailure.set(undefined);
    clearTimeout(this.cameraStartTimer);
    this.cameraStartTimer = setTimeout(
      () => this.cameraStartFailed(undefined),
      MEETING_CAMERA_START_TIMEOUT_MS,
    );
    this.adapter().setCameraOn(true, { awaitOutcome: true });
  }

  private cameraStartFailed(failure: IMeetingFailure | undefined): void {
    if (this.cameraStart() !== 'starting' || this.destroyed) return;
    clearTimeout(this.cameraStartTimer);
    this.cameraStartTimer = undefined;
    this.cameraStartFailure.set(failure);
    this.cameraStart.set('failed');
    // A camera that starts after this must not send by itself.
    this.adapter().setCameraOn(false);
  }

  /** The camera is sending after the press: back in the call, microphone off. */
  private cameraBack(): void {
    this.endCameraStart();
    this.choose({ camera: true });
    if (this.cutOff()) {
      this.cutOff.set(false);
      this.backInCall.set(true);
      clearTimeout(this.backInCallTimer);
      this.backInCallTimer = setTimeout(
        () => this.backInCall.set(false),
        MEETING_BACK_IN_CALL_MS,
      );
    }
  }

  private endCameraStart(): void {
    clearTimeout(this.cameraStartTimer);
    this.cameraStartTimer = undefined;
    this.cameraStart.set('idle');
    this.cameraStartFailure.set(undefined);
  }

  /**
   * The one recorder of the person's microphone and camera choice, which
   * `entryMedia` reads. Every control that sets them goes through it: the
   * in-call Mute and Stop video (and their Unmute / Start video), "Join
   * without camera", the setup check's Camera and Microphone switches, and
   * a provider's own controls (`drawsOwnControls`).
   */
  protected choose(media: { mic?: boolean; camera?: boolean }): void {
    if (media.mic !== undefined) {
      this.chosenMic.set(media.mic);
      if (this.rejoining()) this.heldMic.set(media.mic);
    }
    if (media.camera !== undefined) {
      this.chosenCamera.set(media.camera);
      if (this.rejoining()) this.heldCamera.set(media.camera);
    }
  }

  protected toggleMic(): void {
    if (this.sendBlocked()) return;
    const on = !this.micOn();
    if (this.cutOffControls()) return;
    if (on) this.backInCall.set(false);
    this.choose({ mic: on });
    this.adapter().setMicOn(on);
  }

  protected toggleCamera(): void {
    if (this.sendBlocked()) return;
    const on = !this.cameraOn();
    if (this.cutOffControls()) return;
    this.choose({ camera: on });
    this.adapter().setCameraOn(on);
  }

  protected pin(alias: string): void {
    const next = this.pinned() === alias ? undefined : alias;
    this.pinned.set(next);
    this.adapter().focusParticipant?.(next);
  }

  protected selectDevice(kind: MeetingDeviceKind, id: string): void {
    if (this.sendBlocked()) return;
    this.adapter().selectDevice(kind, id);
  }
}
