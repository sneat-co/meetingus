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

const (
	zwnj = '\u200c'
	zwj  = '\u200d'
)

// Valid reports a line that is:
//   - valid UTF-8 in NFC form (Normalize it first);
//   - free of control (Cc) and format (Cf) characters (bidi controls,
//     zero-width space, word joiner, BOM, LRM/RLM included), line and
//     paragraph separators, and any other whitespace than the plain space.
//     Two joiners that real names need are allowed in context: a zero-width
//     non-joiner (U+200C) or joiner (U+200D) between two letters (a combining
//     mark, such as a virama, counts as part of the letter before it;
//     Persian, Indic and Malayalam names), and a joiner inside an emoji
//     sequence (between two pictographic symbols);
//   - without a leading or trailing space;
//   - with at least one letter or digit;
//   - at most max grapheme clusters (user-perceived characters) and at most
//     4 x max bytes long (so a "Zalgo" pile of combining marks on a few
//     characters is refused).
func Valid(s string, max int) bool {
	if s == "" || len(s) > 4*max || !utf8.ValidString(s) || !norm.NFC.IsNormalString(s) || strings.TrimSpace(s) != s {
		return false
	}
	rs := []rune(s)
	letter := false
	for i, r := range rs {
		switch {
		case r == zwj || r == zwnj:
			if !joinerOK(rs, i) {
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

// joinerOK: the joiner at i is in a context Valid allows.
func joinerOK(rs []rune, i int) bool {
	if i == 0 || i == len(rs)-1 {
		return false
	}
	if letterSide(rs[i-1]) && unicode.IsLetter(rs[i+1]) {
		return true
	}
	return rs[i] == zwj && emojiJoin(rs, i)
}

// letterSide: a letter, or a combining mark (it belongs to the letter before it).
func letterSide(r rune) bool { return unicode.IsLetter(r) || unicode.IsMark(r) }

// emojiJoin: the zero-width joiner at i sits between two pictographic
// symbols (an emoji modifier or variation selector may precede it).
func emojiJoin(rs []rune, i int) bool {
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
		case (r == zwj || r == zwnj) && joinerOK(rs, i):
			b.WriteRune(r)
		case r == zwj, r == zwnj, unicode.IsSpace(r), unicode.In(r, unicode.Cc, unicode.Cf, unicode.Zl, unicode.Zp):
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

// Cut is s cut on a grapheme cluster boundary to at most max clusters and
// 4 x max bytes (Valid's limits), trimmed of trailing space.
func Cut(s string, max int) string {
	g := uniseg.NewGraphemes(s)
	n, end := 0, 0
	for n < max && g.Next() {
		_, to := g.Positions()
		if to > 4*max {
			break
		}
		end = to
		n++
	}
	return strings.TrimRight(s[:end], " ")
}
