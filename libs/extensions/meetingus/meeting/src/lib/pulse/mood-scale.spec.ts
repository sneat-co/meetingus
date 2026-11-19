import {
  aggregateBars,
  averageEmoji,
  formatAverage,
  isMoodValue,
  MOOD_SCALE,
  moodEmoji,
  moodLabel,
  IMoodAggregate,
} from './mood-scale';

describe('mood-scale', () => {
  it('is the fixed 1–5 emoji scale from the spec', () => {
    expect(MOOD_SCALE.map((o) => o.value)).toEqual([1, 2, 3, 4, 5]);
    expect(MOOD_SCALE.map((o) => o.emoji)).toEqual([
      '😞',
      '😕',
      '😐',
      '🙂',
      '😄',
    ]);
  });

  describe('isMoodValue', () => {
    it('accepts 1..5', () => {
      expect([1, 2, 3, 4, 5].every(isMoodValue)).toBe(true);
    });
    it('rejects out-of-range and non-integers', () => {
      expect(isMoodValue(0)).toBe(false);
      expect(isMoodValue(6)).toBe(false);
      expect(isMoodValue(3.5)).toBe(false);
      expect(isMoodValue('3')).toBe(false);
      expect(isMoodValue(undefined)).toBe(false);
    });
  });

  describe('moodEmoji / moodLabel', () => {
    it('maps a value to its emoji and label', () => {
      expect(moodEmoji(1)).toBe('😞');
      expect(moodEmoji(5)).toBe('😄');
      expect(moodLabel(3)).toBe('Neutral');
    });
    it('returns empty for out-of-range', () => {
      expect(moodEmoji(0)).toBe('');
      expect(moodEmoji(undefined)).toBe('');
      expect(moodLabel(9)).toBe('');
    });
  });

  describe('aggregateBars', () => {
    const agg: IMoodAggregate = {
      submitterCount: 4,
      distribution: { '4': 2, '5': 1, '2': 1 },
      average: 3.75,
    };

    it('returns one bar per scale point in scale order', () => {
      expect(aggregateBars(agg).map((b) => b.value)).toEqual([1, 2, 3, 4, 5]);
    });

    it('fills missing values with zero count/fraction', () => {
      const bars = aggregateBars(agg);
      const one = bars.find((b) => b.value === 1);
      expect(one?.count).toBe(0);
      expect(one?.fraction).toBe(0);
    });

    it('computes fraction of the total submissions', () => {
      const bars = aggregateBars(agg);
      expect(bars.find((b) => b.value === 4)?.count).toBe(2);
      expect(bars.find((b) => b.value === 4)?.fraction).toBeCloseTo(0.5);
    });

    it('is all-zero for an undefined aggregate', () => {
      const bars = aggregateBars(undefined);
      expect(bars).toHaveLength(5);
      expect(bars.every((b) => b.count === 0 && b.fraction === 0)).toBe(true);
    });
  });

  describe('formatAverage', () => {
    it('renders one decimal', () => {
      expect(
        formatAverage({ submitterCount: 3, distribution: {}, average: 3.33 }),
      ).toBe('3.3');
    });
    it('is empty when nobody submitted', () => {
      expect(
        formatAverage({ submitterCount: 0, distribution: {}, average: 0 }),
      ).toBe('');
      expect(formatAverage(undefined)).toBe('');
    });
  });

  describe('averageEmoji', () => {
    it('rounds the average to the nearest scale emoji', () => {
      expect(
        averageEmoji({ submitterCount: 3, distribution: {}, average: 3.75 }),
      ).toBe('🙂');
      expect(
        averageEmoji({ submitterCount: 3, distribution: {}, average: 4.6 }),
      ).toBe('😄');
    });
    it('is empty with no submitters', () => {
      expect(
        averageEmoji({ submitterCount: 0, distribution: {}, average: 0 }),
      ).toBe('');
    });
  });
});
