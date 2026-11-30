package accounts

import (
	"bytes"
	"context"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"fmt"
	"maps"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
)

type Global struct {
	Kind string `json:"kind"`
	Name string `json:"name"`
	Path string `json:"path"`
}

func Globals(dir, defaultDir string) ([]Global, error) {
	var found []Global
	add := func(kind, path string) {
		found = append(found, Global{Kind: kind, Name: filepath.Base(path), Path: path})
	}
	addEntries := func(kind, root string) error {
		list, err := visible(root)
		for _, e := range list {
			add(kind, filepath.Join(root, e.Name()))
		}
		return err
	}

	skills := filepath.Join(dir, "skills")
	top, err := visible(skills)
	if err != nil {
		return nil, err
	}
	for _, e := range top {
		path := filepath.Join(skills, e.Name())
		if e.Name() != "synced" || !e.IsDir() {
			add("skill", path)
			continue
		}
		buckets, err := visible(path)
		if err != nil {
			return nil, err
		}
		for _, b := range buckets {
			bucket := filepath.Join(path, b.Name())
			if !b.IsDir() {
				add("skill", bucket)
				continue
			}
			if err := addEntries("skill", bucket); err != nil {
				return nil, err
			}
		}
	}

	if err := addEntries("agent", filepath.Join(dir, "agents")); err != nil {
		return nil, err
	}
	if err := addEntries("command", filepath.Join(dir, "commands")); err != nil {
		return nil, err
	}

	memory := filepath.Join(dir, "CLAUDE.md")
	if _, err := os.Lstat(memory); err == nil {
		add("rule", memory)
	} else if !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	if err := addEntries("rule", filepath.Join(dir, "rules")); err != nil {
		return nil, err
	}

	configPath := ClaudeJSON(dir, defaultDir)
	servers, err := userMCPServers(configPath)
	if err != nil {
		return nil, err
	}
	for _, name := range servers {
		found = append(found, Global{Kind: "mcp", Name: name, Path: configPath})
	}

	plugins, err := userPlugins(filepath.Join(dir, "plugins", "installed_plugins.json"))
	if err != nil {
		return nil, err
	}
	return append(found, plugins...), nil
}

func userMCPServers(path string) ([]string, error) {
	var doc struct {
		MCPServers map[string]jsontext.Value `json:"mcpServers"`
	}
	if err := readJSON(path, &doc); err != nil {
		return nil, err
	}
	return slices.Sorted(maps.Keys(doc.MCPServers)), nil
}

func userPlugins(path string) ([]Global, error) {
	var doc struct {
		Plugins map[string][]struct {
			Scope       string `json:"scope"`
			InstallPath string `json:"installPath"`
		} `json:"plugins"`
	}
	if err := readJSON(path, &doc); err != nil {
		return nil, err
	}
	var found []Global
	for _, id := range slices.Sorted(maps.Keys(doc.Plugins)) {
		for _, install := range doc.Plugins[id] {
			if install.Scope == "user" {
				found = append(found, Global{Kind: "plugin", Name: id, Path: install.InstallPath})
				break
			}
		}
	}
	return found, nil
}

func readJSON(path string, v any) error {
	data, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if err := json.Unmarshal(data, v); err != nil {
		return fmt.Errorf("%s is not valid JSON: %w", path, err)
	}
	return nil
}

func ClearGlobals(ctx context.Context, dir, defaultDir string, confirmed []Global) (int, error) {
	current, err := Globals(dir, defaultDir)
	if err != nil {
		return 0, err
	}
	removed := 0
	for _, g := range current {
		if !slices.Contains(confirmed, g) {
			continue
		}
		var err error
		switch g.Kind {
		case "mcp":
			err = runClaude(ctx, dir, defaultDir, "mcp", "remove", "--scope", "user", g.Name)
		case "plugin":
			err = runClaude(ctx, dir, defaultDir, "plugin", "uninstall", "--scope", "user", g.Name)
		default:
			err = os.RemoveAll(g.Path)
		}
		if err != nil {
			return removed, err
		}
		removed++
	}
	return removed, nil
}

func runClaude(ctx context.Context, dir, defaultDir string, args ...string) error {
	cmd := exec.CommandContext(ctx, "claude", args...)
	cmd.Dir = dir
	cmd.Env = Env(dir, defaultDir)
	if out, err := cmd.CombinedOutput(); err != nil {
		return fmt.Errorf("claude %s: %w: %s", strings.Join(args, " "), err, bytes.TrimSpace(out))
	}
	return nil
}

func visible(dir string) ([]os.DirEntry, error) {
	entries, err := os.ReadDir(dir)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return slices.DeleteFunc(entries, func(e os.DirEntry) bool { return strings.HasPrefix(e.Name(), ".") }), nil
}
