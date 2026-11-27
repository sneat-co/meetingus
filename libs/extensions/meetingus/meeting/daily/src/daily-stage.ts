import {
  MEETING_MEDIA_ROOT_CLASS,
  initialsOf,
  isSelfLabel,
  ownInitials,
} from '@sneat/extension-meetingus-ui';

/** One connection as the stage draws it. */
export interface IDailyTile {
  /** Daily's session id: one tile per connection. */
  readonly sessionId: string;
  /** The room's key (`IMeetingMediaParticipant.alias`). */
  readonly key: string;
  readonly name: string;
  readonly isLocal: boolean;
  /** Drawn only while it is live (see `trackShown`). */
  readonly video?: MediaStreamTrack;
  /** Played for remote connections only: never your own voice back. */
  readonly audio?: MediaStreamTrack;
  readonly speaking: boolean;
}

interface ITileNodes {
  readonly box: HTMLElement;
  readonly video: HTMLVideoElement;
  readonly placeholder: HTMLElement;
  readonly caption: HTMLElement;
  audio?: HTMLAudioElement;
  videoTrack?: MediaStreamTrack;
  audioTrack?: MediaStreamTrack;
}

/** A play() refused until the person interacts with the page. */
const isAutoplayBlock = (e: unknown): boolean =>
  (e as { name?: unknown } | null)?.name === 'NotAllowedError';

const streamOf = (track: MediaStreamTrack): MediaStream | undefined =>
  typeof MediaStream === 'function' ? new MediaStream([track]) : undefined;

/** Columns for n tiles: 1, 2, 2, 2, 3, 3, 3, 3, 3, 4, 4, 4 … */
export function stageColumns(n: number): number {
  if (n <= 1) return 1;
  if (n <= 4) return 2;
  if (n <= 9) return 3;
  return 4;
}

/**
 * The call drawn as the room asks: ONE root element (class
 * `sneat-meeting-media-root`) holding a tile per connection, its live
 * camera as a muted `<video>` (your own mirrored), a calm placeholder with
 * initials while the camera is off or loading, the name, and a hidden
 * `<audio>` per remote voice. Daily's prebuilt UI is never used.
 */
export class DailyStage {
  readonly root: HTMLElement;
  /**
   * The room's word for your own tile ("You"): a name that is only this
   * word gives your tile no initials (never a "Y").
   */
  selfLabel: string | undefined;
  private readonly tiles = new Map<string, ITileNodes>();
  private sinkId: string | undefined;
  /** Waiting for the person's next press to play voices the browser held back. */
  private unlock: (() => void) | undefined;

  constructor(
    private readonly doc: Document,
    private readonly options: {
      /** Write each name on its tile. */
      readonly names: boolean;
      readonly onPlayFailed: (kind: 'audio' | 'video', error: unknown) => void;
    },
  ) {
    const root = doc.createElement('div');
    root.className = MEETING_MEDIA_ROOT_CLASS;
    root.dataset['provider'] = 'daily';
    // The gutters and an empty cell show the root: a host themes it (and
    // the tiles) with --smr-tiles-bg, --smr-tile-bg and --smr-tile-text
    // (meeting-room-theme.css maps --sneat-meeting-room-tiles[-…]).
    root.style.cssText =
      'display:grid;gap:4px;padding:4px;box-sizing:border-box;' +
      'background:var(--smr-tiles-bg,#000);overflow:hidden;width:100%;' +
      'height:100%';
    this.root = root;
  }

  /** Draws these connections; `focusKey` is shown large. */
  render(list: readonly IDailyTile[], focusKey?: string): void {
    const live = new Set(list.map((t) => t.sessionId));
    for (const [id, nodes] of this.tiles) {
      if (!live.has(id)) this.drop(id, nodes);
    }
    const focus =
      list.length > 1 && focusKey
        ? list.find((t) => t.key === focusKey)
        : undefined;
    const others = focus ? list.filter((t) => t !== focus) : list;
    const style = this.root.style;
    if (focus) {
      style.gridTemplateColumns = `repeat(${Math.max(1, others.length)}, minmax(0, 1fr))`;
      style.gridTemplateRows = '3fr 1fr';
    } else {
      const cols = stageColumns(list.length);
      const rows = Math.max(1, Math.ceil(list.length / cols));
      style.gridTemplateColumns = `repeat(${cols}, minmax(0, 1fr))`;
      style.gridTemplateRows = `repeat(${rows}, minmax(0, 1fr))`;
    }
    const order = focus ? [focus, ...others] : list;
    order.forEach((tile, i) => {
      const nodes = this.tiles.get(tile.sessionId) ?? this.create(tile);
      this.update(nodes, tile);
      nodes.box.style.gridColumn = focus && tile === focus ? '1 / -1' : '';
      if (this.root.children[i] !== nodes.box) {
        this.root.insertBefore(nodes.box, this.root.children[i] ?? null);
      }
    });
  }

  /** The session ids drawn now. */
  drawn(): ReadonlySet<string> {
    return new Set(this.tiles.keys());
  }

  /** Plays remote voices on this output (where the browser allows). */
  setSink(id: string | undefined): void {
    this.sinkId = id;
    for (const nodes of this.tiles.values()) {
      if (nodes.audio) this.applySink(nodes.audio);
    }
  }

  /** Plays again after the root moved (a preview handed to the call). */
  resume(): void {
    for (const nodes of this.tiles.values()) {
      if (nodes.videoTrack) this.play(nodes.video, 'video');
      if (nodes.audio && nodes.audioTrack) this.play(nodes.audio, 'audio');
    }
  }

  /** Lets go of every element and track reference; the root stays empty. */
  clear(): void {
    this.unlock?.();
    for (const [id, nodes] of this.tiles) this.drop(id, nodes);
    this.root.replaceChildren();
    this.root.remove();
  }

  private create(tile: IDailyTile): ITileNodes {
    const doc = this.doc;
    const box = doc.createElement('div');
    box.className = 'sneat-daily-tile';
    box.style.cssText =
      'position:relative;overflow:hidden;border-radius:8px;min-width:0;' +
      'min-height:0;background:var(--smr-tile-bg,#202124);' +
      'color:var(--smr-tile-text,#e8eaed);display:grid;' +
      'place-items:center';
    const video = doc.createElement('video');
    video.autoplay = true;
    video.muted = true;
    video.playsInline = true;
    video.setAttribute('playsinline', '');
    video.setAttribute('aria-hidden', 'true');
    video.style.cssText =
      'position:absolute;inset:0;width:100%;height:100%;object-fit:cover';
    const placeholder = doc.createElement('span');
    placeholder.setAttribute('aria-hidden', 'true');
    placeholder.style.cssText =
      'font:600 clamp(16px,4vmin,40px)/1 system-ui,sans-serif;opacity:.85';
    const caption = doc.createElement('span');
    caption.style.cssText =
      'position:absolute;left:6px;bottom:6px;max-width:calc(100% - 12px);' +
      'padding:2px 6px;border-radius:4px;background:rgba(0,0,0,.55);' +
      'color:#fff;font:500 12px/1.4 system-ui,sans-serif;white-space:nowrap;' +
      'overflow:hidden;text-overflow:ellipsis';
    box.append(placeholder, video, caption);
    const nodes: ITileNodes = { box, video, placeholder, caption };
    this.tiles.set(tile.sessionId, nodes);
    return nodes;
  }

  /** "Sam Hughes (You)"; just "You" when that is the only name. */
  private ownCaption(name: string): string {
    const label = this.selfLabel?.trim();
    const n = name.trim();
    if (!label) return n;
    return !n || isSelfLabel(n, label) ? label : `${n} (${label})`;
  }

  private update(nodes: ITileNodes, tile: IDailyTile): void {
    nodes.box.dataset['alias'] = tile.key;
    nodes.box.dataset['local'] = tile.isLocal ? 'true' : 'false';
    nodes.box.style.boxShadow = tile.speaking ? 'inset 0 0 0 3px #8ab4f8' : '';
    nodes.placeholder.textContent = tile.isLocal
      ? ownInitials(tile.name, this.selfLabel)
      : tile.name.trim()
        ? initialsOf(tile.name)
        : '';
    const caption = tile.isLocal ? this.ownCaption(tile.name) : tile.name;
    nodes.caption.textContent = caption;
    nodes.caption.hidden = !this.options.names || !caption;
    nodes.video.style.transform = tile.isLocal ? 'scaleX(-1)' : '';
    if (tile.video !== nodes.videoTrack) {
      nodes.videoTrack = tile.video;
      this.attach(nodes.video, tile.video, 'video');
    }
    nodes.video.hidden = !tile.video;
    const audio = tile.isLocal ? undefined : tile.audio;
    if (audio !== nodes.audioTrack) {
      nodes.audioTrack = audio;
      if (audio) {
        if (!nodes.audio) {
          nodes.audio = this.doc.createElement('audio');
          nodes.audio.autoplay = true;
          nodes.audio.hidden = true;
          this.applySink(nodes.audio);
          nodes.box.append(nodes.audio);
        }
        this.attach(nodes.audio, audio, 'audio');
      } else if (nodes.audio) {
        this.attach(nodes.audio, undefined, 'audio');
      }
    }
  }

  /** Never throws: one element that cannot play must not stop the call. */
  private attach(
    el: HTMLMediaElement,
    track: MediaStreamTrack | undefined,
    kind: 'audio' | 'video',
  ): void {
    try {
      el.srcObject = track ? (streamOf(track) ?? null) : null;
    } catch (e) {
      this.options.onPlayFailed(kind, e);
      return;
    }
    if (track) this.play(el, kind);
  }

  private play(el: HTMLMediaElement, kind: 'audio' | 'video'): void {
    try {
      const p = el.play?.();
      if (p && typeof p.catch === 'function') {
        p.catch((e) => {
          this.options.onPlayFailed(kind, e);
          if (kind === 'audio' && isAutoplayBlock(e)) this.playOnNextPress();
        });
      }
    } catch (e) {
      this.options.onPlayFailed(kind, e);
    }
  }

  /**
   * The browser would not start a voice without a press (strict autoplay,
   * as iOS Safari): on the person's next press or key, play every voice
   * again, once. Without it they could sit in a call hearing nobody.
   */
  private playOnNextPress(): void {
    if (this.unlock) return;
    const again = () => {
      this.unlock?.();
      for (const nodes of this.tiles.values()) {
        if (nodes.audio && nodes.audioTrack) this.play(nodes.audio, 'audio');
      }
    };
    const events = ['pointerdown', 'keydown'] as const;
    for (const e of events) {
      this.doc.addEventListener(e, again, { capture: true });
    }
    this.unlock = () => {
      this.unlock = undefined;
      for (const e of events) {
        this.doc.removeEventListener(e, again, { capture: true });
      }
    };
  }

  private applySink(el: HTMLAudioElement): void {
    const sinkable = el as HTMLAudioElement & {
      setSinkId?: (id: string) => Promise<void>;
    };
    if (!this.sinkId || typeof sinkable.setSinkId !== 'function') return;
    sinkable
      .setSinkId(this.sinkId)
      .catch((e) => this.options.onPlayFailed('audio', e));
  }

  private drop(id: string, nodes: ITileNodes): void {
    this.attach(nodes.video, undefined, 'video');
    if (nodes.audio) this.attach(nodes.audio, undefined, 'audio');
    nodes.box.remove();
    this.tiles.delete(id);
  }
}
