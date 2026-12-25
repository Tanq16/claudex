package workspace

import (
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
)

const (
	PartialName = "AGENTS.partial.md"
	skillFile   = "SKILL.md"
)

type fileModes struct {
	dir  os.FileMode
	file os.FileMode
}

var (
	configModes  = fileModes{dir: 0o700, file: 0o600}
	projectModes = fileModes{dir: 0o755, file: 0o644}
)

type Preset struct {
	Ref string
	Dir string
}

func ListPresets(dir string) []Preset {
	var found []Preset
	for _, slug := range subdirs(dir) {
		for _, name := range subdirs(filepath.Join(dir, slug)) {
			found = append(found, Preset{Ref: slug + "/" + name, Dir: filepath.Join(dir, slug, name)})
		}
	}
	slices.SortFunc(found, func(a, b Preset) int { return strings.Compare(a.Ref, b.Ref) })
	return found
}

func FindPreset(dir, ref string) (*Preset, error) {
	slug, name, ok := strings.Cut(ref, "/")
	if !ok || !validName(slug) || !validName(name) {
		return nil, fmt.Errorf("%q is not a preset reference; use <owner-repo>/<preset>", ref)
	}
	p := &Preset{Ref: ref, Dir: filepath.Join(dir, slug, name)}
	if _, err := os.Stat(p.Dir); err != nil {
		return nil, err
	}
	return p, nil
}

func subdirs(dir string) []string {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil
	}
	var names []string
	for _, e := range entries {
		if e.IsDir() && validName(e.Name()) {
			names = append(names, e.Name())
		}
	}
	return names
}

func (p Preset) SkillsDir() string { return filepath.Join(p.Dir, SkillsDir) }

func (p Preset) SkillNames() []string { return skillNames(p.SkillsDir()) }

func (p Preset) Partial() string {
	data, err := os.ReadFile(filepath.Join(p.Dir, PartialName))
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(data))
}

func validName(name string) bool {
	if name == "" || len(name) > 64 {
		return false
	}
	if strings.HasPrefix(name, "-") || strings.HasSuffix(name, "-") || strings.Contains(name, "--") {
		return false
	}
	for _, r := range name {
		if (r < 'a' || r > 'z') && (r < '0' || r > '9') && r != '-' {
			return false
		}
	}
	return true
}

func skillNames(dir string) []string {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil
	}
	var names []string
	for _, e := range entries {
		if _, err := os.Stat(filepath.Join(dir, e.Name(), skillFile)); err == nil {
			names = append(names, e.Name())
		}
	}
	slices.Sort(names)
	return names
}

func installTree(srcFS fs.FS, parents map[string]string, dest string, m fileModes) error {
	if err := os.MkdirAll(filepath.Dir(dest), m.dir); err != nil {
		return err
	}
	staging := dest + ".staging"
	if err := os.RemoveAll(staging); err != nil {
		return err
	}
	for root, parent := range parents {
		if err := copyTree(srcFS, root, filepath.Join(staging, parent), m); err != nil {
			os.RemoveAll(staging)
			return err
		}
	}
	if err := os.RemoveAll(dest); err != nil {
		os.RemoveAll(staging)
		return err
	}
	if err := os.Rename(staging, dest); err != nil {
		os.RemoveAll(staging)
		return err
	}
	return nil
}

func copyTree(srcFS fs.FS, root, dest string, m fileModes) error {
	return fs.WalkDir(srcFS, root, func(path string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil || d.IsDir() {
			return walkErr
		}
		out := filepath.Join(dest, path)
		if err := os.MkdirAll(filepath.Dir(out), m.dir); err != nil {
			return err
		}
		data, err := fs.ReadFile(srcFS, path)
		if err != nil {
			return err
		}
		info, err := d.Info()
		if err != nil {
			return err
		}
		mode := m.file
		if info.Mode()&0o100 != 0 {
			mode |= m.dir & 0o111
		}
		return os.WriteFile(out, data, mode)
	})
}
