package contract4meetingus

// The one rule for a single line of text that the room or the stream shows:
// a caption, a stream mark, a banner title or subtitle, a participant's
// display name. It lives in the contract so a product needs no other
// meetingus package to check or prepare such a line.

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

// MaxClusterBytes bounds one grapheme cluster, in bytes. The largest
// recommended emoji ZWJ sequences (a kiss or couple with two skin tones,
// e.g. U+1F469 U+1F3FB ZWJ U+2764 U+FE0F ZWJ U+1F48B ZWJ U+1F468 U+1F3FC)
// are 35 bytes; flags are 8, Indic conjuncts well under 20. A "Zalgo" pile
// of combining marks on one character is far above it.
const MaxClusterBytes = 48

// Line caps of the stream and token lines, in grapheme clusters (the
// provider port uses the same values).
const (
	// MaxStreamMarkLen bounds a stream's footer mark.
	MaxStreamMarkLen = 48
	// MaxStreamBannerTitleLen and MaxStreamBannerSubtitleLen bound the
	// lower-third banner's lines.
	MaxStreamBannerTitleLen    = 48
	MaxStreamBannerSubtitleLen = 64
	// MaxStreamQuestionLen bounds the text in a Question focus card.
	MaxStreamQuestionLen = 160
	// MaxDisplayNameLen bounds the display name an entry token carries (the
	// caption limit).
	MaxDisplayNameLen = MaxCaptionLine
)

// bytesPerCluster is the total byte backstop per allowed cluster (a token
// size bound, generous for every real script).
const bytesPerCluster = 32

// ValidLine reports a line that is:
//   - valid UTF-8 in NFC form (NormalizeLine it first);
//   - free of control (Cc) and format (Cf) characters (bidi controls,
//     zero-width space, word joiner, BOM, LRM/RLM included), line and
//     paragraph separators, and any other whitespace than the plain space.
//     Two joiners that real names need are allowed in context: a zero-width
//     non-joiner (U+200C) or joiner (U+200D) between two letters of a script
//     that uses them (joinerScripts: Arabic, Syriac, the Indic scripts and a
//     few more; a combining mark, such as a virama, counts as part of the
//     letter before it), and a joiner inside an emoji sequence (between two
//     pictographic symbols);
//   - without a leading or trailing space;
//   - with at least one letter or digit;
//   - at most max grapheme clusters (user-perceived characters), each at
//     most MaxClusterBytes (so a "Zalgo" pile of combining marks is
//     refused), and at most 32 x max bytes in all.
func ValidLine(s string, max int) bool {
	if s == "" || len(s) > bytesPerCluster*max || !utf8.ValidString(s) || !norm.NFC.IsNormalString(s) || strings.TrimSpace(s) != s {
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
	if !letter {
		return false
	}
	n := 0
	for g := uniseg.NewGraphemes(s); g.Next(); n++ {
		if from, to := g.Positions(); to-from > MaxClusterBytes {
			return false
		}
	}
	return n <= max
}

// joinerOK: the joiner at i is in a context ValidLine allows.
func joinerOK(rs []rune, i int) bool {
	if i == 0 || i == len(rs)-1 {
		return false
	}
	if letterSide(rs[i-1]) && unicode.IsLetter(rs[i+1]) && unicode.In(rs[i-1], joinerScripts...) && unicode.In(rs[i+1], joinerScripts...) {
		return true
	}
	return rs[i] == zwj && emojiJoin(rs, i)
}

// joinerScripts are the scripts whose spelling uses ZWNJ/ZWJ between
// letters (cursive joining or conjunct control). A joiner between letters
// of any other script (Latin "a\u200db") only makes a lookalike line.
var joinerScripts = []*unicode.RangeTable{
	unicode.Arabic, unicode.Syriac, unicode.Nko, unicode.Mongolian,
	unicode.Devanagari, unicode.Bengali, unicode.Gurmukhi, unicode.Gujarati, unicode.Oriya,
	unicode.Tamil, unicode.Telugu, unicode.Kannada, unicode.Malayalam, unicode.Sinhala,
	unicode.Myanmar, unicode.Khmer,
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

// NormalizeLine is s in NFC form ("" for invalid UTF-8).
func NormalizeLine(s string) string {
	if !utf8.ValidString(s) {
		return ""
	}
	return norm.NFC.String(s)
}

// SanitizeLine makes a ValidLine line of at most max grapheme clusters from free
// text (a product's default label): NFC, every character ValidLine refuses
// becomes a space, runs of spaces collapse, the ends are trimmed and the
// line is cut on a grapheme boundary. It returns "" when nothing valid is
// left (no letter or digit).
func SanitizeLine(s string, max int) string {
	s = NormalizeLine(s)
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
	s = CutLine(strings.Join(strings.Fields(b.String()), " "), max)
	if !ValidLine(s, max) {
		return ""
	}
	return s
}

// CutLine is s cut on a grapheme cluster boundary to at most max clusters
// within ValidLine's byte limits: it stops before a cluster over
// MaxClusterBytes or one that would pass 32 x max bytes. The result is
// trimmed of trailing space.
func CutLine(s string, max int) string {
	g := uniseg.NewGraphemes(s)
	n, end := 0, 0
	for n < max && g.Next() {
		from, to := g.Positions()
		if to-from > MaxClusterBytes || to > bytesPerCluster*max {
			break
		}
		end = to
		n++
	}
	return strings.TrimRight(s[:end], " ")
}
