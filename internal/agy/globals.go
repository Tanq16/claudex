package agy

import (
	"bytes"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"slices"

	"github.com/tanq16/claudex/internal/accounts"
	"github.com/tanq16/claudex/internal/fsutil"
)

func mcpConfig(home string) string {
	return filepath.Join(home, ".gemini", "config", "mcp_config.json")
}

func Globals(home string) ([]accounts.Global, error) {
	g := filepath.Join(home, ".gemini")
	var found []accounts.Global
	for _, d := range [][2]string{
		{"skill", filepath.Join(g, "config", "skills")},
		{"skill", filepath.Join(g, "skills")},
		{"skill", filepath.Join(g, "antigravity-cli", "skills")},
		{"agent", filepath.Join(g, "config", "agents")},
		{"rule", filepath.Join(g, "config", "rules")},
	} {
		list, err := accounts.Visible(d[1])
		if err != nil {
			return nil, err
		}
		for _, e := range list {
			found = append(found, accounts.Global{Kind: d[0], Name: e.Name(), Path: filepath.Join(d[1], e.Name())})
		}
	}
	for _, path := range []string{filepath.Join(g, "AGENTS.md"), filepath.Join(g, "GEMINI.md"), filepath.Join(g, "config", "AGENTS.md"), filepath.Join(g, "config", "GEMINI.md")} {
		if _, err := os.Lstat(path); err == nil {
			found = append(found, accounts.Global{Kind: "rule", Name: filepath.Base(path), Path: path})
		} else if !errors.Is(err, os.ErrNotExist) {
			return nil, err
		}
	}
	path := mcpConfig(home)
	doc, err := readMCP(path)
	if err != nil {
		return nil, err
	}
	var servers map[string]jsontext.Value
	if raw, ok := doc["mcpServers"]; ok {
		if err := json.Unmarshal(raw, &servers); err != nil {
			return nil, fmt.Errorf("mcpServers in %s is not an object: %w", path, err)
		}
	}
	for _, name := range slices.Sorted(maps.Keys(servers)) {
		found = append(found, accounts.Global{Kind: "mcp", Name: name, Path: path})
	}
	return found, nil
}

func readMCP(path string) (map[string]jsontext.Value, error) {
	data, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if len(bytes.TrimSpace(data)) == 0 {
		return nil, nil
	}
	doc := map[string]jsontext.Value{}
	if err := json.Unmarshal(data, &doc); err != nil {
		return nil, fmt.Errorf("%s is not valid JSON: %w", path, err)
	}
	return doc, nil
}

func ClearGlobals(home string, confirmed []accounts.Global) (int, error) {
	current, err := Globals(home)
	if err != nil {
		return 0, err
	}
	removed := 0
	var servers []string
	for _, g := range current {
		if !slices.Contains(confirmed, g) {
			continue
		}
		if g.Kind == "mcp" {
			servers = append(servers, g.Name)
			continue
		}
		if err := os.RemoveAll(g.Path); err != nil {
			return removed, err
		}
		removed++
	}
	if len(servers) == 0 {
		return removed, nil
	}
	if err := removeServers(mcpConfig(home), servers); err != nil {
		return removed, err
	}
	return removed + len(servers), nil
}

func removeServers(path string, names []string) error {
	doc, err := readMCP(path)
	if err != nil {
		return err
	}
	servers := map[string]jsontext.Value{}
	if err := json.Unmarshal(doc["mcpServers"], &servers); err != nil {
		return err
	}
	for _, name := range names {
		delete(servers, name)
	}
	if doc["mcpServers"], err = json.Marshal(servers); err != nil {
		return err
	}
	out, err := json.Marshal(doc, jsontext.WithIndent("  "), json.Deterministic(true))
	if err != nil {
		return err
	}
	info, err := os.Stat(path)
	if err != nil {
		return err
	}
	return fsutil.WriteFileAtomic(path, append(out, '\n'), info.Mode().Perm())
}
