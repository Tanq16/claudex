package workspace

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"

	"github.com/tanq16/claudex/internal/fsutil"
)

const (
	AgentsFile = "AGENTS.md"
	ClaudeFile = "CLAUDE.md"
	AgentsDir  = ".agents"
	ClaudeDir  = ".claude"
	SkillsDir  = "skills"

	excludeBegin = "# claudex:begin"
	excludeEnd   = "# claudex:end"
)

var written = []string{AgentsFile, ClaudeFile, AgentsDir + "/" + SkillsDir, ClaudeDir + "/" + SkillsDir}

type StopError struct{ msg string }

func (e *StopError) Error() string { return e.msg }

func stop(format string, args ...any) error {
	return &StopError{msg: fmt.Sprintf(format, args...)}
}

type Entry struct {
	Path   string `json:"path"`
	Target string `json:"target,omitzero"`
}

func Existing(root string) ([]Entry, error) {
	if err := checkParents(root); err != nil {
		return nil, err
	}
	found := []Entry{}
	for _, rel := range written {
		path := filepath.Join(root, rel)
		info, err := os.Lstat(path)
		if errors.Is(err, fs.ErrNotExist) {
			continue
		}
		if err != nil {
			return nil, err
		}
		e := Entry{Path: rel}
		switch {
		case info.Mode()&fs.ModeSymlink != 0:
			e.Target, _ = os.Readlink(path)
		case info.IsDir():
			e.Path += "/"
		}
		found = append(found, e)
	}
	return found, nil
}

func Applied(root string) bool {
	for _, rel := range written {
		if _, err := os.Lstat(filepath.Join(root, rel)); err != nil {
			return false
		}
	}
	inGit, present, err := ExcludeBlock(root)
	return err == nil && (!inGit || present)
}

func ExcludeBlock(root string) (inGit, present bool, err error) {
	path, prefix, ok, err := gitExcludePath(root)
	if err != nil || !ok {
		return false, false, err
	}
	body := readFile(path)
	return true, stripExcludeBlock(body, prefix) != body, nil
}

func Clean(root string) error {
	if err := checkParents(root); err != nil {
		return err
	}
	for _, rel := range written {
		if err := os.RemoveAll(filepath.Join(root, rel)); err != nil {
			return err
		}
	}
	for _, dir := range []string{AgentsDir, ClaudeDir} {
		path := filepath.Join(root, dir)
		if entries, err := os.ReadDir(path); err == nil && len(entries) == 0 {
			if err := os.Remove(path); err != nil {
				return err
			}
		}
	}
	return StripGitExclude(root)
}

func checkParents(root string) error {
	for _, dir := range []string{AgentsDir, ClaudeDir} {
		info, err := os.Lstat(filepath.Join(root, dir))
		if errors.Is(err, fs.ErrNotExist) {
			continue
		}
		if err != nil {
			return err
		}
		if !info.IsDir() {
			return stop("%s is a symlink or a file rather than a folder; replace it with a folder first", dir)
		}
	}
	return nil
}

func WriteGitExclude(root string) error {
	path, prefix, ok, err := gitExcludePath(root)
	if err != nil || !ok {
		return err
	}
	block := excludeBegin + "\n" + strings.Join([]string{
		prefix + AgentsFile,
		prefix + ClaudeFile,
		prefix + AgentsDir + "/",
		prefix + ClaudeDir + "/" + SkillsDir,
	}, "\n") + "\n" + excludeEnd + "\n"

	body := stripExcludeBlock(readFile(path), prefix)
	if body != "" {
		body = strings.TrimRight(body, "\n") + "\n"
	}
	return writeFileAtomic(path, []byte(body+block), projectModes.file)
}

func StripGitExclude(root string) error {
	path, prefix, ok, err := gitExcludePath(root)
	if err != nil || !ok {
		return err
	}
	body := readFile(path)
	stripped := stripExcludeBlock(body, prefix)
	if stripped == body {
		return nil
	}
	if shared, err := siblingHolds(root, prefix); err != nil || shared {
		return err
	}
	return writeFileAtomic(path, []byte(stripped), projectModes.file)
}

func siblingHolds(root, prefix string) (bool, error) {
	out, err := exec.Command("git", "-C", root, "worktree", "list", "--porcelain").Output()
	if err != nil {
		return false, fmt.Errorf("listing the git worktrees of %s: %w", root, err)
	}
	own := fsutil.Resolve(root)
	for line := range strings.SplitSeq(string(out), "\n") {
		top, ok := strings.CutPrefix(line, "worktree ")
		if !ok {
			continue
		}
		dir := filepath.Join(top, filepath.FromSlash(prefix))
		if fsutil.Resolve(dir) == own {
			continue
		}
		for _, rel := range written {
			if _, err := os.Lstat(filepath.Join(dir, rel)); err == nil {
				return true, nil
			}
		}
	}
	return false, nil
}

func stripExcludeBlock(body, prefix string) string {
	var kept strings.Builder
	for {
		head, rest, found := strings.Cut(body, excludeBegin)
		if !found {
			break
		}
		block, tail, closed := strings.Cut(rest, excludeEnd)
		if !closed {
			break
		}
		kept.WriteString(head)
		if slices.Contains(strings.Split(block, "\n"), prefix+AgentsFile) {
			body = strings.TrimLeft(tail, "\n")
			continue
		}
		kept.WriteString(excludeBegin + block + excludeEnd)
		body = tail
	}
	return kept.String() + body
}

func gitExcludePath(root string) (path, prefix string, ok bool, err error) {
	out, err := exec.Command("git", "-C", root, "rev-parse", "--path-format=absolute", "--git-path", "info/exclude", "--show-toplevel").Output()
	if err != nil {
		if _, ranAndFailed := errors.AsType[*exec.ExitError](err); ranAndFailed {
			return "", "", false, nil
		}
		return "", "", false, fmt.Errorf("running git rev-parse in %s: %w", root, err)
	}
	lines := strings.Split(strings.TrimSpace(string(out)), "\n")
	if len(lines) != 2 {
		return "", "", false, nil
	}
	// git reports the worktree root with symlinks resolved and the working directory may not be.
	rel, err := filepath.Rel(fsutil.Resolve(lines[1]), fsutil.Resolve(root))
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return "", "", false, nil
	}
	prefix = "/"
	if rel != "." {
		prefix += filepath.ToSlash(rel) + "/"
	}
	return lines[0], prefix, true, nil
}

func readFile(path string) string {
	data, err := os.ReadFile(path)
	if err != nil {
		return ""
	}
	return string(data)
}

func writeFileAtomic(path string, data []byte, mode os.FileMode) error {
	if err := os.MkdirAll(filepath.Dir(path), projectModes.dir); err != nil {
		return err
	}
	return fsutil.WriteFileAtomic(path, data, mode)
}
