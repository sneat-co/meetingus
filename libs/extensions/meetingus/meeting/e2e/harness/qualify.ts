// Manual Daily qualification page (dev only, never shipped): the REAL room
// component with the REAL `DailyRoomAdapter` and the real daily-js, fed by a
// room URL and a meeting token pasted here. See ../../docs/daily-qualification.md.
//   node node_modules/vite/bin/vite.js --config libs/extensions/meetingus/meeting/e2e/harness/vite.config.mts
//   then open http://127.0.0.1:4291/qualify.html in two browsers.
// The token stays in this page's memory: never in the URL, storage or the log.
import '../../styles/meeting-room-theme.css';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  signal,
} from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import { DailyRoomAdapter } from '@sneat/extension-meetingus-ui/daily';
// Internal to the daily entry (not exported).
import { dailyRoomUrl, redact } from '../../daily/src/daily-mapping';
import {
  IMeetingRoomEntry,
  MEETING_MEDIA_ADAPTER_FACTORY,
  MEETING_ROOM_LABELS_EN,
  MeetingEndingExplanation,
  MeetingEntryError,
  MeetingMediaAdapter,
  MeetingRoomComponent,
} from '../../src/lib/room';

document.body.style.cssText = 'margin:0;font-family:system-ui,sans-serif';

interface ILine {
  readonly at: string;
  readonly text: string;
}

/** What a JWT-shaped token says about itself; the token itself is never shown. */
function claims(token: string): Record<string, unknown> | undefined {
  try {
    const part = token.split('.')[1];
    if (!part) return undefined;
    const json = atob(part.replace(/-/g, '+').replace(/_/g, '/'));
    const c = JSON.parse(json) as Record<string, unknown>;
    const keep = [
      'r',
      'room_name',
      'ud',
      'user_id',
      'u',
      'user_name',
      'exp',
      'nbf',
      'o',
      'is_owner',
    ];
    return Object.fromEntries(
      Object.entries(c).filter(([k]) => keep.includes(k)),
    );
  } catch {
    return undefined;
  }
}

const log = signal<readonly ILine[]>([]);
const note = (text: string) =>
  log.update((l) => [
    ...l.slice(-199),
    { at: new Date().toISOString().slice(11, 23), text },
  ]);
let current: MeetingMediaAdapter | undefined;

@Component({
  selector: 'harness-qualify',
  imports: [MeetingRoomComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [
    {
      provide: MEETING_MEDIA_ADAPTER_FACTORY,
      useValue: () => {
        const a = new DailyRoomAdapter({
          logger: {
            logError: (e, m) => note(`LOG ${m}: ${redact(String(e))}`),
          },
          participantName: (p) =>
            p.providerName || (p.isLocal ? 'You' : `Guest ${p.key.slice(-4)}`),
        });
        current = a;
        note('adapter created (no call object yet)');
        return a;
      },
    },
  ],
  template: `
    <main>
      <h1>Daily qualification</h1>
      <p class="hint">
        Dev only. Paste a Daily room URL and a meeting token for it, then Start
        or Join below. The token is kept in this page only; paste a fresh one
        before Try again or Rejoin when the old one has expired.
      </p>
      <form (submit)="$event.preventDefault()">
        <label>
          Room URL
          <input
            name="room"
            data-testid="q-room"
            [value]="roomUrl()"
            (input)="roomUrl.set(value($event))"
            placeholder="https://your-domain.daily.co/room-name"
            autocomplete="off"
            spellcheck="false"
          />
        </label>
        <label>
          Meeting token
          <input
            name="token"
            data-testid="q-token"
            type="password"
            (input)="token.set(value($event))"
            autocomplete="off"
            spellcheck="false"
          />
        </label>
        <label class="row">
          <input
            type="checkbox"
            [checked]="cameraOn()"
            (change)="cameraOn.set(checked($event))"
          />
          Camera on at entry
        </label>
        <label class="row">
          <input
            type="checkbox"
            [checked]="micOn()"
            (change)="micOn.set(checked($event))"
          />
          Microphone on at entry
        </label>
        <label>
          When Daily ejects without saying why, the host answers
          <select data-testid="q-explain" (change)="explain.set(value($event))">
            <option value="">nothing (no explainEnding)</option>
            <option value="ended">
              ended (room closed or its time ran out)
            </option>
            <option value="removed">removed (entry revoked)</option>
            <option value="unknown">unknown (still open to them)</option>
          </select>
        </label>
      </form>
      <dl class="facts" data-testid="q-facts">
        <dt>Room URL accepted</dt>
        <dd>{{ urlOk() ? 'yes' : 'no: only https://*.daily.co/ROOM-NAME' }}</dd>
        <dt>Token claims</dt>
        <dd>{{ tokenFacts() }}</dd>
        <dt>Secure context</dt>
        <dd>{{ secure }}</dd>
        <dt>Adapter state</dt>
        <dd data-testid="q-state">{{ state() }}</dd>
      </dl>
      <sneat-meeting-room
        [labels]="labels"
        [requestEntry]="requestEntry"
        [startCameraOn]="cameraOn()"
        [startMicOn]="micOn()"
        [explainEnding]="explainEnding()"
        testLabel="QUALIFICATION"
        (entered)="note('room: entered')"
        (exited)="note('room: exited ' + $event.cause)"
        (failed)="
          note(
            'room: failed ' +
              $event.reason +
              ($event.message ? ' ' + $event.message : '')
          )
        "
        (cancelled)="note('room: cancelled ' + $event.stage)"
        (back)="note('room: back')"
      />
      <h2>Log</h2>
      <button type="button" (click)="snapshot()">Record participants</button>
      <button type="button" (click)="copyLog()">Copy log</button>
      <ol class="log" data-testid="q-log">
        @for (line of log(); track $index) {
          <li>
            <time>{{ line.at }}</time> {{ line.text }}
          </li>
        }
      </ol>
    </main>
  `,
  styles: `
    main {
      max-width: 1100px;
      margin: 0 auto;
      padding: 16px;
    }
    form {
      display: grid;
      gap: 8px;
      margin-bottom: 12px;
    }
    label {
      display: grid;
      gap: 4px;
      font-size: 14px;
    }
    label.row {
      display: flex;
      align-items: center;
      gap: 8px;
    }
    input:not([type='checkbox']) {
      font: inherit;
      padding: 8px;
      min-width: 0;
    }
    .hint {
      color: #555;
      font-size: 14px;
    }
    .facts {
      display: grid;
      grid-template-columns: max-content 1fr;
      gap: 4px 12px;
      font-size: 13px;
    }
    .facts dd {
      margin: 0;
      overflow-wrap: anywhere;
      font-family: ui-monospace, monospace;
    }
    .log {
      font:
        12px/1.5 ui-monospace,
        monospace;
      max-height: 320px;
      overflow: auto;
    }
    .log time {
      color: #777;
    }
  `,
})
class QualifyComponent {
  protected readonly labels = MEETING_ROOM_LABELS_EN;
  protected readonly log = log;
  protected readonly note = note;
  protected readonly roomUrl = signal(
    new URLSearchParams(location.search).get('room') ?? '',
  );
  protected readonly token = signal('');
  protected readonly cameraOn = signal(true);
  protected readonly micOn = signal(true);
  protected readonly explain = signal('');
  protected readonly explainEnding = computed(() => {
    const answer = this.explain() as MeetingEndingExplanation | '';
    if (!answer) return undefined;
    return async () => {
      note(`room asked why the call ended: answering ${answer}`);
      return answer;
    };
  });
  protected readonly secure = String(window.isSecureContext);
  protected readonly urlOk = computed(() => !!dailyRoomUrl(this.roomUrl()));
  private readonly tick = signal(0);
  protected readonly tokenFacts = computed(() => {
    this.tick();
    const c = claims(this.token());
    if (!c) return this.token() ? 'not a JWT' : '(none)';
    const exp = typeof c['exp'] === 'number' ? c['exp'] : undefined;
    const left = exp ? Math.round(exp - Date.now() / 1000) : undefined;
    return `${JSON.stringify(c)}${left !== undefined ? ` · ${left} s left` : ''}`;
  });
  protected readonly state = signal('idle');

  constructor() {
    setInterval(() => {
      this.tick.update((n) => n + 1);
      const s = current?.connection();
      const text = s
        ? `${s.status}${'reason' in s ? ` ${s.reason}` : ''}${'cause' in s && s.cause ? ` ${s.cause}` : ''} · quality ${current?.connectionQuality?.() ?? '-'} · ${current?.participants().length ?? 0} people`
        : 'idle';
      if (text !== this.state()) {
        this.state.set(text);
        note(`state: ${text}`);
      }
    }, 250);
  }

  /** The token the last entry handed out (kept only to compare). */
  private lastToken = '';

  protected readonly requestEntry = async (): Promise<IMeetingRoomEntry> => {
    const credential = this.token().trim();
    const roomUrl = this.roomUrl().trim();
    note(`entry asked: token ${credential ? 'present' : 'missing'}`);
    if (!credential || !roomUrl) {
      throw new MeetingEntryError(
        'entry-refused',
        'Paste a room URL and a token first.',
        true,
      );
    }
    // A real host mints a fresh token for every entry, so the room's one
    // silent retry after an expired entry gets a new one. This page cannot
    // mint: it refuses to hand out the same expired token again (a token
    // that worked may still be reused, for Q2).
    const s = current?.connection();
    if (
      credential === this.lastToken &&
      s?.status === 'failed' &&
      s.reason === 'entry-expired'
    ) {
      note('entry refused here: that token has expired; paste a fresh one');
      throw new MeetingEntryError(
        'entry-expired',
        'That token has expired. Paste a fresh one, then Try again.',
        true,
      );
    }
    this.lastToken = credential;
    return { credential, roomUrl };
  };

  protected value(e: Event): string {
    return (e.target as HTMLInputElement).value;
  }

  protected checked(e: Event): boolean {
    return (e.target as HTMLInputElement).checked;
  }

  protected snapshot(): void {
    note(`participants: ${JSON.stringify(current?.participants() ?? [])}`);
    note(`devices: ${JSON.stringify(current?.devices() ?? {})}`);
  }

  protected copyLog(): void {
    const text = this.log()
      .map((l) => `${l.at} ${l.text}`)
      .join('\n');
    void navigator.clipboard?.writeText(redact(text, [this.token()]));
  }
}

bootstrapApplication(QualifyComponent).catch((e) => console.error(e));
