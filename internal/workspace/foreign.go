package workspace

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
)

var foreignCandidates = []string{MCPFile, ClaudeDir, AgentsDir, ClaudeFile, AgentsFile}

func Owned(root string) bool {
	if !strings.Contains(readFile(filepath.Join(root, AgentsFile)), openPrefix) {
		return false
	}
	if target, err := os.Readlink(filepath.Join(root, ClaudeFile)); err != nil || target != AgentsFile {
		return false
	}
	target, err := os.Readlink(filepath.Join(root, ClaudeDir, SkillsDir))
	return err == nil && target == filepath.Join("..", AgentsDir, SkillsDir)
}

func Foreign(root string) []string {
	if Owned(root) {
		return nil
	}
	var found []string
	for _, rel := range foreignCandidates {
		info, err := os.Lstat(filepath.Join(root, rel))
		if err != nil {
			continue
		}
		if info.IsDir() {
			rel += "/"
		}
		found = append(found, rel)
	}
	return found
}

func removeForeign(root string, found []string) error {
	if err := removePaths(root, found); err != nil {
		return err
	}
	return Clean(root)
}

func removePaths(root string, rels []string) error {
	for _, rel := range rels {
		if err := os.RemoveAll(filepath.Join(root, strings.TrimSuffix(rel, "/"))); err != nil {
			return err
		}
	}
	return nil
}

type OldFiles struct {
	Paths   []string
	Resume  bool
	foreign bool
}

func FindOldFiles(cfg ApplyConfig, adopt, apply bool) (OldFiles, error) {
	var old OldFiles
	if adopt {
		old.Paths = Foreign(cfg.Root)
		old.foreign = len(old.Paths) > 0
	}
	if apply && !old.foreign {
		selected, err := selectPresets(cfg)
		if err != nil {
			return OldFiles{}, err
		}
		for _, c := range preflight(cfg.Root, selected) {
			old.Paths = append(old.Paths, listed(cfg.Root, c.Path))
		}
	}
	if _, err := os.Stat(filepath.Join(cfg.Root, ResumeFile)); err == nil {
		old.Resume = slices.ContainsFunc(old.Paths, func(p string) bool { return covers(p, ResumeFile) })
	}
	return old, nil
}

func (o OldFiles) Remove(root string) error {
	if o.foreign {
		return removeForeign(root, o.Paths)
	}
	return removePaths(root, o.Paths)
}

func listed(root, rel string) string {
	if info, err := os.Lstat(filepath.Join(root, rel)); err == nil && info.IsDir() {
		return filepath.ToSlash(rel) + "/"
	}
	return filepath.ToSlash(rel)
}

func covers(path, rel string) bool {
	dir, rel := strings.TrimSuffix(path, "/"), filepath.ToSlash(rel)
	return rel == dir || strings.HasPrefix(rel, dir+"/")
}
