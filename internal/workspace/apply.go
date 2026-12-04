package workspace

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
)

type ApplyConfig struct {
	Root          string
	LocalPresets  string
	RemotePresets string
	Presets       []string
}

type ConflictError struct {
	Conflicts []Conflict
}

func (e *ConflictError) Error() string {
	parts := make([]string, len(e.Conflicts))
	for i, c := range e.Conflicts {
		parts[i] = c.Path + " " + c.Why
	}
	return strings.Join(parts, "; ")
}

type PresetError struct {
	Ref string
	Err error
}

func (e *PresetError) Error() string {
	return "preset " + e.Ref + ": " + e.Err.Error()
}

func (e *PresetError) Unwrap() error {
	return e.Err
}

func Apply(cfg ApplyConfig) error {
	selected, err := selectPresets(cfg)
	if err != nil {
		return err
	}
	if conflicts := preflight(cfg.Root, selected); len(conflicts) > 0 {
		return &ConflictError{Conflicts: conflicts}
	}

	if err := ApplyLayout(cfg.Root); err != nil {
		return err
	}
	if err := WriteGitExclude(cfg.Root); err != nil {
		return err
	}
	if err := PruneDeadSkillLinks(cfg.Root); err != nil {
		return err
	}
	for _, ref := range AppliedPresets(cfg.Root) {
		if !slices.ContainsFunc(selected, func(p *Preset) bool { return p.Ref == ref }) {
			if err := removePreset(cfg, ref); err != nil {
				return err
			}
		}
	}
	if err := pruneSkillCopies(cfg.Root, selected); err != nil {
		return err
	}
	for _, p := range selected {
		if err := CopySkills(cfg.Root, p); err != nil {
			return &PresetError{Ref: p.Ref, Err: err}
		}
		if err := UpsertSection(cfg.Root, p.Ref, p.Partial()); err != nil {
			return &PresetError{Ref: p.Ref, Err: err}
		}
		if err := MergePresetMCP(cfg.Root, p); err != nil {
			return &PresetError{Ref: p.Ref, Err: err}
		}
	}
	return nil
}

func selectPresets(cfg ApplyConfig) ([]*Preset, error) {
	var selected []*Preset
	for _, ref := range cfg.Presets {
		if slices.ContainsFunc(selected, func(p *Preset) bool { return p.Ref == ref }) {
			continue
		}
		p, err := FindPreset(cfg.LocalPresets, cfg.RemotePresets, ref)
		if err != nil {
			return nil, &PresetError{Ref: ref, Err: err}
		}
		selected = append(selected, p)
	}
	return selected, nil
}

func preflight(root string, selected []*Preset) []Conflict {
	conflicts := PreflightLayout(root)
	for _, p := range selected {
		for _, c := range PreflightPresetSkills(root, p.Skills) {
			if !slices.Contains(conflicts, c) {
				conflicts = append(conflicts, c)
			}
		}
	}
	return conflicts
}

func AppliedPresets(root string) []string {
	body := readFile(filepath.Join(root, AgentsFile))
	var refs []string
	for {
		_, rest, found := strings.Cut(body, openPrefix+"preset:")
		if !found {
			return refs
		}
		ref, after, ended := strings.Cut(rest, " -->")
		if !ended {
			return refs
		}
		refs = append(refs, ref)
		body = after
	}
}

func removePreset(cfg ApplyConfig, ref string) error {
	path := filepath.Join(cfg.Root, AgentsFile)
	body := readFile(path)
	open, closing := markers(ref)
	if stripped := removeSection(body, open, closing); stripped != body {
		if err := writeFileAtomic(path, []byte(stripped), projectModes.file); err != nil {
			return err
		}
	}

	p, err := FindPreset(cfg.LocalPresets, cfg.RemotePresets, ref)
	if err != nil {
		return nil
	}
	if err := unlinkSkills(cfg.Root, p); err != nil {
		return err
	}
	return removePresetMCP(cfg.Root, p)
}

func unlinkSkills(root string, p *Preset) error {
	for _, name := range p.Skills {
		target, err := filepath.Abs(filepath.Join(p.SkillsDir(), name))
		if err != nil {
			return err
		}
		link := filepath.Join(SkillsPath(root), name)
		if current, err := os.Readlink(link); err == nil && current == target {
			if err := os.Remove(link); err != nil {
				return err
			}
		}
	}
	return nil
}

func removeSection(body, open, closing string) string {
	head, rest, found := strings.Cut(body, open)
	if !found {
		return body
	}
	head = strings.TrimRight(head, "\n")
	_, tail, closed := strings.Cut(rest, closing)
	if !closed {
		return head + "\n"
	}
	tail = strings.TrimLeft(tail, "\n")
	switch {
	case head == "":
		return tail
	case tail == "":
		return head + "\n"
	default:
		return head + "\n\n" + tail
	}
}
