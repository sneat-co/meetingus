// Pure, unit-testable helpers for the Moodometer pulse step: the 1–5 emoji mood
// scale and the anonymous-aggregate formatting. No Angular, no I/O — so the same
// scale/formatting can be reused across transports and tested in isolation.
//
// The scale mirrors the feature spec (rituals/moodometer-step) resolved
// decision: 😞1 😕2 😐3 🙂4 😄5.

// MoodValue is the closed 1..5 domain of a mood pulse.
export type MoodValue = 1 | 2 | 3 | 4 | 5;

// IMoodOption is one selectable point on the emoji scale.
export interface IMoodOption {
  readonly value: MoodValue;
  readonly emoji: string;
  readonly label: string;
}

// MOOD_SCALE is the fixed, ordered 1–5 emoji scale (spec resolved decision).
export const MOOD_SCALE: readonly IMoodOption[] = [
  { value: 1, emoji: '😞', label: 'Very unhappy' },
  { value: 2, emoji: '😕', label: 'Unhappy' },
  { value: 3, emoji: '😐', label: 'Neutral' },
  { value: 4, emoji: '🙂', label: 'Happy' },
  { value: 5, emoji: '😄', label: 'Very happy' },
];

// isMoodValue is a type guard for the closed 1..5 domain.
export function isMoodValue(v: unknown): v is MoodValue {
  return v === 1 || v === 2 || v === 3 || v === 4 || v === 5;
}

// moodEmoji returns the emoji for a value, or an empty string for out-of-range.
export function moodEmoji(value: number | undefined): string {
  return MOOD_SCALE.find((o) => o.value === value)?.emoji ?? '';
}

// moodLabel returns the label for a value, or an empty string for out-of-range.
export function moodLabel(value: number | undefined): string {
  return MOOD_SCALE.find((o) => o.value === value)?.label ?? '';
}

// IMoodAggregate mirrors the backend get_mood_pulse_aggregate response: an
// anonymous roll-up — a per-value count distribution, the average, and the
// number of submitters — never any individual identity.
export interface IMoodAggregate {
  readonly submitterCount: number;
  readonly distribution: Readonly<Record<string, number>>;
  readonly average: number;
}

// IMoodBar is one row of the rendered distribution: the scale option, the raw
// count for that value, and its share (0..1) of all submissions.
export interface IMoodBar extends IMoodOption {
  readonly count: number;
  readonly fraction: number;
}

// aggregateBars turns an anonymous aggregate into one bar per scale point (1..5,
// in scale order), each with its count and fraction-of-total. Missing values
// count as zero, so the shape is always the full 5-row scale — stable to render.
export function aggregateBars(
  aggregate: IMoodAggregate | undefined,
): IMoodBar[] {
  const distribution = aggregate?.distribution ?? {};
  const total = MOOD_SCALE.reduce(
    (sum, o) => sum + (distribution[String(o.value)] || 0),
    0,
  );
  return MOOD_SCALE.map((o) => {
    const count = distribution[String(o.value)] || 0;
    return { ...o, count, fraction: total > 0 ? count / total : 0 };
  });
}

// formatAverage renders the aggregate average to one decimal place (e.g. 3.33 ->
// "3.3"). Returns an empty string when there are no submitters, so the caller can
// hide the average until at least one pulse exists.
export function formatAverage(aggregate: IMoodAggregate | undefined): string {
  if (!aggregate || aggregate.submitterCount <= 0) {
    return '';
  }
  return aggregate.average.toFixed(1);
}

// averageEmoji returns the emoji nearest the aggregate average (rounded to the
// closest scale point), or an empty string when there are no submissions.
export function averageEmoji(aggregate: IMoodAggregate | undefined): string {
  if (!aggregate || aggregate.submitterCount <= 0) {
    return '';
  }
  const rounded = Math.min(5, Math.max(1, Math.round(aggregate.average)));
  return moodEmoji(rounded);
}
