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
	AgentsFile  = "AGENTS.md"
	ClaudeFile  = "CLAUDE.md"
	AgentsDir   = ".agents"
	ClaudeDir   = ".claude"
	SkillsDir   = "skills"
	SkillMarker = ".claudex"
	MCPFile     = ".mcp.json"

	openPrefix   = "<!-- claudex:"
	closePrefix  = "<!-- /claudex:"
	excludeBegin = "# claudex:begin"
	excludeEnd   = "# claudex:end"
)

func SkillsPath(root string) string { return filepath.Join(root, AgentsDir, SkillsDir) }

func Applied(root string) bool {
	info, err := os.Stat(SkillsPath(root))
	return err == nil && info.IsDir()
}

func ApplyLayout(root string) error {
	if err := os.MkdirAll(SkillsPath(root), projectModes.dir); err != nil {
		return err
	}
	agents := filepath.Join(root, AgentsFile)
	if _, err := os.Lstat(agents); errors.Is(err, fs.ErrNotExist) {
		if err := writeFileAtomic(agents, nil, projectModes.file); err != nil {
			return err
		}
	}
	if err := ensureLink(filepath.Join(root, ClaudeFile), AgentsFile); err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Join(root, ClaudeDir), 0o755); err != nil {
		return err
	}
	return ensureLink(filepath.Join(root, ClaudeDir, SkillsDir), filepath.Join("..", AgentsDir, SkillsDir))
}

func PruneDeadSkillLinks(root string) error {
	dir := SkillsPath(root)
	entries, err := os.ReadDir(dir)
	if err != nil {
		return err
	}
	for _, e := range entries {
		if e.Type()&os.ModeSymlink == 0 {
			continue
		}
		path := filepath.Join(dir, e.Name())
		if _, err := os.Stat(path); err == nil {
			continue
		}
		if err := os.Remove(path); err != nil {
			return err
		}
	}
	return nil
}

func CopySkills(root string, p *Preset) error {
	if err := os.MkdirAll(SkillsPath(root), projectModes.dir); err != nil {
		return err
	}
	src := os.DirFS(p.SkillsDir())
	for _, name := range p.Skills {
		dest := filepath.Join(SkillsPath(root), name)
		if err := removeIfLink(dest); err != nil {
			return err
		}
		if err := installTree(src, name, dest, projectModes); err != nil {
			return err
		}
		if err := os.WriteFile(filepath.Join(dest, SkillMarker), []byte(p.Ref+"\n"), projectModes.file); err != nil {
			os.RemoveAll(dest)
			return err
		}
	}
	return nil
}

func skillOwner(dir string) (string, bool) {
	data, err := os.ReadFile(filepath.Join(dir, SkillMarker))
	if err != nil {
		return "", false
	}
	return strings.TrimSpace(string(data)), true
}

func pruneSkillCopies(root string, selected []*Preset) error {
	dir := SkillsPath(root)
	entries, err := os.ReadDir(dir)
	if err != nil {
		return err
	}
	for _, e := range entries {
		if !e.IsDir() {
			continue
		}
		path := filepath.Join(dir, e.Name())
		ref, ok := skillOwner(path)
		if !ok {
			continue
		}
		wanted := slices.ContainsFunc(selected, func(p *Preset) bool {
			return p.Ref == ref && slices.Contains(p.Skills, e.Name())
		})
		if wanted {
			continue
		}
		if err := os.RemoveAll(path); err != nil {
			return err
		}
	}
	return nil
}

func UpsertSection(root, name, content string) error {
	path := filepath.Join(root, AgentsFile)
	body, err := os.ReadFile(path)
	if err != nil && !os.IsNotExist(err) {
		return err
	}
	open, closing := markers(name)
	return writeFileAtomic(path, []byte(upsert(string(body), open, closing, content)), projectModes.file)
}

func Clean(root string) error {
	if err := os.RemoveAll(filepath.Join(root, AgentsDir)); err != nil {
		return err
	}
	if err := removeIfLink(filepath.Join(root, ClaudeFile)); err != nil {
		return err
	}
	if err := removeIfLink(filepath.Join(root, ClaudeDir, SkillsDir)); err != nil {
		return err
	}
	os.Remove(filepath.Join(root, ClaudeDir))
	if err := cleanAgentsFile(root); err != nil {
		return err
	}
	if _, err := os.Lstat(filepath.Join(root, MCPFile)); err == nil {
		return WriteGitExclude(root)
	}
	return StripGitExclude(root)
}

func cleanAgentsFile(root string) error {
	path := filepath.Join(root, AgentsFile)
	body, err := os.ReadFile(path)
	if err != nil {
		return nil
	}
	rest := stripSections(string(body))
	if strings.TrimSpace(rest) == "" {
		return os.Remove(path)
	}
	return writeFileAtomic(path, []byte(rest), projectModes.file)
}

func markers(name string) (open, closing string) {
	return openPrefix + "preset:" + name + " -->", closePrefix + "preset -->"
}

func upsert(body, open, closing, content string) string {
	block := open + "\n\n" + strings.TrimSpace(content) + "\n\n" + closing + "\n"

	head, rest, found := strings.Cut(body, open)
	if !found {
		if body == "" {
			return block
		}
		return strings.TrimRight(body, "\n") + "\n\n" + block
	}
	_, tail, closed := strings.Cut(rest, closing)
	if !closed {
		// A block whose terminator was deleted has no recoverable tail, so replacing to the end is the only way back to a well-formed pair.
		return head + block
	}
	if tail = strings.TrimLeft(tail, "\n"); tail == "" {
		return head + block
	}
	return head + block + "\n" + tail
}

func stripSections(body string) string {
	for {
		head, rest, found := strings.Cut(body, openPrefix)
		if !found {
			return body
		}
		_, closing, closed := strings.Cut(rest, closePrefix)
		if !closed {
			return strings.TrimRight(head, "\n")
		}
		_, tail, ended := strings.Cut(closing, "-->")
		if !ended {
			return strings.TrimRight(head, "\n")
		}
		head = strings.TrimRight(head, "\n")
		tail = strings.TrimLeft(tail, "\n")
		switch {
		case head == "":
			body = tail
		case tail == "":
			body = head + "\n"
		default:
			body = head + "\n\n" + tail
		}
	}
}

func ensureLink(link, target string) error {
	current, err := os.Readlink(link)
	switch {
	case err == nil && current == target:
		return nil
	case err == nil:
		if err := os.Remove(link); err != nil {
			return err
		}
	default:
		if _, err := os.Lstat(link); err == nil {
			return fmt.Errorf("%s exists and is not a claudex symlink; move it aside first", link)
		}
	}
	return os.Symlink(target, link)
}

func removeIfLink(path string) error {
	if _, err := os.Readlink(path); err != nil {
		return nil
	}
	return os.Remove(path)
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
		prefix + MCPFile,
	}, "\n") + "\n" + excludeEnd + "\n"

	body := stripExcludeBlock(readFile(path))
	if body != "" {
		body = strings.TrimRight(body, "\n") + "\n"
	}
	return writeFileAtomic(path, []byte(body+block), projectModes.file)
}

func StripGitExclude(root string) error {
	path, _, ok, err := gitExcludePath(root)
	if err != nil || !ok {
		return err
	}
	body := readFile(path)
	stripped := stripExcludeBlock(body)
	if stripped == body {
		return nil
	}
	return writeFileAtomic(path, []byte(stripped), projectModes.file)
}

func stripExcludeBlock(body string) string {
	head, rest, found := strings.Cut(body, excludeBegin)
	if !found {
		return head
	}
	_, tail, closed := strings.Cut(rest, excludeEnd)
	if !closed {
		return head
	}
	return head + strings.TrimLeft(tail, "\n")
}

func gitExcludePath(root string) (path, prefix string, ok bool, err error) {
	out, err := exec.Command("git", "-C", root, "rev-parse", "--absolute-git-dir", "--show-toplevel").Output()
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
	rel, err := filepath.Rel(resolve(lines[1]), resolve(root))
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return "", "", false, nil
	}
	prefix = "/"
	if rel != "." {
		prefix += filepath.ToSlash(rel) + "/"
	}
	return filepath.Join(lines[0], "info", "exclude"), prefix, true, nil
}

func resolve(path string) string {
	if resolved, err := filepath.EvalSymlinks(path); err == nil {
		return resolved
	}
	return path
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
