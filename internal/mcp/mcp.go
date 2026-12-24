package mcp

import (
	"encoding/json/jsontext"
	"encoding/json/v2"
	"fmt"
	"maps"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"

	"github.com/tanq16/claudex/internal/fsutil"
)

const projectFile = ".mcp.json"

func ProjectServers(dir string) (map[string]jsontext.Value, error) {
	doc, err := readProject(dir)
	if err != nil {
		return nil, err
	}
	servers := map[string]jsontext.Value{}
	if raw, ok := doc["mcpServers"]; ok {
		if err := json.Unmarshal(raw, &servers); err != nil {
			return nil, fmt.Errorf("mcpServers in %s is not an object: %w", projectFile, err)
		}
	}
	return servers, nil
}

func ProjectNames(dir string) []string {
	servers, err := ProjectServers(dir)
	if err != nil {
		return nil
	}
	return slices.Sorted(maps.Keys(servers))
}

func ACPServers(dir string, picked map[string]jsontext.Value) ([]any, error) {
	servers, err := ProjectServers(dir)
	if err != nil {
		return nil, err
	}
	maps.Copy(servers, picked)
	out := []any{}
	for _, name := range slices.Sorted(maps.Keys(servers)) {
		var c struct {
			Type    string            `json:"type"`
			URL     string            `json:"url"`
			Headers map[string]string `json:"headers"`
			Command string            `json:"command"`
			Args    []string          `json:"args"`
			Env     map[string]string `json:"env"`
		}
		if json.Unmarshal(servers[name], &c) != nil {
			continue
		}
		switch c.Type {
		case "http":
			out = append(out, map[string]any{"type": c.Type, "name": name, "url": c.URL, "headers": pairs(c.Headers)})
		case "", "stdio":
			args := c.Args
			if args == nil {
				args = []string{}
			}
			out = append(out, map[string]any{"name": name, "command": absCommand(dir, c.Command), "args": args, "env": pairs(c.Env)})
		}
	}
	return out, nil
}

func absCommand(dir, command string) string {
	if filepath.IsAbs(command) {
		return command
	}
	if strings.ContainsRune(command, filepath.Separator) {
		return filepath.Join(dir, command)
	}
	if resolved, err := exec.LookPath(command); err == nil {
		return resolved
	}
	return command
}

func pairs(m map[string]string) []map[string]string {
	out := make([]map[string]string, 0, len(m))
	for _, k := range slices.Sorted(maps.Keys(m)) {
		out = append(out, map[string]string{"name": k, "value": m[k]})
	}
	return out
}

func readProject(dir string) (map[string]jsontext.Value, error) {
	doc := map[string]jsontext.Value{}
	if err := fsutil.ReadJSON(filepath.Join(dir, projectFile), &doc); err != nil {
		return nil, err
	}
	return doc, nil
}
