package line4meetingus

import (
	"strings"
	"testing"
)

func TestValid(t *testing.T) {
	for _, s := range []string{
		"a", "Alex, AskStage host", "Dr. O'Brien — host", "7", "Zoë Ångström", "👩\u200d💻 Alex", "👨🏽\u200d💻 dev", "❤\ufe0f\u200d🔥 fan",
		strings.Repeat("ä", 48), strings.Repeat("🇺🇦", 47) + "a", "e\u0301" + strings.Repeat("x", 47)[:0] + "x",
	} {
		s = Normalize(s)
		if !Valid(s, 48) {
			t.Errorf("%q refused", s)
		}
	}
	for _, s := range []string{
		"", " a", "a ", "a\nb", "a\tb", "a\u2028b", "a\u2029b", "\xff", "e\u0301", // NFD
		"a\u202eb", "a\u2066b\u2069", "a\u200bb", "a\u200db", "\u200d👩", "👩\u200d", "a\u00a0b", "!!!", "🎙\ufe0f",
		strings.Repeat("a", 49), strings.Repeat("🇺🇦", 49),
	} {
		if Valid(s, 48) {
			t.Errorf("%q accepted", s)
		}
	}
}

func TestSanitizeAndCut(t *testing.T) {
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
		"a\u200db":                      "a b",
	} {
		if got := Sanitize(in, 48); got != want {
			t.Errorf("%q -> %q, want %q", in, got, want)
		}
	}
	if Cut("abc", 0) != "" || Cut("ab", 5) != "ab" || Cut("a b", 2) != "a" {
		t.Fatal("cut")
	}
	if Normalize("\xff") != "" {
		t.Fatal("normalize")
	}
}
