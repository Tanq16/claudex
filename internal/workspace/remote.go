package workspace

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"net/url"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

type Source struct {
	Repo   string
	Branch string
	Path   string
}

type Remote struct {
	Ref     string
	Skills  []string
	Partial bool
	flat    bool
	clone   string
	dir     string
}

func EnsureRemotePresets(dir string) error {
	return os.MkdirAll(dir, configModes.dir)
}

func ParseSource(text string) (Source, error) {
	src := Source{Repo: strings.TrimSpace(text)}
	if link, ok := githubLink(src.Repo); ok {
		parts := strings.Split(link, "/")
		if len(parts) > 3 && (parts[2] == "tree" || parts[2] == "blob") {
			src.Branch = parts[3]
			parts = slices.Delete(parts, 2, 4)
		}
		src.Repo, src.Path = splitRepo(parts)
	} else if repo, sub, ok := strings.Cut(src.Repo, ".git/"); ok {
		src.Repo, src.Path = repo+".git", sub
	} else if !strings.Contains(src.Repo, "://") && !strings.HasPrefix(src.Repo, "git@") && !strings.HasPrefix(src.Repo, "/") && !strings.HasPrefix(src.Repo, ".") {
		src.Repo, src.Path = splitRepo(strings.Split(src.Repo, "/"))
	}
	if src.Path = cleanDir(src.Path); path.Base(src.Path) == SkillsDir {
		src.Path = cleanDir(path.Dir(src.Path))
	}
	_, _, _, err := parseRepo(src.Repo)
	return src, err
}

func (s Source) String() string {
	return strings.TrimSuffix(s.Repo+"/"+s.Path, "/")
}

func githubLink(text string) (string, bool) {
	rest := strings.TrimPrefix(strings.TrimPrefix(text, "https://"), "http://")
	rest, ok := strings.CutPrefix(strings.TrimPrefix(rest, "www."), "github.com/")
	if !ok {
		return "", false
	}
	rest, _, _ = strings.Cut(rest, "#")
	rest, _, _ = strings.Cut(rest, "?")
	if plain, err := url.PathUnescape(rest); err == nil {
		rest = plain
	}
	return strings.Trim(rest, "/"), true
}

func splitRepo(parts []string) (repo, sub string) {
	n := min(2, len(parts))
	return strings.TrimSuffix(strings.Join(parts[:n], "/"), ".git"), strings.Join(parts[n:], "/")
}

func cleanDir(dir string) string {
	return strings.TrimPrefix(path.Clean("/"+dir), "/")
}

func OpenRemote(ctx context.Context, src Source) (_ *Remote, err error) {
	cloneURL, owner, repo, err := parseRepo(src.Repo)
	if err != nil {
		return nil, err
	}
	dir := cleanDir(src.Path)
	slug, name := slugify(owner)+"-"+slugify(repo), slugify(repo)
	if dir != "" {
		name = slugify(path.Base(dir))
	}
	if !validName(slug) || !validName(name) {
		return nil, fmt.Errorf("%s does not reduce to a usable name", src)
	}

	clone, err := os.MkdirTemp("", "claudex-preset-")
	if err != nil {
		return nil, err
	}
	defer func() {
		if err != nil {
			os.RemoveAll(clone)
		}
	}()
	args := []string{"clone", "--quiet", "--depth", "1", "--filter=blob:none", "--no-checkout"}
	if src.Branch != "" {
		args = append(args, "--branch="+src.Branch)
	}
	if _, err := git(ctx, "", append(args, cloneURL, clone)...); err != nil {
		if msg := err.Error(); strings.Contains(msg, "Repository not found") || strings.Contains(msg, "could not read Username") {
			return nil, fmt.Errorf("%s does not exist, or git on this machine has no access to it", src.Repo)
		}
		return nil, err
	}

	list, err := git(ctx, "", "-C", clone, "ls-tree", "-r", "-z", "HEAD:"+dir)
	if err != nil && dir == "" {
		return nil, fmt.Errorf("%s is empty", src.Repo)
	}
	if err != nil {
		return nil, fmt.Errorf("%s has no folder %s", src.Repo, dir)
	}
	r := &Remote{Ref: slug + "/" + name, clone: clone, dir: dir}
	var flat []string
	for entry := range strings.SplitSeq(list, "\x00") {
		meta, file, _ := strings.Cut(entry, "\t")
		if strings.HasPrefix(meta, "120000 ") {
			continue
		}
		if file == PartialName {
			r.Partial = true
		}
		switch parts := strings.Split(file, "/"); {
		case len(parts) == 3 && parts[0] == SkillsDir && parts[2] == skillFile:
			r.Skills = append(r.Skills, parts[1])
		case len(parts) == 2 && parts[1] == skillFile:
			flat = append(flat, parts[0])
		}
	}
	if len(r.Skills) == 0 && len(flat) > 0 {
		r.Skills, r.flat = flat, true
	}
	if len(r.Skills) == 0 && !r.Partial {
		return nil, fmt.Errorf("nothing to track in %s: it has no <name>/%s, directly or in a skills folder, and no %s", src, skillFile, PartialName)
	}
	return r, nil
}

func (r *Remote) Fetch(ctx context.Context) error {
	dirs := []string{SkillsDir}
	if r.flat {
		dirs = r.Skills
	}
	var list strings.Builder
	for _, dir := range dirs {
		list.WriteString(path.Join(r.dir, dir) + "\n")
	}
	if _, err := git(ctx, list.String(), "-C", r.clone, "sparse-checkout", "set", "--cone", "--stdin"); err != nil {
		return err
	}
	if _, err := git(ctx, "", "-C", r.clone, "checkout", "--quiet"); err != nil {
		return err
	}
	return dropSymlinks(r.clone)
}

func (r *Remote) Install(remoteDir, ref string) error {
	parents := map[string]string{}
	if r.flat {
		for _, name := range r.Skills {
			parents[name] = SkillsDir
		}
	} else if len(r.Skills) > 0 {
		parents[SkillsDir] = ""
	}
	if r.Partial {
		parents[PartialName] = ""
	}
	return installTree(os.DirFS(filepath.Join(r.clone, filepath.FromSlash(r.dir))), parents, filepath.Join(remoteDir, filepath.FromSlash(ref)), configModes)
}

func (r *Remote) Close() error {
	return os.RemoveAll(r.clone)
}

func dropSymlinks(dir string) error {
	return filepath.WalkDir(dir, func(path string, d fs.DirEntry, err error) error {
		if err != nil || d.Type()&fs.ModeSymlink == 0 {
			return err
		}
		return os.Remove(path)
	})
}

func git(ctx context.Context, stdin string, args ...string) (string, error) {
	cmd := exec.CommandContext(ctx, "git", args...)
	cmd.Env = append(os.Environ(), "GIT_TERMINAL_PROMPT=0")
	cmd.Stdin = strings.NewReader(stdin)
	cmd.WaitDelay = 2 * time.Second
	out, err := cmd.Output()
	if e, ok := errors.AsType[*exec.ExitError](err); ok {
		if detail := strings.TrimSpace(string(e.Stderr)); detail != "" {
			return "", errors.New(detail)
		}
	}
	return string(out), err
}

func parseRepo(repo string) (cloneURL, owner, name string, err error) {
	trimmed := strings.TrimSpace(repo)
	path := strings.TrimSuffix(trimmed, ".git")
	cloneURL = trimmed

	switch {
	case strings.HasPrefix(path, "git@"):
		_, after, ok := strings.Cut(path, ":")
		if !ok {
			return "", "", "", notRepoErr(repo)
		}
		path = after
	case strings.HasPrefix(path, "https://"), strings.HasPrefix(path, "http://"), strings.HasPrefix(path, "ssh://"):
		_, afterScheme, _ := strings.Cut(path, "://")
		_, afterHost, ok := strings.Cut(afterScheme, "/")
		if !ok {
			return "", "", "", notRepoErr(repo)
		}
		path = afterHost
	case strings.HasPrefix(path, "file://"), strings.HasPrefix(path, "/"), strings.HasPrefix(path, "."):
		return "", "", "", fmt.Errorf("%q is a path on this machine rather than a remote repository; presets come only from git repositories", repo)
	case strings.Contains(path, "://"):
		return "", "", "", fmt.Errorf("%q uses an unsupported scheme; pull over https or ssh, or give an <owner>/<repo> reference", repo)
	default:
		cloneURL = "https://github.com/" + path + ".git"
	}

	owner, name, ok := strings.Cut(strings.Trim(path, "/"), "/")
	if !ok || owner == "" || name == "" || strings.Contains(name, "/") {
		return "", "", "", notRepoErr(repo)
	}
	return cloneURL, owner, name, nil
}

func notRepoErr(repo string) error {
	return fmt.Errorf("%q is not an <owner>/<repo> reference or a git URL ending in one", repo)
}

func slugify(s string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(s) {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') {
			b.WriteRune(r)
			continue
		}
		if current := b.String(); current != "" && !strings.HasSuffix(current, "-") {
			b.WriteRune('-')
		}
	}
	return strings.Trim(b.String(), "-")
}

func RemoveRemotePreset(dir, ref string) error {
	slug, name, ok := strings.Cut(ref, "/")
	if !ok || !validName(slug) || !validName(name) {
		return fmt.Errorf("%q is not a remote preset reference; use <owner-repo>/<preset>", ref)
	}
	if err := os.RemoveAll(filepath.Join(dir, slug, name)); err != nil {
		return err
	}
	if entries, err := os.ReadDir(filepath.Join(dir, slug)); err == nil && len(entries) == 0 {
		return os.Remove(filepath.Join(dir, slug))
	}
	return nil
}
