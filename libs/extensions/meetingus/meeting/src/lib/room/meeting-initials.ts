/**
 * Initials for a person's tile: the first character of the first word and
 * of the last word ("Mary Ann Smith" → "MS"), upper-cased; "?" when there
 * is no name. One rule for every tile, the room's people strip and an
 * adapter's own stage alike. A character is a whole grapheme (an emoji with
 * its joiners, a flag, a letter with its combining marks), never half of a
 * surrogate pair; without `Intl.Segmenter` a whole code point.
 */
export function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return '?';
  const first = firstCharacter(words[0]);
  const last = words.length > 1 ? firstCharacter(words[words.length - 1]) : '';
  return (first + last).toUpperCase() || '?';
}

/**
 * Initials of your own name: none when the host had no name for you (empty,
 * or only a word for "you", which is no initial).
 */
export function ownInitials(
  name: string,
  selfLabel: string | undefined,
): string {
  return !name.trim() || isSelfLabel(name, selfLabel) ? '' : initialsOf(name);
}

/**
 * `name` is only a word for you, not a name: the room's own (`labels.you`,
 * passed to adapters as `selfLabel`), or the English "You" a host may still
 * hard-code in a room in another language. Case-insensitive, the same in
 * every locale.
 */
export function isSelfLabel(
  name: string,
  selfLabel: string | undefined,
): boolean {
  const n = name.trim().toLowerCase();
  return !!n && (n === 'you' || n === selfLabel?.trim().toLowerCase());
}

type Segmenter = new (
  locale?: string,
  options?: { granularity: 'grapheme' },
) => { segment(s: string): Iterable<{ segment: string }> };

let graphemes: InstanceType<Segmenter> | null | undefined;

function firstCharacter(text: string): string {
  // A combining mark with nothing to combine with is not an initial.
  const word = text.replace(/^\p{M}+/u, '');
  if (graphemes === undefined) {
    const S = (Intl as unknown as { Segmenter?: Segmenter }).Segmenter;
    graphemes = S ? new S(undefined, { granularity: 'grapheme' }) : null;
  }
  if (graphemes) {
    for (const { segment } of graphemes.segment(word)) return segment;
    return '';
  }
  return Array.from(word)[0] ?? '';
}
