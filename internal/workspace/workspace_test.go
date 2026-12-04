package workspace

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestGitExcludeIsAnchoredAtTheWorktreeRoot(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git not available")
	}
	repo := t.TempDir()
	if out, err := exec.Command("git", "-C", repo, "init", "-q").CombinedOutput(); err != nil {
		t.Skipf("git init failed: %v: %s", err, out)
	}
	sub := filepath.Join(repo, "nested", "pkg")
	if err := os.MkdirAll(sub, 0o755); err != nil {
		t.Fatal(err)
	}
	excludePath := filepath.Join(repo, ".git", "info", "exclude")
	if err := os.WriteFile(excludePath, []byte("*.local\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	if err := WriteGitExclude(sub); err != nil {
		t.Fatalf("WriteGitExclude() error = %v", err)
	}
	body := readFile(excludePath)
	for _, want := range []string{"*.local", "/nested/pkg/AGENTS.md", "/nested/pkg/.agents/", "/nested/pkg/.claude/skills"} {
		if !strings.Contains(body, want+"\n") {
			t.Fatalf("exclude file missing %q:\n%s", want, body)
		}
	}

	if err := WriteGitExclude(sub); err != nil {
		t.Fatalf("second WriteGitExclude() error = %v", err)
	}
	if got := strings.Count(readFile(excludePath), excludeBegin); got != 1 {
		t.Fatalf("re-write left %d claudex blocks, want 1", got)
	}

	if err := StripGitExclude(sub); err != nil {
		t.Fatalf("StripGitExclude() error = %v", err)
	}
	if after := readFile(excludePath); after != "*.local\n" {
		t.Fatalf("StripGitExclude() = %q, want the pre-existing entry alone", after)
	}
}
