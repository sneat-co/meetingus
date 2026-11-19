// Package line4meetingus is the one rule for a single line of text that the
// room or the stream shows: a caption, a stream mark, a banner title or
// subtitle, a participant's display name.
package line4meetingus

import (
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/rivo/uniseg"
	"golang.org/x/text/unicode/norm"
)

const zwj = '\u200d'

// Valid reports a line that is:
//   - valid UTF-8 in NFC form (Normalize it first);
//   - free of control (Cc) and format (Cf) characters, line and paragraph
//     separators, and any other whitespace than the plain space; a zero-width
//     joiner is allowed only inside an emoji sequence (between two
//     pictographic symbols, as in a family or profession emoji);
//   - without a leading or trailing space;
//   - with at least one letter or digit;
//   - at most max grapheme clusters (user-perceived characters) long.
func Valid(s string, max int) bool {
	if s == "" || !utf8.ValidString(s) || !norm.NFC.IsNormalString(s) || strings.TrimSpace(s) != s {
		return false
	}
	rs := []rune(s)
	letter := false
	for i, r := range rs {
		switch {
		case r == zwj:
			if !emojiJoin(rs, i) {
				return false
			}
		case r == ' ':
		case unicode.IsSpace(r), unicode.In(r, unicode.Cc, unicode.Cf, unicode.Zl, unicode.Zp):
			return false
		case unicode.IsLetter(r), unicode.IsDigit(r), unicode.IsNumber(r):
			letter = true
		}
	}
	return letter && uniseg.GraphemeClusterCount(s) <= max
}

// emojiJoin: the zero-width joiner at i sits between two pictographic
// symbols (an emoji modifier or variation selector may precede it).
func emojiJoin(rs []rune, i int) bool {
	if i == 0 || i == len(rs)-1 {
		return false
	}
	prev := rs[i-1]
	if prev == '\ufe0f' && i >= 2 {
		prev = rs[i-2]
	}
	return unicode.In(prev, unicode.So, unicode.Sk) && unicode.Is(unicode.So, rs[i+1])
}

// Normalize is s in NFC form ("" for invalid UTF-8).
func Normalize(s string) string {
	if !utf8.ValidString(s) {
		return ""
	}
	return norm.NFC.String(s)
}

// Sanitize makes a Valid line of at most max grapheme clusters from free
// text (a product's default label): NFC, every character Valid refuses
// becomes a space, runs of spaces collapse, the ends are trimmed and the
// line is cut on a grapheme boundary. It returns "" when nothing valid is
// left (no letter or digit).
func Sanitize(s string, max int) string {
	s = Normalize(s)
	rs := []rune(s)
	var b strings.Builder
	for i, r := range rs {
		switch {
		case r == zwj && emojiJoin(rs, i):
			b.WriteRune(r)
		case r == zwj, unicode.IsSpace(r), unicode.In(r, unicode.Cc, unicode.Cf, unicode.Zl, unicode.Zp):
			b.WriteRune(' ')
		default:
			b.WriteRune(r)
		}
	}
	s = Cut(strings.Join(strings.Fields(b.String()), " "), max)
	if !Valid(s, max) {
		return ""
	}
	return s
}

// Cut is s cut to at most max grapheme clusters, trimmed of trailing space.
func Cut(s string, max int) string {
	g := uniseg.NewGraphemes(s)
	n, end := 0, 0
	for n < max && g.Next() {
		_, end = g.Positions()
		n++
	}
	return strings.TrimRight(s[:end], " ")
}
