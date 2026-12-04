package workspace

import (
	"encoding/json/jsontext"
	"errors"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
)

const (
	Preserve = "preserve"
	Discard  = "discard"

	maxSkillName = 64
)

type ApplyConfig struct {
	Root       string
	PresetsDir string
	Presets    []string
	Variables  map[string]string
	Existing   string
}

type RenamedSkill struct {
	Skill  string `json:"skill"`
	Preset string `json:"preset"`
	As     string `json:"as"`
}

type ApplyResult struct {
	Renamed []RenamedSkill `json:"renamed"`
	Archive string         `json:"archive,omitzero"`
}

type skillCopy struct {
	src      string
	name     string
	manifest []byte
}

type plan struct {
	agents  []byte
	skills  []skillCopy
	mcp     []byte
	renamed []RenamedSkill
}

func Apply(cfg ApplyConfig) (ApplyResult, error) {
	if len(cfg.Presets) == 0 {
		return ApplyResult{}, stop("pick at least one preset")
	}
	p, err := planApply(cfg)
	if err != nil {
		return ApplyResult{}, err
	}
	existing, err := Existing(cfg.Root)
	if err != nil {
		return ApplyResult{}, err
	}
	res := ApplyResult{Renamed: p.renamed}
	if len(existing) > 0 {
		switch cfg.Existing {
		case Preserve:
			if res.Archive, err = preserve(cfg.Root, existing); err != nil {
				return ApplyResult{}, err
			}
		case Discard:
		default:
			paths := make([]string, len(existing))
			for i, e := range existing {
				paths[i] = e.Path
			}
			return ApplyResult{}, stop("%s already exist; choose preserve or discard", strings.Join(paths, ", "))
		}
		for _, e := range existing {
			if err := os.RemoveAll(filepath.Join(cfg.Root, e.Path)); err != nil {
				return ApplyResult{}, err
			}
		}
	}
	if err := WriteGitExclude(cfg.Root); err != nil {
		return ApplyResult{}, err
	}
	if err := p.write(cfg.Root); err != nil {
		return ApplyResult{}, err
	}
	return res, nil
}

func planApply(cfg ApplyConfig) (*plan, error) {
	presets, err := selectPresets(cfg.PresetsDir, cfg.Presets)
	if err != nil {
		return nil, err
	}
	p := &plan{renamed: []RenamedSkill{}}
	var partials []string
	skillOwners := map[string]string{}
	servers := map[string]jsontext.Value{}
	serverOwners := map[string]string{}
	for _, pr := range presets {
		if text := pr.Partial(); text != "" {
			partials = append(partials, text)
		}
		for _, name := range pr.SkillNames() {
			c := skillCopy{src: filepath.Join(pr.SkillsDir(), name), name: name}
			if first, taken := skillOwners[name]; taken {
				c.name = name + "-" + filepath.Base(pr.Dir)
				if holder, clash := skillOwners[c.name]; clash {
					return nil, stop("skill %s ships in both %s and %s, and the renamed folder %s is taken by %s", name, first, pr.Ref, c.name, holder)
				}
				if len(c.name) > maxSkillName {
					return nil, stop("skill %s ships in both %s and %s, and the renamed folder %s is longer than %d characters", name, first, pr.Ref, c.name, maxSkillName)
				}
				data, err := os.ReadFile(filepath.Join(c.src, skillFile))
				if err != nil {
					return nil, err
				}
				c.manifest = renameSkill(data, c.name)
				p.renamed = append(p.renamed, RenamedSkill{Skill: name, Preset: pr.Ref, As: c.name})
			}
			skillOwners[c.name] = pr.Ref
			p.skills = append(p.skills, c)
		}
		ps, err := pr.MCPServers()
		if err != nil {
			return nil, stop("preset %s: %v", pr.Ref, err)
		}
		for _, name := range slices.Sorted(maps.Keys(ps)) {
			if first, dup := serverOwners[name]; dup {
				return nil, stop("MCP server %s is defined in both %s and %s", name, first, pr.Ref)
			}
			serverOwners[name] = pr.Ref
			servers[name] = ps[name]
		}
	}
	if len(partials) > 0 {
		p.agents = []byte(strings.Join(partials, "\n\n") + "\n")
	}
	if p.mcp, err = mcpDocument(servers, cfg.Variables); err != nil {
		return nil, err
	}
	return p, nil
}

func selectPresets(dir string, refs []string) ([]*Preset, error) {
	var selected []*Preset
	for _, ref := range refs {
		if slices.ContainsFunc(selected, func(p *Preset) bool { return p.Ref == ref }) {
			continue
		}
		p, err := FindPreset(dir, ref)
		if errors.Is(err, fs.ErrNotExist) {
			return nil, stop("no preset named %s", ref)
		}
		if err != nil {
			return nil, stop("preset %s: %v", ref, err)
		}
		selected = append(selected, p)
	}
	return selected, nil
}

func renameSkill(data []byte, name string) []byte {
	field := "name: " + name
	lines := strings.Split(string(data), "\n")
	fence := func(l string) bool { return strings.TrimRight(l, "\r") == "---" }
	end := -1
	if fence(lines[0]) {
		end = slices.IndexFunc(lines[1:], fence)
	}
	if end < 0 {
		return []byte("---\n" + field + "\n---\n" + string(data))
	}
	front := lines[1 : end+1]
	if i := slices.IndexFunc(front, func(l string) bool { return strings.HasPrefix(l, "name:") }); i >= 0 {
		front[i] = field
	} else {
		lines = slices.Insert(lines, 1, field)
	}
	return []byte(strings.Join(lines, "\n"))
}

func (p *plan) write(root string) error {
	for _, name := range []string{AgentsFile, ClaudeFile} {
		if err := writeFileAtomic(filepath.Join(root, name), p.agents, projectModes.file); err != nil {
			return err
		}
	}
	agentsSkills := filepath.Join(root, AgentsDir, SkillsDir)
	claudeSkills := filepath.Join(root, ClaudeDir, SkillsDir)
	for _, dir := range []string{agentsSkills, claudeSkills} {
		if err := os.MkdirAll(dir, projectModes.dir); err != nil {
			return err
		}
	}
	for _, s := range p.skills {
		dest := filepath.Join(agentsSkills, s.name)
		if err := copyTree(os.DirFS(s.src), ".", dest, projectModes); err != nil {
			return err
		}
		if s.manifest != nil {
			if err := os.WriteFile(filepath.Join(dest, skillFile), s.manifest, projectModes.file); err != nil {
				return err
			}
		}
	}
	if err := copyTree(os.DirFS(agentsSkills), ".", claudeSkills, projectModes); err != nil {
		return err
	}
	return writeFileAtomic(filepath.Join(root, MCPFile), p.mcp, configModes.file)
}
