package workspace

import (
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
)

const PresetMCPName = "mcp.json"

var placeholder = regexp.MustCompile(`\$\{([A-Za-z_][A-Za-z0-9_]*)\}`)

func (p Preset) MCPServers() (map[string]jsontext.Value, error) {
	path := filepath.Join(p.Dir, PresetMCPName)
	data, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var doc struct {
		MCPServers map[string]jsontext.Value `json:"mcpServers"`
	}
	if err := json.Unmarshal(data, &doc); err != nil {
		return nil, fmt.Errorf("%s is not valid JSON: %w", path, err)
	}
	for name, v := range doc.MCPServers {
		if v.Kind() != '{' {
			return nil, fmt.Errorf("mcpServers.%s in %s is not an object", name, path)
		}
	}
	return doc.MCPServers, nil
}

func mcpDocument(servers map[string]jsontext.Value, vars map[string]string) ([]byte, error) {
	filled := map[string]any{}
	missing := map[string]bool{}
	for name, raw := range servers {
		var v any
		if err := json.Unmarshal(raw, &v); err != nil {
			return nil, err
		}
		filled[name] = fill(v, vars, missing)
	}
	if len(missing) > 0 {
		names := slices.Sorted(maps.Keys(missing))
		if len(names) == 1 {
			return nil, stop("missing variable %s; add it under Settings, Variables", names[0])
		}
		return nil, stop("missing variables %s; add them under Settings, Variables", strings.Join(names, ", "))
	}
	data, err := json.Marshal(map[string]any{"mcpServers": filled}, jsontext.WithIndent("  "), json.Deterministic(true))
	if err != nil {
		return nil, err
	}
	return append(data, '\n'), nil
}

func fill(v any, vars map[string]string, missing map[string]bool) any {
	switch t := v.(type) {
	case string:
		return placeholder.ReplaceAllStringFunc(t, func(m string) string {
			name := m[2 : len(m)-1]
			value, ok := vars[name]
			if !ok {
				missing[name] = true
			}
			return value
		})
	case map[string]any:
		for k, x := range t {
			t[k] = fill(x, vars, missing)
		}
	case []any:
		for i, x := range t {
			t[i] = fill(x, vars, missing)
		}
	}
	return v
}
