package accounts

import (
	"bytes"
	"context"
	"encoding/json/jsontext"
	"errors"
	"fmt"
	"maps"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"

	"github.com/tanq16/claudex/internal/fsutil"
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
		list, err := Visible(root)
		for _, e := range list {
			add(kind, filepath.Join(root, e.Name()))
		}
		return err
	}

	skills := filepath.Join(dir, "skills")
	top, err := Visible(skills)
	if err != nil {
		return nil, err
	}
	for _, e := range top {
		path := filepath.Join(skills, e.Name())
		if e.Name() != "synced" || !e.IsDir() {
			add("skill", path)
			continue
		}
		buckets, err := Visible(path)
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
	found = append(found, plugins...)

	for _, d := range [][2]string{{"style", "output-styles"}, {"workflow", "workflows"}, {"theme", "themes"}} {
		if err := addEntries(d[0], filepath.Join(dir, d[1])); err != nil {
			return nil, err
		}
	}

	if settings, err := readSettings(dir); err == nil {
		path := filepath.Join(dir, "settings.json")
		if m, ok := settings["extraKnownMarketplaces"].(map[string]any); ok {
			for _, name := range slices.Sorted(maps.Keys(m)) {
				found = append(found, Global{Kind: "marketplace", Name: name, Path: path})
			}
		}
		for _, key := range []string{"hooks", "statusLine"} {
			if _, ok := settings[key]; ok {
				found = append(found, Global{Kind: "setting", Name: key, Path: path})
			}
		}
	}
	return found, nil
}

func userMCPServers(path string) ([]string, error) {
	var doc struct {
		MCPServers map[string]jsontext.Value `json:"mcpServers"`
	}
	if err := fsutil.ReadJSON(path, &doc); err != nil {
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
	if err := fsutil.ReadJSON(path, &doc); err != nil {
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
		case "marketplace":
			err = removeMarketplace(ctx, dir, defaultDir, g.Name)
		case "setting":
			err = RemoveKey(dir, g.Name)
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

func removeMarketplace(ctx context.Context, dir, defaultDir, name string) error {
	var known map[string]jsontext.Value
	if err := fsutil.ReadJSON(filepath.Join(dir, "plugins", "known_marketplaces.json"), &known); err != nil {
		return err
	}
	if _, ok := known[name]; ok {
		return runClaude(ctx, dir, defaultDir, "plugin", "marketplace", "remove", "--scope", "user", name)
	}
	settings, err := readSettings(dir)
	if err != nil {
		return err
	}
	declared, _ := settings["extraKnownMarketplaces"].(map[string]any)
	delete(declared, name)
	if len(declared) == 0 {
		delete(settings, "extraKnownMarketplaces")
	}
	return writeSettings(dir, settings)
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

func Visible(dir string) ([]os.DirEntry, error) {
	entries, err := os.ReadDir(dir)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return slices.DeleteFunc(entries, func(e os.DirEntry) bool { return strings.HasPrefix(e.Name(), ".") }), nil
}
