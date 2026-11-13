import { NgTemplateOutlet } from '@angular/common';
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
  viewChild,
} from '@angular/core';
import {
  IMeetingFailure,
  MEETING_MEDIA_ADAPTER,
  MEETING_MEDIA_ADAPTER_FACTORY,
  MeetingConnectionState,
  MeetingDeviceKind,
  MeetingMediaAdapter,
  MeetingMediaFailureReason,
} from './meeting-media-adapter';
import {
  IMeetingRecording,
  IMeetingRoomLabels,
  IMeetingStatusInput,
  meetingActions,
  meetingNamesLine,
  meetingPeople,
  meetingRecordingText,
  meetingStatus,
} from './meeting-room-view';
import { MeetingRoomBadgesComponent } from './meeting-room-badges.component';
import { MeetingRoomControlsComponent } from './meeting-room-controls.component';
import { MeetingRoomPeopleComponent } from './meeting-room-people.component';
import { MeetingRoomSettingsComponent } from './meeting-room-settings.component';

/** How a joined call ended. */
export interface IMeetingExit {
  readonly cause: 'user' | 'ended' | 'failed' | 'removed';
}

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
 * (who is here, one Start or Join button); in the call it is the stage, one
 * row of Mute, Stop video and Exit, and the people; after a failure it is a
 * calm notice with the next action and a way back.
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
    NgTemplateOutlet,
    MeetingRoomBadgesComponent,
    MeetingRoomControlsComponent,
    MeetingRoomPeopleComponent,
    MeetingRoomSettingsComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '[attr.data-state]': 'connection().status',
    '[attr.data-view]': 'view()',
    '[attr.lang]': 'text().lang',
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
    </svg>

    <ng-template #actionsTpl>
      <div class="actions">
        @for (a of actionList(); track a.kind) {
          <button
            type="button"
            [class]="$first ? 'btn primary' : 'btn secondary'"
            [attr.data-testid]="testId(a.kind)"
            [attr.data-kind]="a.kind"
            [attr.aria-busy]="a.busy ? 'true' : null"
            [disabled]="a.disabled"
            (click)="run(a.kind)"
          >
            @if (a.busy) {
              <span class="spinner" aria-hidden="true"></span>
            }
            {{ a.label }}
          </button>
        }
        @if (actions().cancel) {
          <button
            type="button"
            class="btn secondary"
            data-testid="cancel"
            (click)="cancel()"
          >
            {{ text().cancel }}
          </button>
        }
        @if (actions().back && showBack()) {
          <button
            type="button"
            class="btn secondary"
            data-testid="back"
            (click)="back.emit()"
          >
            {{ text().backToSession }}
          </button>
        }
        @if (actions().hint) {
          <span class="hint" data-testid="hint">{{ actions().hint }}</span>
        }
      </div>
    </ng-template>

    <div class="room">
      <div class="main">
        <div class="stage">
          <div #media class="media" data-testid="room-media"></div>
          <sneat-meeting-room-badges
            [recording]="recordingText()"
            [state]="recording()?.state"
            [test]="testLabel()"
          />
          @if (view() === 'invite') {
            <div class="overlay" data-testid="invite">
              <svg class="icon big" aria-hidden="true" focusable="false">
                <use href="#smr-cam" />
              </svg>
              @if (namesLine()) {
                <p class="names" data-testid="names">{{ namesLine() }}</p>
              }
              @if (showStatusLine()) {
                <p class="line" aria-hidden="true">{{ status().text }}</p>
              }
              @if (statusNote()) {
                <p class="note" aria-hidden="true">{{ statusNote() }}</p>
              }
              <ng-container [ngTemplateOutlet]="actionsTpl" />
              <ng-content select="[roomPrejoin]" />
            </div>
          } @else if (connection().status === 'joining') {
            <div class="overlay" data-testid="joining">
              <span class="spinner big" aria-hidden="true"></span>
              <p class="line" aria-hidden="true">{{ text().joining }}</p>
            </div>
          }
        </div>

        <div class="sr" role="status" aria-live="polite" data-testid="live">
          <span>{{ announcement() }}</span>
          <span>{{ recordingText() }}</span>
          <span>{{ statusNote() }}</span>
        </div>

        @if (view() === 'call') {
          <p
            class="line"
            aria-hidden="true"
            [attr.data-tone]="status().tone"
            data-testid="status"
          >
            @if (connection().status !== 'joining') {
              @if (status().tone === 'busy') {
                <span class="spinner" aria-hidden="true"></span>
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
            [ownControls]="!!adapter().drawsOwnControls"
            [exiting]="exiting()"
            (micToggle)="toggleMic()"
            (cameraToggle)="toggleCamera()"
            (exit)="exit()"
          />
          @if (showRoster()) {
            <sneat-meeting-room-people
              [tiles]="people()"
              [label]="text().participants"
              (pin)="pin($event)"
            />
          }
          @if (hasDeviceChoice()) {
            <sneat-meeting-room-settings
              [devices]="devices()"
              [labels]="text()"
              (selected)="selectDevice($event.kind, $event.id)"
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
              <span>{{ status().text }}</span>
            </p>
            @if (statusNote()) {
              <p class="note" aria-hidden="true">{{ statusNote() }}</p>
            }
            <ng-container [ngTemplateOutlet]="actionsTpl" />
          </div>
        }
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
  /** Offer audio-only when the camera is missing or blocked. */
  readonly allowAudioOnly = input(true);
  /** `auto`: the list of people is hidden when the provider writes names on tiles. */
  readonly roster = input<'auto' | 'always' | 'never'>('auto');
  /** Offer "Back to session" in the failed, refused and left states. */
  readonly showBack = input(true);
  readonly startCameraOn = input(true);
  readonly startMicOn = input(true);

  /** The person is in the room. */
  readonly entered = output<void>();
  /**
   * A call that had been joined ended. `user` pressed Exit (navigate on
   * this); `ended` the room closed; `removed` the host removed the person;
   * `failed` the connection was lost for good. Never emitted for a failure
   * while joining: that is only `failed`.
   */
  readonly exited = output<IMeetingExit>();
  readonly failed = output<IMeetingFailure>();
  /** "Back to session" was pressed; the host decides where that goes. */
  readonly back = output<void>();

  private readonly media = viewChild.required<ElementRef<HTMLElement>>('media');
  private readonly ticked = signal(new Date());
  private readonly inBrowser = signal(false);
  protected readonly requesting = signal(false);
  protected readonly exiting = signal(false);
  private readonly entryError = signal<IMeetingFailure | undefined>(undefined);
  /** The call was ended here although the adapter did not say so. */
  private readonly localEnd = signal(false);
  /** A host-provided adapter rejected `leave()`: it may still be running. */
  private readonly leaveUnconfirmed = signal(false);
  /** Hide the first `entry-expired` failure while it is retried silently. */
  private readonly maskExpiry = signal(false);
  protected readonly pinned = signal<string | undefined>(undefined);
  private destroyed = false;
  private joinStarted = false;
  private cancelled = false;
  private timedOut = false;
  private userExit = false;
  private hasJoined = false;
  private abort: AbortController | undefined;
  private lastConnection: MeetingConnectionState | undefined;
  /** Settles when teardown after destroy has finished. */
  teardown: Promise<void> = Promise.resolve();

  protected readonly text = computed(() => this.labels());
  private readonly clock = computed(() => this.now() ?? this.ticked());

  protected readonly connection = computed<MeetingConnectionState>(() => {
    const a = this.adapter().connection();
    if (this.localEnd()) return { status: 'left' };
    if (
      this.maskExpiry() &&
      a.status === 'failed' &&
      a.reason === 'entry-expired'
    ) {
      return { status: 'idle' };
    }
    const failure = this.entryError();
    return failure && NOT_IN_CALL.includes(a.status)
      ? { status: 'failed', ...failure }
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
    labels: this.text(),
  }));
  protected readonly status = computed(() => meetingStatus(this.statusInput()));
  protected readonly actions = computed(() =>
    meetingActions(this.statusInput()),
  );
  protected readonly actionList = computed(() => {
    const a = this.actions();
    return [a.primary, a.secondary].filter((x) => !!x);
  });
  /** What is said aloud: the status without the minute-by-minute countdown. */
  protected readonly announcement = computed(() => this.status().text);
  protected readonly namesLine = computed(() =>
    meetingNamesLine(this.presentNames(), this.presentCount(), this.text()),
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
  protected readonly recordingText = computed(() =>
    meetingRecordingText(this.recording(), this.text()),
  );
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
  protected readonly hasDeviceChoice = computed(() => {
    const d = this.devices();
    return (
      d.cameras.length > 1 || d.microphones.length > 1 || d.speakers.length > 1
    );
  });

  constructor() {
    const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    const destroyRef = inject(DestroyRef);
    const injector = inject(Injector);
    if (!this.factory && !this.shared) {
      throw new Error(
        'sneat-meeting-room needs MEETING_MEDIA_ADAPTER_FACTORY (or MEETING_MEDIA_ADAPTER) to be provided',
      );
    }

    destroyRef.onDestroy(() => {
      this.destroyed = true;
      this.abort?.abort();
      // A join in flight finishes first; `enter()` then tears down.
      if (!this.joinStarted) this.teardown = this.release();
    });

    afterNextRender(() => {
      this.inBrowser.set(true);
      if (this.factory && !this.destroyed) this.adapterRef.set(this.factory());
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

    // Report arrivals, failures and departures once each.
    effect(() => {
      const c = this.connection();
      if (c === this.lastConnection) return;
      const before = this.lastConnection?.status;
      this.lastConnection = c;
      // The pressed button is replaced by the next step: keep the keyboard
      // where the person is (focus is not stolen from elsewhere).
      if (
        before !== undefined &&
        before !== c.status &&
        c.status !== 'reconnecting'
      ) {
        afterNextRender(
          () => {
            const active = host.ownerDocument.activeElement;
            if (active && active !== host.ownerDocument.body) return;
            const target = IN_CALL.includes(c.status)
              ? '[data-testid="mic-toggle"], [data-testid="exit"]'
              : c.status === 'failed' || c.status === 'left'
                ? '.notice'
                : '[data-testid="entry"]';
            host.querySelector<HTMLElement>(target)?.focus();
          },
          { injector },
        );
      }
      if (
        c.status === 'joined' &&
        before !== 'joined' &&
        before !== 'reconnecting'
      ) {
        this.hasJoined = true;
        this.entered.emit();
      }
      if (c.status === 'failed') {
        this.failed.emit({
          reason: c.reason,
          message: c.message,
          retryable: c.retryable,
        });
      }
      if (this.hasJoined && !IN_CALL.includes(c.status)) {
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
    if (kind === 'back') return this.back.emit();
    return this.enter(kind === 'audio-only');
  }

  protected async enter(audioOnly: boolean): Promise<void> {
    const adapter = this.adapterRef();
    if (this.requesting() || this.destroyed || !adapter) return;
    this.requesting.set(true);
    this.entryError.set(undefined);
    this.localEnd.set(false);
    this.leaveUnconfirmed.set(false);
    this.maskExpiry.set(true);
    this.userExit = false;
    this.cancelled = false;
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
          if (this.destroyed || this.cancelled) return;
          const failure = this.timedOut
            ? ({ reason: 'timeout' } as IMeetingFailure)
            : failureFromRejection(e);
          if (attempt === 0 && failure.reason === 'entry-expired') continue;
          this.entryError.set(failure);
          return;
        }
        if (this.destroyed || this.cancelled) return;
        this.joinStarted = true;
        let joinError = false;
        try {
          // The credential goes straight to the adapter, held in no field.
          await adapter.join({
            credential: entry.credential,
            roomUrl: entry.roomUrl,
            roomRef: entry.roomRef,
            startCameraOn: audioOnly ? false : this.startCameraOn(),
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
    this.cancelled = true;
    this.abort?.abort();
    this.requesting.set(false);
  }

  protected async exit(): Promise<void> {
    const adapter = this.adapterRef();
    if (this.exiting() || !adapter) return;
    this.exiting.set(true);
    this.userExit = true;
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
