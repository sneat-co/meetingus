import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
} from '@angular/core';
import {
  IMeetingMediaDevices,
  MeetingDeviceKind,
} from './meeting-media-adapter';
import { IMeetingRoomLabelsResolved } from './meeting-room-view';
import { MeetingRoomSettingsComponent } from './meeting-room-settings.component';
import { MEETING_TEST_SOUND } from './meeting-test-sound';
import { MeetingRoomSwitchComponent } from './meeting-room-switch.component';
import { MeetingRoomCheckDoneComponent } from './meeting-room-check-done.component';

let nextId = 0;

/** A level at or above this (0 to 1) counts as the microphone having heard the person. */
export const MEETING_CHECK_HEARD_LEVEL = 0.05;
/** How long the check waits for a sound before it suggests another microphone. */
export const MEETING_CHECK_QUIET_MS = 8000;

/**
 * The setup check before joining ("Check your camera and mic"); internal to
 * the room. Closed, it is the invitation with its short why. Open (the
 * room's preview is showing above it), it shows what the person will join
 * with: Camera and Microphone switches bound to the room's one choice
 * recorder, the microphone's live level, the device pickers, a test sound
 * for the speakers, and "All set" once the picture and the level were seen.
 */
@Component({
  selector: 'sneat-meeting-room-check',
  imports: [
    MeetingRoomSettingsComponent,
    MeetingRoomSwitchComponent,
    MeetingRoomCheckDoneComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '[attr.data-open]': "open() ? '' : null",
    '[attr.data-all-set]': "allSet() ? '' : null",
  },
  template: `
    @if (!open()) {
      <div class="invite" data-testid="check-invite">
        <p class="title" [id]="titleId">{{ labels().checkSetupTitle }}</p>
        <p class="why">{{ labels().checkSetupWhy }}</p>
        @if (labels().checkSetupFact) {
          <p class="fact" data-testid="check-fact">
            {{ labels().checkSetupFact }}
          </p>
        }
        @if (!busy()) {
          <button
            type="button"
            class="toggle"
            [class.primary]="primary()"
            data-testid="preview-toggle"
            aria-expanded="false"
            [attr.aria-describedby]="titleId"
            (click)="toggle.emit()"
          >
            {{ toggleLabel() }}
          </button>
        }
      </div>
    } @else {
      <ul class="rows" data-testid="check-panel">
        <li data-testid="check-camera">
          <svg class="icon" aria-hidden="true" focusable="false">
            <use [attr.href]="camera() ? '#smr-cam' : '#smr-cam-off'" />
          </svg>
          <span class="what">
            <span class="name">{{ labels().camera }}</span>
            <span class="state" [attr.data-ok]="pictureShown() ? '' : null">
              {{
                pictureShown()
                  ? labels().checkWorking
                  : labels().waitingForCamera
              }}
            </span>
          </span>
          <button
            type="button"
            sneatMeetingRoomSwitch
            class="switch"
            data-testid="check-camera-switch"
            [on]="camera()"
            [label]="labels().camera"
            [onWord]="labels().switchOn"
            [offWord]="labels().switchOff"
            (click)="cameraChange.emit(!camera())"
          ></button>
          <sneat-meeting-room-settings
            class="pick"
            [devices]="devices()"
            [labels]="labels()"
            [all]="true"
            [quiet]="true"
            only="camera"
            (selected)="selectDevice.emit($event)"
          />
          @if (!camera()) {
            <p class="sub" data-testid="check-camera-off">
              {{ cameraOffNote() }}
            </p>
          }
        </li>
        <li data-testid="check-mic">
          <svg class="icon" aria-hidden="true" focusable="false">
            <use [attr.href]="mic() ? '#smr-mic' : '#smr-mic-off'" />
          </svg>
          <span class="what">
            <span class="name">{{ labels().microphone }}</span>
            @if (levelSupported()) {
              <span
                class="state"
                [attr.data-ok]="heard() ? '' : null"
                data-testid="check-mic-state"
              >
                {{ heard() ? labels().checkWorking : labels().checkMicSay }}
              </span>
            }
          </span>
          <button
            type="button"
            sneatMeetingRoomSwitch
            class="switch"
            data-testid="check-mic-switch"
            [on]="mic()"
            [label]="labels().microphone"
            [onWord]="labels().switchOn"
            [offWord]="labels().switchOff"
            (click)="micChange.emit(!mic())"
          ></button>
          <sneat-meeting-room-settings
            class="pick"
            [devices]="devices()"
            [labels]="labels()"
            [all]="true"
            [quiet]="true"
            only="microphone"
            (selected)="selectDevice.emit($event)"
          />
          @if (levelSupported()) {
            <span
              class="meter"
              role="meter"
              aria-valuemin="0"
              aria-valuemax="100"
              [attr.aria-valuenow]="shownLevel()"
              [attr.aria-label]="labels().micLevel"
              data-testid="check-level"
            >
              <span class="fill" [style.transform]="levelScale()"></span>
            </span>
          }
          @if (!mic()) {
            <p class="sub" data-testid="check-mic-off">
              {{ labels().checkJoinMuted }}
            </p>
          } @else if (quiet()) {
            <p class="sub" data-testid="check-mic-quiet">
              {{ labels().checkMicQuiet }}
            </p>
          }
        </li>
        <li data-testid="check-speaker">
          <svg class="icon" aria-hidden="true" focusable="false">
            <path
              d="M4 9v6h4l5 4V5L8 9H4Zm12.5-.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12"
            />
          </svg>
          <span class="what">
            <span class="name">{{ labels().speakers }}</span>
          </span>
          <button
            type="button"
            class="sound"
            data-testid="check-sound"
            [attr.aria-busy]="playing() ? 'true' : null"
            [disabled]="playing()"
            (click)="play()"
          >
            {{ playing() ? labels().playingTestSound : labels().playTestSound }}
          </button>
          <sneat-meeting-room-settings
            class="pick"
            [devices]="devices()"
            [labels]="labels()"
            [all]="true"
            [quiet]="true"
            only="speaker"
            (selected)="selectDevice.emit($event)"
          />
          @if (played()) {
            <p class="sub" data-testid="check-sound-hint">
              {{ labels().testSoundHint }}
            </p>
          }
        </li>
      </ul>
      <div class="foot">
        <p
          sneatMeetingRoomCheckDone
          data-testid="all-set"
          [text]="allSetText()"
        ></p>
        @if (!busy()) {
          <button
            type="button"
            class="toggle"
            [class.primary]="primary()"
            data-testid="preview-toggle"
            aria-expanded="true"
            (click)="toggle.emit()"
          >
            {{ toggleLabel() }}
          </button>
        }
      </div>
    }
  `,
  styleUrl: './meeting-room-check.component.scss',
})
export class MeetingRoomCheckComponent {
  private readonly testSound = inject(MEETING_TEST_SOUND);

  readonly labels = input.required<IMeetingRoomLabelsResolved>();
  /** The check is running (the room's preview is asked for or showing). */
  readonly open = input(false);
  /** The preview's picture is showing. */
  readonly pictureShown = input(false);
  /** The microphone's level, 0 to 1 (`undefined`: not measured yet). */
  readonly level = input<number | undefined>(undefined);
  /** The adapter measures the microphone (`micLevel`). */
  readonly levelSupported = input(false);
  /** What the person will join with (the room's choice, else the host's defaults). */
  readonly mic = input(true);
  readonly camera = input(true);
  readonly devices = input.required<IMeetingMediaDevices>();
  /** An entry is on its way: the check stays, without its toggle. */
  readonly busy = input(false);
  readonly toggleLabel = input('');
  /** Nothing to join yet (the countdown): the check is the main thing to do. */
  readonly primary = input(false);
  /** What joining with the camera off means, in the call's own words. */
  readonly cameraOffNote = input('');

  readonly toggle = output<void>();
  readonly micChange = output<boolean>();
  readonly cameraChange = output<boolean>();
  readonly selectDevice = output<{ kind: MeetingDeviceKind; id: string }>();

  protected readonly titleId = `smr-check-${nextId++}`;
  /** The microphone's level crossed `MEETING_CHECK_HEARD_LEVEL` during this check. */
  protected readonly heard = signal(false);
  /** Nothing heard for `MEETING_CHECK_QUIET_MS` since the picture showed. */
  protected readonly quiet = signal(false);
  protected readonly playing = signal(false);
  protected readonly played = signal(false);

  /** Speech is quiet on a linear scale: a square root shows it as movement. */
  protected readonly shownLevel = computed(() =>
    Math.round(Math.min(1, Math.sqrt(this.level() ?? 0) * 1.5) * 100),
  );
  protected readonly levelScale = computed(
    () => `scaleX(${this.shownLevel() / 100})`,
  );
  /** All set, and what the call starts with when a switch is off. */
  protected readonly allSetText = computed(() => {
    if (!this.allSet()) return '';
    const l = this.labels();
    const off =
      !this.mic() && !this.camera()
        ? l.checkJoinBothOff
        : !this.mic()
          ? l.checkJoinMuted
          : !this.camera()
            ? l.checkJoinCameraOff
            : '';
    return off ? `${l.checkAllSet} ${off}` : l.checkAllSet;
  });
  protected readonly allSet = computed(
    () =>
      this.open() &&
      this.pictureShown() &&
      (this.heard() || !this.levelSupported()),
  );

  constructor() {
    effect(() => {
      const open = this.open();
      const level = this.level() ?? 0;
      untracked(() => {
        if (!open) {
          this.heard.set(false);
          this.quiet.set(false);
          this.played.set(false);
        } else if (level >= MEETING_CHECK_HEARD_LEVEL) {
          this.heard.set(true);
          this.quiet.set(false);
        }
      });
    });
    effect((onCleanup) => {
      if (!this.open() || !this.pictureShown() || !this.levelSupported()) {
        return;
      }
      if (untracked(this.heard)) return;
      const timer = setTimeout(() => {
        if (!this.heard()) this.quiet.set(true);
      }, MEETING_CHECK_QUIET_MS);
      onCleanup(() => clearTimeout(timer));
    });
  }

  protected async play(): Promise<void> {
    if (this.playing()) return;
    this.playing.set(true);
    try {
      await this.testSound(this.devices().selectedSpeakerId);
    } catch {
      // No sound could be played: the hint says what to try.
    } finally {
      this.playing.set(false);
      this.played.set(true);
    }
  }
}
