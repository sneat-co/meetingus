import { initialsOf, isSelfLabel, ownInitials } from './meeting-initials';

describe('initialsOf', () => {
  // One rule for every tile (the people strip and an adapter's stage): the
  // first character of the first and of the last word, whole characters
  // only (never half of a surrogate pair, never a lone combining mark).
  it.each([
    ['Sam Hughes', 'SH'],
    ['Mary Ann Smith', 'MS'],
    ['madonna', 'M'],
    ['  ', '?'],
    ['', '?'],
    ['Игорь Петров', 'ИП'],
    ['ёлка Ёж', 'ЁЁ'],
    ['山田 太郎', '山太'],
    ['𠮷野 家', '𠮷家'],
    ['😀 Smile', '😀S'],
    ['👩‍💻 Dev', '👩‍💻D'],
    ['🇮🇪 Ireland', '🇮🇪I'],
    ['Éamon de Valera', 'ÉV'],
    ['Éamon Valera', 'ÉV'],
    ['́ Stray', 'S'],
    ['́', '?'],
    ['ali̇ Kaya', 'AK'],
    ['محمد علي', 'مع'],
  ])('%j gives %j', (name, initials) => {
    expect(initialsOf(name)).toBe(initials);
  });

  it('never yields a lone surrogate', () => {
    for (const name of ['𠮷', '😀', '𝒜lice Bob', 'Bob 𝒜lice']) {
      const out = initialsOf(name);
      expect(out).toBe(out.normalize());
      expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(out)).toBe(false);
      expect(/(^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(out)).toBe(false);
    }
  });
});

describe('isSelfLabel', () => {
  it('is the room word for you, in any case, and the English "You" too', () => {
    expect(isSelfLabel('You', 'You')).toBe(true);
    expect(isSelfLabel(' you ', 'You')).toBe(true);
    expect(isSelfLabel('ВЫ', 'Вы')).toBe(true);
    // A host that still hard-codes "You" in a Russian room.
    expect(isSelfLabel('You', 'Вы')).toBe(true);
    expect(isSelfLabel('You', undefined)).toBe(true);
    expect(isSelfLabel('Youssef', 'You')).toBe(false);
    expect(isSelfLabel('Sam Hughes', 'You')).toBe(false);
    expect(isSelfLabel('', 'You')).toBe(false);
  });
});

describe('ownInitials', () => {
  it('is your initials from your name, or none when the name is only "you"', () => {
    expect(ownInitials('Sam Hughes', 'You')).toBe('SH');
    expect(ownInitials('Вы', 'Вы')).toBe('');
    expect(ownInitials('You', 'Du')).toBe('');
    expect(ownInitials('  ', 'You')).toBe('');
  });
});
