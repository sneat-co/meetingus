import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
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
  MEETING_MEDIA_ADAPTER,
  MeetingConnectionState,
  MeetingDeviceKind,
  MeetingMediaFailureReason,
} from './meeting-media-adapter';
import {
  IMeetingRoomLabels,
  meetingEntryModel,
  meetingRecovery,
  meetingRoomLabels,
  meetingStatusLine,
  meetingTileLayout,
} from './meeting-room-view';

/** What the host's entry call returns for the person who pressed Start or Join. */
export interface IMeetingRoomEntry {
  /** Short-lived; handed to the adapter and forgotten. */
  readonly credential: string;
  readonly roomUrl?: string;
  readonly roomRef?: string;
}

/**
 * The in-app video room: a media area the adapter draws into, the two
 * primary actions (Start or Join before entry, Exit after), microphone and
 * camera toggles, one polite status line and the people in the room.
 *
 * Provider-neutral: the call is carried by the `MEETING_MEDIA_ADAPTER`
 * provided by the host. The host decides who may enter (`requestEntry`
 * calls its authenticated endpoint; the credential never touches a signal,
 * a template, a URL, storage or a log) and what the room looks like around
 * it: agenda or side content is projected and never remounts the media.
 *
 * Colours come from `--sneat-meeting-room-*` custom properties, falling
 * back to Ionic's theme variables and then to the browser's system colours.
 */
@Component({
  selector: 'sneat-meeting-room',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '[attr.data-state]': 'connection().status',
    '[attr.data-strip]': 'layout().stripMode',
  },
  template: `
    <div class="room">
      <div class="main">
        @if (testLabel()) {
          <p class="test-label">{{ testLabel() }}</p>
        }
        <div class="stage">
          <div #media class="media" data-testid="room-media"></div>
          @if (!inRoom()) {
            <p class="placeholder">{{ text().noVideoYet }}</p>
          }
        </div>

        <p class="status" aria-live="polite" role="status">
          {{ statusLine() }}
        </p>
        @if (recordingLabel()) {
          <p class="recording">
            <span class="dot" aria-hidden="true"></span>{{ recordingLabel() }}
          </p>
        }

        @if (inRoom() && layout().large; as large) {
          <section class="people" [attr.aria-label]="text().participants">
            <button
              type="button"
              class="tile large"
              [class.speaking]="large.isActiveSpeaker"
              [attr.aria-label]="large.description"
              [attr.aria-pressed]="pinned() === large.alias"
              (click)="pin(large.alias)"
            >
              <span class="initials" aria-hidden="true">{{
                large.initials
              }}</span>
              <span class="name">{{ large.name }}</span>
            </button>
            @if (layout().strip.length) {
              <ul class="strip">
                @for (tile of layout().strip; track tile.alias) {
                  <li>
                    <button
                      type="button"
                      class="tile"
                      [class.speaking]="tile.isActiveSpeaker"
                      [attr.aria-label]="tile.description"
                      [attr.aria-pressed]="pinned() === tile.alias"
                      (click)="pin(tile.alias)"
                    >
                      <span class="initials" aria-hidden="true">{{
                        tile.initials
                      }}</span>
                      <span class="name">{{ tile.name }}</span>
                    </button>
                  </li>
                }
              </ul>
            }
          </section>
        }

        <div class="actions">
          @if (inRoom()) {
            <button
              type="button"
              class="secondary"
              data-testid="mic-toggle"
              (click)="toggleMic()"
            >
              {{ micOn() ? text().microphoneOn : text().microphoneOff }}
            </button>
            <button
              type="button"
              class="secondary"
              data-testid="camera-toggle"
              (click)="toggleCamera()"
            >
              {{ cameraOn() ? text().cameraOn : text().cameraOff }}
            </button>
            <button
              type="button"
              class="primary exit"
              data-testid="exit"
              (click)="exit()"
            >
              {{ text().exit }}
            </button>
          } @else {
            @if (!entry().hidden) {
              <button
                type="button"
                class="primary"
                data-testid="entry"
                [disabled]="entry().disabled || starting()"
                (click)="enter(false)"
              >
                {{ entry().label }}
              </button>
            }
            @if (recovery()?.offerAudioOnly) {
              <button
                type="button"
                class="secondary"
                data-testid="audio-only"
                [disabled]="starting()"
                (click)="enter(true)"
              >
                {{ text().joinWithAudioOnly }}
              </button>
            }
            @if (entry().hint) {
              <span class="hint">{{ entry().hint }}</span>
            }
          }
        </div>

        @if (inRoom() && hasDeviceChoice()) {
          <div class="devices">
            @if (devices().cameras.length > 1) {
              <label
                >{{ text().camera }}
                <select
                  data-testid="camera-select"
                  (change)="selectDevice('camera', $event)"
                >
                  @for (d of devices().cameras; track d.id) {
                    <option
                      [value]="d.id"
                      [selected]="d.id === devices().selectedCameraId"
                    >
                      {{ d.label }}
                    </option>
                  }
                </select>
              </label>
            }
            @if (devices().microphones.length > 1) {
              <label
                >{{ text().microphone }}
                <select
                  data-testid="microphone-select"
                  (change)="selectDevice('microphone', $event)"
                >
                  @for (d of devices().microphones; track d.id) {
                    <option
                      [value]="d.id"
                      [selected]="d.id === devices().selectedMicrophoneId"
                    >
                      {{ d.label }}
                    </option>
                  }
                </select>
              </label>
            }
            @if (devices().speakers.length > 1) {
              <label
                >{{ text().speakers }}
                <select
                  data-testid="speaker-select"
                  (change)="selectDevice('speaker', $event)"
                >
                  @for (d of devices().speakers; track d.id) {
                    <option
                      [value]="d.id"
                      [selected]="d.id === devices().selectedSpeakerId"
                    >
                      {{ d.label }}
                    </option>
                  }
                </select>
              </label>
            }
          </div>
        }
      </div>
      <div class="aside"><ng-content /></div>
    </div>
  `,
  styleUrl: './meeting-room.component.scss',
})
export class MeetingRoomComponent {
  private readonly adapter = inject(MEETING_MEDIA_ADAPTER);

  /**
   * Called when Start or Join is pressed: ask the host's authenticated
   * endpoint for the entry. A rejection is shown as a refusal.
   */
  readonly requestEntry = input.required<() => Promise<IMeetingRoomEntry>>();
  /** People in the room now, from the server: "Start" when none, else "Join". */
  readonly presentCount = input<number | undefined>(undefined);
  /** When the room opens; before it the entry is disabled with a countdown. */
  readonly opensAt = input<Date | string | undefined>(undefined);
  /** The current time, from the host; left out, the room ticks each 30 s. */
  readonly now = input<Date | undefined>(undefined);
  /** IANA zone for "Opens at HH:MM"; default: the viewer's own. */
  readonly timeZone = input<string | undefined>(undefined);
  /** The host's own words when this person may not enter. */
  readonly refusal = input<string | undefined>(undefined);
  /** A prominent label such as "TEST" for simulated media. */
  readonly testLabel = input<string | undefined>(undefined);
  /** Recording indicator text from the host, shown while it is set. */
  readonly recordingLabel = input<string | undefined>(undefined);
  /** Product decision pending: the default is camera on. */
  readonly startCameraOn = input(true);
  readonly startMicOn = input(true);
  readonly labels = input<Partial<IMeetingRoomLabels>>({});

  /** The person is in the room. */
  readonly entered = output<void>();
  /** The person left (pressed Exit, or the room ended their session). */
  readonly exited = output<void>();
  readonly failed = output<MeetingMediaFailureReason>();

  private readonly media = viewChild.required<ElementRef<HTMLElement>>('media');
  private readonly ticked = signal(new Date());
  private readonly inBrowser = signal(false);
  private readonly starting = signal(false);
  private readonly entryFailure = signal<MeetingMediaFailureReason | undefined>(
    undefined,
  );
  protected readonly pinned = signal<string | undefined>(undefined);
  private readonly width = signal<number | undefined>(undefined);
  private lastStatus: string | undefined;

  protected readonly text = computed(() => meetingRoomLabels(this.labels()));
  private readonly clock = computed(() => this.now() ?? this.ticked());

  protected readonly connection = computed<MeetingConnectionState>(() => {
    const reason = this.entryFailure();
    return reason ? { status: 'failed', reason } : this.adapter.connection();
  });
  protected readonly inRoom = computed(() =>
    ['joining', 'joined', 'reconnecting'].includes(this.connection().status),
  );
  protected readonly entry = computed(() =>
    meetingEntryModel({
      presentCount: this.presentCount(),
      opensAt: this.opensAt(),
      now: this.clock(),
      timeZone: this.timeZone(),
      refusal: this.refusal(),
      connection: this.connection(),
      labels: this.labels(),
    }),
  );
  protected readonly recovery = computed(() => {
    const c = this.connection();
    return c.status === 'failed'
      ? meetingRecovery(c.reason, this.labels(), this.refusal())
      : undefined;
  });
  protected readonly statusLine = computed(() =>
    meetingStatusLine({
      connection: this.connection(),
      presentCount: this.presentCount(),
      joinedCount: this.adapter.participants().length,
      opensAt: this.opensAt(),
      now: this.clock(),
      timeZone: this.timeZone(),
      refusal: this.refusal(),
      labels: this.labels(),
    }),
  );
  protected readonly layout = computed(() =>
    meetingTileLayout({
      participants: this.adapter.participants(),
      pinnedAlias: this.pinned(),
      width: this.width(),
      labels: this.labels(),
    }),
  );
  protected readonly micOn = this.adapter.micOn;
  protected readonly cameraOn = this.adapter.cameraOn;
  protected readonly devices = this.adapter.devices;
  protected readonly hasDeviceChoice = computed(() => {
    const d = this.devices();
    return (
      d.cameras.length > 1 || d.microphones.length > 1 || d.speakers.length > 1
    );
  });

  constructor() {
    const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    const destroyRef = inject(DestroyRef);
    destroyRef.onDestroy(() => this.adapter.destroy());

    afterNextRender(() => {
      this.inBrowser.set(true);
      if (typeof ResizeObserver === 'undefined') return;
      const ro = new ResizeObserver((entries) => {
        this.width.set(entries[0]?.contentRect.width);
      });
      ro.observe(host);
      destroyRef.onDestroy(() => ro.disconnect());
    });

    // Tick (every 30 s) only while a future opening is on show and the host
    // supplies no clock; the text changes by the minute at most.
    effect((onCleanup) => {
      if (!this.inBrowser() || this.now() || !this.opensAt()) return;
      const timer = setInterval(() => this.ticked.set(new Date()), 30000);
      onCleanup(() => clearInterval(timer));
    });

    // Report arrivals, failures and departures once each.
    effect(() => {
      const c = this.connection();
      if (c.status === this.lastStatus) return;
      const before = this.lastStatus;
      this.lastStatus = c.status;
      if (c.status === 'joined' && before !== 'reconnecting') {
        this.entered.emit();
      } else if (c.status === 'failed') {
        this.failed.emit(c.reason);
      } else if (c.status === 'left') {
        this.exited.emit();
      }
    });

    // Keep the pin only while that person is still in the room.
    effect(() => {
      const alias = this.pinned();
      if (
        alias !== undefined &&
        !this.adapter.participants().some((p) => p.alias === alias)
      ) {
        this.pinned.set(undefined);
        this.adapter.focusParticipant?.(undefined);
      }
    });
  }

  protected async enter(audioOnly: boolean): Promise<void> {
    if (this.starting()) return;
    this.starting.set(true);
    this.entryFailure.set(undefined);
    try {
      let entry: IMeetingRoomEntry;
      try {
        entry = await this.requestEntry()();
      } catch {
        this.entryFailure.set('entry-refused');
        return;
      }
      try {
        // The credential goes straight to the adapter, held in no field.
        await this.adapter.join({
          credential: entry.credential,
          roomUrl: entry.roomUrl,
          roomRef: entry.roomRef,
          startCameraOn: audioOnly ? false : this.startCameraOn(),
          startMicOn: this.startMicOn(),
          container: this.media().nativeElement,
        });
      } catch {
        if (this.adapter.connection().status !== 'failed') {
          this.entryFailure.set('network');
        }
      }
    } finally {
      this.starting.set(false);
    }
  }

  protected async exit(): Promise<void> {
    await this.adapter.leave();
  }

  protected toggleMic(): void {
    this.adapter.setMicOn(!this.adapter.micOn());
  }

  protected toggleCamera(): void {
    this.adapter.setCameraOn(!this.adapter.cameraOn());
  }

  protected pin(alias: string): void {
    const next = this.pinned() === alias ? undefined : alias;
    this.pinned.set(next);
    this.adapter.focusParticipant?.(next);
  }

  protected selectDevice(kind: MeetingDeviceKind, event: Event): void {
    this.adapter.selectDevice(kind, (event.target as HTMLSelectElement).value);
  }
}
