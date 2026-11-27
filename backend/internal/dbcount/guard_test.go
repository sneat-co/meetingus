package dbcount

import (
	"go/parser"
	"go/token"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
)

const helperImport = "github.com/sneat-co/meetingus/backend/internal/dbcount"

// offenders lists non-test .go files outside the dbcount directory that import dbcount.
func offenders(t *testing.T, root string) []string {
	t.Helper()
	helperDir := filepath.Join(root, "internal", "dbcount")
	var bad []string
	err := filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			if d.Name() == "node_modules" || d.Name() == ".git" || path == helperDir {
				return fs.SkipDir
			}
			return nil
		}
		if !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return nil
		}
		file, err := parser.ParseFile(token.NewFileSet(), path, nil, parser.ImportsOnly)
		if err != nil {
			return err
		}
		for _, imp := range file.Imports {
			importPath, err := strconv.Unquote(imp.Path.Value)
			if err != nil {
				return err
			}
			if importPath == helperImport {
				bad = append(bad, path)
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	return bad
}

func TestNoProductionImportsOfDbcount(t *testing.T) {
	// go test runs in backend/internal/dbcount.
	root := filepath.Join("..", "..")
	if _, err := os.Stat(filepath.Join(root, "go.mod")); err != nil {
		t.Fatal("backend root not found", err)
	}
	if bad := offenders(t, root); len(bad) > 0 {
		t.Fatalf("non-test packages import dbcount: %v", bad)
	}
}

func TestGuardDetectsViolation(t *testing.T) {
	dir := t.TempDir()
	write := func(rel, src string) {
		p := filepath.Join(dir, rel)
		t.Helper()
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(src), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	imp := "package x\nimport _ " + strconv.Quote(helperImport) + "\n"
	write("prod/prod.go", imp)
	write("prod/prod_test.go", imp)
	write("internal/dbcount/inside.go", imp)
	write("node_modules/bad/bad.go", imp)
	write("other/internal/dbcount/outside.go", imp)
	write("other/ok.go", "package x\nimport _ \"example.com/meetingus/backend/internal/dbcount\"\n")

	want := []string{
		filepath.Join(dir, "other", "internal", "dbcount", "outside.go"),
		filepath.Join(dir, "prod", "prod.go"),
	}
	if bad := offenders(t, dir); !slices.Equal(bad, want) {
		t.Fatalf("offenders = %v, want %v", bad, want)
	}
}
