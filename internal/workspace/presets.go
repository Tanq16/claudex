package workspace

import (
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/goccy/go-yaml"
)

const (
	ManifestName = "preset.yaml"
	PartialName  = "AGENTS.partial.md"
	skillFile    = "SKILL.md"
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
	Ref         string
	Name        string
	Description string
	Dir         string
}

type manifest struct {
	Name        string `yaml:"name"`
	Description string `yaml:"description"`
}

func ListPresets(dir string) []Preset {
	var found []Preset
	for _, slug := range subdirs(dir) {
		found = append(found, presetsIn(filepath.Join(dir, slug), slug)...)
	}
	slices.SortFunc(found, func(a, b Preset) int { return strings.Compare(a.Ref, b.Ref) })
	return found
}

func FindPreset(dir, ref string) (*Preset, error) {
	slug, name, ok := strings.Cut(ref, "/")
	if !ok || !validName(slug) || !validName(name) {
		return nil, fmt.Errorf("%q is not a preset reference; use <owner-repo>/<preset>", ref)
	}
	p, err := loadPreset(filepath.Join(dir, slug, name))
	if err != nil {
		return nil, err
	}
	p.Ref = ref
	return p, nil
}

func presetsIn(dir, slug string) []Preset {
	var found []Preset
	for _, name := range subdirs(dir) {
		p, err := loadPreset(filepath.Join(dir, name))
		if err != nil {
			continue
		}
		p.Ref = slug + "/" + name
		found = append(found, *p)
	}
	return found
}

func subdirs(dir string) []string {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil
	}
	var names []string
	for _, e := range entries {
		if e.IsDir() {
			names = append(names, e.Name())
		}
	}
	return names
}

func loadPreset(dir string) (*Preset, error) {
	data, err := os.ReadFile(filepath.Join(dir, ManifestName))
	if err != nil {
		return nil, err
	}
	var m manifest
	if err := yaml.Unmarshal(data, &m); err != nil {
		return nil, fmt.Errorf("%s is not valid YAML: %w", filepath.Join(dir, ManifestName), err)
	}
	name := m.Name
	if name == "" {
		name = filepath.Base(dir)
	}
	return &Preset{Name: name, Description: m.Description, Dir: dir}, nil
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

func installTree(srcFS fs.FS, root, dest string, m fileModes) error {
	if err := os.MkdirAll(filepath.Dir(dest), m.dir); err != nil {
		return err
	}
	staging := dest + ".staging"
	if err := os.RemoveAll(staging); err != nil {
		return err
	}
	if err := copyTree(srcFS, root, staging, m); err != nil {
		os.RemoveAll(staging)
		return err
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
		out := filepath.Join(dest, strings.TrimPrefix(path, root+"/"))
		if err := os.MkdirAll(filepath.Dir(out), m.dir); err != nil {
			return err
		}
		data, err := fs.ReadFile(srcFS, path)
		if err != nil {
			return err
		}
		return os.WriteFile(out, data, m.file)
	})
}
