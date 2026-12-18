package workspace

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

type Clone struct {
	Slug string
	Name string
	tmp  string
	dir  string
}

func EnsureRemotePresets(dir string) error {
	return os.MkdirAll(dir, configModes.dir)
}

func CloneRemote(ctx context.Context, repoArg, path string) (_ *Clone, err error) {
	cloneURL, owner, repo, err := parseRepo(repoArg)
	if err != nil {
		return nil, err
	}
	slug := slugify(owner) + "-" + slugify(repo)
	if !validName(slug) {
		return nil, fmt.Errorf("%q does not reduce to a usable slug", repoArg)
	}

	tmp, err := os.MkdirTemp("", "claudex-preset-")
	if err != nil {
		return nil, err
	}
	defer func() {
		if err != nil {
			os.RemoveAll(tmp)
		}
	}()

	clone := filepath.Join(tmp, slugify(repo))
	if err := gitClone(ctx, cloneURL, clone); err != nil {
		return nil, err
	}
	if err := os.RemoveAll(filepath.Join(clone, ".git")); err != nil {
		return nil, err
	}
	if err := dropSymlinks(clone); err != nil {
		return nil, err
	}

	dir, err := resolveInRepo(clone, path)
	if err != nil {
		return nil, err
	}
	where := cmp.Or(path, "the repository root")
	name, err := presetName(dir)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, fmt.Errorf("%s has no %s; give the path of one preset in the repository", where, ManifestName)
	}
	if err != nil {
		return nil, fmt.Errorf("%s is not a preset: %w", where, err)
	}
	return &Clone{Slug: slug, Name: name, tmp: tmp, dir: dir}, nil
}

func (c *Clone) Install(remoteDir string) error {
	return installTree(os.DirFS(c.dir), ".", filepath.Join(remoteDir, c.Slug, c.Name), configModes)
}

func (c *Clone) Close() error {
	return os.RemoveAll(c.tmp)
}

func dropSymlinks(dir string) error {
	return filepath.WalkDir(dir, func(path string, d fs.DirEntry, err error) error {
		if err != nil || d.Type()&fs.ModeSymlink == 0 {
			return err
		}
		return os.Remove(path)
	})
}

func presetName(dir string) (string, error) {
	p, err := loadPreset(dir)
	if err != nil {
		return "", err
	}
	if !validName(p.Name) {
		return "", fmt.Errorf("%q is not a valid preset name; use lowercase letters, digits, and single hyphens", p.Name)
	}
	return p.Name, nil
}

func resolveInRepo(clone, path string) (string, error) {
	if filepath.IsAbs(path) {
		return "", fmt.Errorf("the preset path resolves from the repository root, so it cannot be absolute")
	}
	dir := filepath.Join(clone, filepath.Clean("/"+path))
	info, err := os.Stat(dir)
	if errors.Is(err, fs.ErrNotExist) {
		return "", fmt.Errorf("%s does not exist in the repository", path)
	}
	if err != nil {
		return "", err
	}
	if !info.IsDir() {
		return "", fmt.Errorf("%s is not a directory", path)
	}
	return dir, nil
}

func gitClone(ctx context.Context, url, dest string) error {
	cmd := exec.CommandContext(ctx, "git", "clone", "--depth", "1", "--quiet", url, dest)
	cmd.WaitDelay = 2 * time.Second
	var stderr strings.Builder
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		if detail := strings.TrimSpace(stderr.String()); detail != "" {
			return fmt.Errorf("%s: %w", detail, err)
		}
		return err
	}
	return nil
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
