package contract4meetingus

import (
	"strings"
	"testing"
)

func TestValidLine(t *testing.T) {
	for _, s := range []string{
		"a", "Alex, AskStage host", "Dr. O'Brien — host", "7", "Zoë Ångström", "👩\u200d💻 Alex", "👨🏽\u200d💻 dev", "❤\ufe0f\u200d🔥 fan",
		strings.Repeat("ä", 48), strings.Repeat("🇺🇦", 24) + " Ana", "e\u0301x",
		// 48 Devanagari clusters (consonant + vowel sign), 288 bytes. uniseg
		// v0.4.7 follows Unicode 15.0, which breaks a conjunct after its
		// virama, so a conjunct counts as two clusters.
		strings.Repeat("\u0915\u093f", 48),
		"👩🏻\u200d❤\ufe0f\u200d💋\u200d👨🏼 Ana", // a 35-byte kiss sequence with skin tones
		"👨\u200d👩\u200d👧\u200d👦 family",
		// real names that need a joiner
		"علی\u200cرضا",            // Persian (Alireza), ZWNJ between letters
		"प्रिया शर्मा",            // Hindi (Priya Sharma), viramas
		"കാര്\u200dത്തിക്",        // Malayalam (Karthik), ZWJ after a virama
		"🧑🏽\u200d⚕\ufe0f Dr. Ana", // emoji profession sequence
		"\u0915\u200d\u0937",      // Devanagari letters around a ZWJ
	} {
		s = NormalizeLine(s)
		if !ValidLine(s, 48) {
			t.Errorf("%q refused", s)
		}
	}
	for _, s := range []string{
		"", " a", "a ", "a\nb", "a\tb", "a\u2028b", "a\u2029b", "\xff", "e\u0301", // NFD
		"a\u202eb", "a\u202ab", "a\u2066b\u2069", "a\u200bb", "a\u2060b", "a\ufeffb", "a\u200eb", "a\u200fb",
		"\u200d👩", "👩\u200d", "a\u200db", "a\u200cb", "a\u200c1", "1\u200cb", "\u0628\u200cb", "\u200cab", "a\u200d🔥", "a\u00a0b", "!!!", "🎙\ufe0f",
		strings.Repeat("a", 49), strings.Repeat("🇺🇦", 49), strings.Repeat("कि", 49),
		"Z" + strings.Repeat("\u0300\u0301\u0302", 30) + "algo", // Zalgo: over 30 marks is not even NFC
		"Zq" + strings.Repeat("\u0300", 25) + "x",               // Zalgo: NFC, but one 51-byte cluster
	} {
		if ValidLine(s, 48) {
			t.Errorf("%q accepted", s)
		}
	}
}

func TestSanitizeAndCutLine(t *testing.T) {
	for in, want := range map[string]string{
		"  Alex \n Smith\t":             "Alex Smith",
		"a\u2028b\u0007c\u202ed":        "a b c d",
		"\xff":                          "",
		"!!!":                           "",
		"e\u0301te":                     "éte",
		"👩\u200d💻 Alex":                 "👩\u200d💻 Alex",
		strings.Repeat("x", 47) + " yy": strings.Repeat("x", 47),
		strings.Repeat("🇺🇦", 50) + "a":  "",
		"a" + strings.Repeat("🇺🇦", 50):  "a" + strings.Repeat("🇺🇦", 47),
		"Ana Z" + strings.Repeat("\u0300", 30) + "algo": "Ana",
		"a\u200db":     "a b",
		"علی\u200cرضا": "علی\u200cرضا",
		"a\u200c1 b":   "a 1 b",
		"Z" + strings.Repeat("\u0300", 300) + " Ana": "",
	} {
		if got := SanitizeLine(in, 48); got != want {
			t.Errorf("%q -> %q, want %q", in, got, want)
		}
	}
	if CutLine("abc", 0) != "" || CutLine("ab", 5) != "ab" || CutLine("a b", 2) != "a" {
		t.Fatal("cut")
	}
	if NormalizeLine("\xff") != "" {
		t.Fatal("normalize")
	}
}
