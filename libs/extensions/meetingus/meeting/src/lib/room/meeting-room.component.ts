import {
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

/** What the host's entry call returns for the person who pressed Start or Join. */
export interface IMeetingRoomEntry {
  /** Short-lived; handed to the adapter and forgotten. */
  readonly credential: string;
  readonly roomUrl?: string;
  readonly roomRef?: string;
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
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '[attr.data-state]': 'connection().status',
    '[attr.data-view]': 'view()',
    '[attr.lang]': 'text().lang',
    '[style.--smr-auto-offset]': "autoOffset() + 'px'",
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
          <div #media class="media" data-testid="room-media"></div>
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
                <div class="preview">
                  <div #preview class="feed" data-testid="preview"></div>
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
              @if (joiningWho()) {
                <p class="note" data-testid="joining-who">{{ joiningWho() }}</p>
              }
            </div>
          }
          @if (rosterOpen() && view() === 'call') {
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
          <span>{{ statusNote() }}</span>
          <span>{{ previewProblem() }}</span>
          <span>{{ previewPending() ? text().waitingForCamera : '' }}</span>
        </div>

        @if (view() === 'call') {
          <!-- Always there, empty while joining (the stage says it), so
               the row below never moves when the call connects. -->
          <p
            class="line"
            aria-hidden="true"
            [attr.data-tone]="status().tone"
            data-testid="status"
          >
            @if (connection().status !== 'joining') {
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
          @if (statusNote()) {
            <p class="note" aria-hidden="true">{{ statusNote() }}</p>
          }
          <sneat-meeting-room-controls
            [labels]="text()"
            [micOn]="micOn()"
            [cameraOn]="cameraOn()"
            [devices]="devices()"
            [ownControls]="!!adapter().drawsOwnControls"
            [exiting]="exiting()"
            (micToggle)="toggleMic()"
            (cameraToggle)="toggleCamera()"
            (exit)="exit()"
            (selectDevice)="selectDevice($event.kind, $event.id)"
          />
          @if (showRoster()) {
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
              }
              <span class="words">
                <span>{{ status().text }}</span>
                @if (status().detail) {
                  <!-- The leading space keeps two sentences when read. -->
                  <span class="detail" data-testid="status-detail">
                    {{ status().detail }}</span
                  >
                }
              </span>
            </p>
            @if (statusNote()) {
              <p class="note" aria-hidden="true">{{ statusNote() }}</p>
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
      <div class="aside"><ng-content /></div>
    </div>
  `,
  styleUrl: './meeting-room.component.scss',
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
  /** The host's own words when this person may not enter. */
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
  /** Offer "Back to session" in the failed, refused and left states. */
  readonly showBack = input(true);
  readonly startCameraOn = input(true);
  readonly startMicOn = input(true);
  /** How long "Check camera" may wait for the picture before it gives up. */
  readonly previewTimeoutMs = input(20000);
  /** The small touches, each on unless set to `false` here (see `IMeetingRoomDelight`). */
  readonly delight = input<IMeetingRoomDelight>({});
  /**
   * Optional: asked when the adapter reports that the call ended for this
   * person without saying why (`ended-for-you`; with Daily, every eject but
   * a displaced device). Answer from the server's room state: `ended` (the
   * room is closing, closed, cancelled or moved), `removed` (the person's
   * entry was revoked) or `unknown`. The room shows no button meanwhile, and
   * waits at most `MEETING_EXPLAIN_ENDING_TIMEOUT_MS`; a rejection, a
   * timeout or `unknown` keeps "The call ended." with Try again. `exited`
   * fires once the answer is in, with it as the cause.
   */
  readonly explainEnding = input<
    ((signal: AbortSignal) => Promise<MeetingEndingExplanation>) | undefined
  >(undefined);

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
  private destroyed = false;
  private joinStarted = false;
  private cancelled_ = false;
  private timedOut = false;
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
    if (
      this.maskExpiry() &&
      a.status === 'failed' &&
      a.reason === 'entry-expired'
    ) {
      return { status: 'idle' };
    }
    const failure = this.entryError();
    if (failure && NOT_IN_CALL.includes(a.status) && !this.opensLater()) {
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
    labels: this.text(),
  }));
  protected readonly status = computed(() => meetingStatus(this.statusInput()));
  protected readonly actions = computed(() =>
    meetingActions(this.statusInput()),
  );
  /** The adapter can show the camera before joining. */
  private readonly canPreview = computed(
    () => !!this.adapter().preview && !this.requesting(),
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
    if (
      this.view() === 'invite' &&
      !this.requesting() &&
      this.allowAudioOnly() &&
      (missing ||
        blocked === 'timeout' ||
        blocked === 'permission-denied-camera') &&
      a.primary &&
      (a.primary.kind === 'join' || a.primary.kind === 'start')
    ) {
      list.push({
        kind: 'audio-only',
        label: t.joinWithoutCamera,
        testId: 'audio-only',
        primary: true,
      });
      if (!missing) add(a.primary, false);
    } else if (this.requesting() && this.withoutCamera() && a.primary?.busy) {
      // Busy, it keeps the words that were pressed.
      add({ ...a.primary, label: t.joinWithoutCamera }, true);
    } else {
      add(a.primary, true);
    }
    add(a.secondary, false);
    if (a.cancel) {
      list.push({
        kind: 'cancel',
        label: t.cancel,
        testId: 'cancel',
        primary: false,
      });
    }
    if (this.view() === 'invite' && this.canPreview()) {
      list.push({
        kind: 'preview',
        label: this.previewOn()
          ? t.hidePreview
          : blocked === 'timeout' || blocked === 'no-camera'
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
  /** What is said aloud: the status, unless the focused notice says it already. */
  protected readonly announcement = computed(() => {
    if (this.view() === 'ended' && this.noticeFocused()) return '';
    const s = this.status();
    return s.detail ? `${s.text} ${s.detail}` : s.text;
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
    if (!e || this.view() !== 'invite') return '';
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
  protected readonly micOn = computed(() => this.adapter().micOn());
  protected readonly cameraOn = computed(() => this.adapter().cameraOn());
  protected readonly devices = computed(() => this.adapter().devices());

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
      this.abort?.abort();
      this.explainAbort?.abort();
      this.stopPreview();
      // A join in flight finishes first; `enter()` then tears down.
      if (!this.joinStarted) this.teardown = this.release();
    });

    afterNextRender(() => {
      this.inBrowser.set(true);
      if (this.factory && !this.destroyed) this.adapterRef.set(this.factory());
      this.watchOffset(host, destroyRef);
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
      default:
        return this.enter(kind === 'audio-only');
    }
  }

  /** "Check camera": the adapter's own preview, only on this press. */
  protected togglePreview(): void {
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
    if (!adapter?.preview || !box || !this.previewOn() || this.destroyed) {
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
      await adapter.preview(box, ac.signal);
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

  protected async enter(audioOnly: boolean): Promise<void> {
    const adapter = this.adapterRef();
    if (this.requesting() || this.destroyed || !adapter) return;
    // The self-view stays up while the entry is asked for; it is let go
    // just before `join` (or on any way out before it).
    this.previewError.set(undefined);
    this.withoutCamera.set(audioOnly);
    this.requesting.set(true);
    this.entryError.set(undefined);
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
    this.timedOut = false;
    const ac = new AbortController();
    this.abort = ac;
    const timer = setTimeout(() => {
      this.timedOut = true;
      ac.abort();
    }, this.entryTimeoutMs());
    try {
      // A press may silently retry once when the entry had already expired.
      for (let attempt = 0; attempt < 2; attempt++) {
        if (attempt === 1) this.maskExpiry.set(false);
        let entry: IMeetingRoomEntry;
        try {
          entry = await abortable(this.requestEntry()(ac.signal), ac.signal);
        } catch (e) {
          if (this.destroyed || this.cancelled_) return;
          const failure = this.timedOut
            ? ({ reason: 'timeout' } as IMeetingFailure)
            : failureFromRejection(e);
          if (attempt === 0 && failure.reason === 'entry-expired') continue;
          this.entryError.set(failure);
          return;
        }
        if (this.destroyed || this.cancelled_ || this.refusal()) return;
        this.joinStarted = true;
        let joinError = false;
        const cameraOn = !audioOnly && this.startCameraOn();
        // `'join'` only when `join` is called next, in this same task, with
        // the camera on: the adapter may hand its camera to the call.
        this.stopPreview(cameraOn ? 'join' : undefined);
        this.previewError.set(undefined);
        try {
          // The credential goes straight to the adapter, held in no field.
          await adapter.join({
            credential: entry.credential,
            roomUrl: entry.roomUrl,
            roomRef: entry.roomRef,
            startCameraOn: cameraOn,
            startMicOn: this.startMicOn(),
            container: this.media().nativeElement,
          });
        } catch {
          joinError = true;
        } finally {
          this.joinStarted = false;
        }
        if (this.destroyed) {
          this.teardown = this.release();
          await this.teardown;
          return;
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
      // Refused, timed out, failed, cancelled or destroyed before `join`:
      // the adapter lets go of the preview camera (no reason given).
      this.stopPreview();
      this.abort = undefined;
      this.maskExpiry.set(false);
      if (!this.destroyed) this.requesting.set(false);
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
    // Still joining: the person never got in, so this is a cancel.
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

  protected toggleMic(): void {
    this.adapter().setMicOn(!this.adapter().micOn());
  }

  protected toggleCamera(): void {
    this.adapter().setCameraOn(!this.adapter().cameraOn());
  }

  protected pin(alias: string): void {
    const next = this.pinned() === alias ? undefined : alias;
    this.pinned.set(next);
    this.adapter().focusParticipant?.(next);
  }

  protected selectDevice(kind: MeetingDeviceKind, id: string): void {
    this.adapter().selectDevice(kind, id);
  }
}
