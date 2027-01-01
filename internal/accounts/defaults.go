package accounts

import (
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/tanq16/claudex/internal/fsutil"
)

var Builtin = map[string]any{
	"attribution.commit":                  "",
	"attribution.pr":                      "",
	"effortLevel":                         "xhigh",
	"tui":                                 "fullscreen",
	"outputStyle":                         "Concise",
	"autoMemoryEnabled":                   false,
	"autoCompactEnabled":                  true,
	"idleCompaction":                      false,
	"cleanupPeriodDays":                   180,
	"skipDangerousModePermissionPrompt":   true,
	"enableAllProjectMcpServers":          true,
	"enableArtifact":                      false,
	"feedbackDrafts":                      "off",
	"feedbackSurveyRate":                  0,
	"disableBundledSkills":                true,
	"syncClaudeAiSkills":                  false,
	"syncClaudeAiPlugins":                 false,
	"includeGitInstructions":              false,
	"spinnerTipsEnabled":                  false,
	"promptSuggestionEnabled":             false,
	"awaySummaryEnabled":                  false,
	"env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE": "90",
	// Claude Code ignores 0 in these two, and its reminder to post progress notes comes back.
	"env.CLAUDE_CODE_SILENT_TURN_REMINDER_SECONDS": "1000000",
	"env.CLAUDE_CODE_SILENT_TURN_REMINDER_TURNS":   "1000000",
	"env.DISABLE_AUTOUPDATER":                      "1",
	"env.ENABLE_CLAUDEAI_MCP_SERVERS":              "false",
}

type Defaults struct {
	Settings map[string]any      `json:"settings"`
	Written  map[string][]string `json:"written,omitempty"`
}

func LoadDefaults(path string, builtin map[string]any) (*Defaults, error) {
	d := &Defaults{}
	data, err := os.ReadFile(path)
	switch {
	case errors.Is(err, os.ErrNotExist):
		d.Settings = maps.Clone(builtin)
	case err != nil:
		return nil, err
	default:
		if err := json.Unmarshal(data, d); err != nil {
			return nil, fmt.Errorf("%s is not valid JSON: %w", path, err)
		}
	}
	if d.Settings == nil {
		d.Settings = map[string]any{}
	}
	if d.Written == nil {
		d.Written = map[string][]string{}
	}
	return d, nil
}

func (d *Defaults) Save(path string) error {
	return fsutil.WriteJSON(path, d)
}

func (d *Defaults) Set(key string, value any) error {
	if key == "" || slices.Contains(strings.Split(key, "."), "") {
		return fmt.Errorf("%q is not a settings key", key)
	}
	if value == nil {
		return fmt.Errorf("%s needs a value", key)
	}
	for other := range d.Settings {
		if other != key && (strings.HasPrefix(other, key+".") || strings.HasPrefix(key, other+".")) {
			return fmt.Errorf("%s overlaps the active key %s; reset that one first", key, other)
		}
	}
	d.Settings[key] = value
	return nil
}

func (d *Defaults) Reset(key string) bool {
	_, ok := d.Settings[key]
	delete(d.Settings, key)
	return ok
}

func (d *Defaults) Changes(builtin map[string]any) []Drift {
	all := maps.Clone(builtin)
	maps.Copy(all, d.Settings)
	changes := []Drift{}
	for _, key := range slices.Sorted(maps.Keys(all)) {
		want, shipped := builtin[key]
		got, saved := d.Settings[key]
		change := Drift{Key: key, Expected: "unset", Actual: "missing"}
		if shipped {
			change.Expected = display(want)
		}
		if saved {
			change.Actual = display(got)
		}
		if shipped != saved || change.Expected != change.Actual {
			changes = append(changes, change)
		}
	}
	return changes
}

func (d *Defaults) Restore(builtin map[string]any) {
	d.Settings = maps.Clone(builtin)
}

func (d *Defaults) Claim(dir string) {
	settings, err := readSettings(dir)
	if err != nil {
		return
	}
	var keys []string
	for key, want := range d.Settings {
		if got, ok := getPath(settings, key); ok && display(got) == display(want) {
			keys = append(keys, key)
		}
	}
	if len(keys) > 0 {
		slices.Sort(keys)
		d.Written[dir] = keys
	}
}

func (d *Defaults) stale(dir string) []string {
	var keys []string
	for _, key := range d.Written[dir] {
		if _, active := d.Settings[key]; !active {
			keys = append(keys, key)
		}
	}
	return keys
}

func (d *Defaults) Manages(key string) bool {
	for active := range d.Settings {
		if key == active || strings.HasPrefix(key, active+".") {
			return true
		}
	}
	return false
}

func (d *Defaults) splitter(schemaKeys []string) func(string) bool {
	keys := slices.Concat(schemaKeys, slices.Collect(maps.Keys(d.Settings)))
	return func(path string) bool {
		return slices.ContainsFunc(keys, func(k string) bool { return strings.HasPrefix(k, path+".") })
	}
}

func walk(m map[string]any, prefix string, descend func(string) bool, visit func(string, any)) {
	for _, name := range slices.Sorted(maps.Keys(m)) {
		path := name
		if prefix != "" {
			path = prefix + "." + name
		}
		if child, ok := m[name].(map[string]any); ok && len(child) > 0 && descend(path) {
			walk(child, path, descend, visit)
			continue
		}
		visit(path, m[name])
	}
}

type Drift struct {
	Key      string `json:"key"`
	Expected string `json:"expected"`
	Actual   string `json:"actual"`
}

type Unmanaged struct {
	Key   string `json:"key"`
	Value string `json:"value"`
}

type Report struct {
	Found     bool
	Drift     []Drift
	Unmanaged []Unmanaged
}

func readSettings(dir string) (map[string]any, error) {
	data, err := os.ReadFile(filepath.Join(dir, "settings.json"))
	if err != nil {
		return nil, err
	}
	settings := map[string]any{}
	if err := json.Unmarshal(data, &settings); err != nil {
		return nil, err
	}
	return settings, nil
}

func Audit(dir string, d *Defaults, schemaKeys []string) Report {
	settings, err := readSettings(dir)
	if errors.Is(err, os.ErrNotExist) {
		return Report{}
	}
	if err != nil {
		return Report{Found: true, Drift: []Drift{{Key: "settings.json", Expected: "readable JSON", Actual: err.Error()}}}
	}
	return Report{Found: true, Drift: drift(dir, settings, d), Unmanaged: d.unmanaged(settings, schemaKeys)}
}

func (d *Defaults) unmanaged(settings map[string]any, schemaKeys []string) []Unmanaged {
	split := d.splitter(schemaKeys)
	var found []Unmanaged
	walk(settings, "", func(path string) bool { return !d.Manages(path) && split(path) }, func(key string, value any) {
		if !d.Manages(key) {
			found = append(found, Unmanaged{Key: key, Value: display(value)})
		}
	})
	return found
}

func Lookup(dir, key string) (any, error) {
	settings, err := readSettings(dir)
	if err != nil {
		return nil, err
	}
	value, ok := getPath(settings, key)
	if !ok {
		return nil, fmt.Errorf("%s is not set in %s", key, filepath.Join(dir, "settings.json"))
	}
	return value, nil
}

func RemoveKey(dir, key string) error {
	settings, err := readSettings(dir)
	if err != nil {
		return err
	}
	if _, ok := getPath(settings, key); !ok {
		return fmt.Errorf("%s is not set in %s", key, filepath.Join(dir, "settings.json"))
	}
	deletePath(settings, key)
	return writeSettings(dir, settings)
}

func writeSettings(dir string, settings map[string]any) error {
	out, err := json.Marshal(settings, jsontext.WithIndent("  "), json.Deterministic(true))
	if err != nil {
		return err
	}
	path := filepath.Join(dir, "settings.json")
	return fsutil.WriteFileAtomic(path, append(out, '\n'), fsutil.Mode(path, 0o644))
}

func drift(dir string, settings map[string]any, d *Defaults) []Drift {
	var drift []Drift
	for _, key := range slices.Sorted(maps.Keys(d.Settings)) {
		want := d.Settings[key]
		got, ok := getPath(settings, key)
		switch {
		case !ok:
			drift = append(drift, Drift{Key: key, Expected: display(want), Actual: "missing"})
		case display(got) != display(want):
			drift = append(drift, Drift{Key: key, Expected: display(want), Actual: display(got)})
		}
	}

	for _, key := range d.stale(dir) {
		if got, ok := getPath(settings, key); ok {
			drift = append(drift, Drift{Key: key, Expected: "unset", Actual: display(got)})
		}
	}
	return drift
}

func display(v any) string {
	if s, ok := v.(string); ok {
		return s
	}
	data, err := json.Marshal(v, json.Deterministic(true))
	if err != nil {
		return "unreadable"
	}
	return string(data)
}

func setPath(m map[string]any, key string, value any) {
	head, rest, nested := strings.Cut(key, ".")
	if !nested {
		m[key] = value
		return
	}
	child, ok := m[head].(map[string]any)
	if !ok {
		child = map[string]any{}
		m[head] = child
	}
	setPath(child, rest, value)
}

func getPath(m map[string]any, key string) (any, bool) {
	head, rest, nested := strings.Cut(key, ".")
	v, ok := m[head]
	if !ok || !nested {
		return v, ok
	}
	child, ok := v.(map[string]any)
	if !ok {
		return nil, false
	}
	return getPath(child, rest)
}

func deletePath(m map[string]any, key string) {
	head, rest, nested := strings.Cut(key, ".")
	if !nested {
		delete(m, key)
		return
	}
	child, ok := m[head].(map[string]any)
	if !ok {
		return
	}
	deletePath(child, rest)
	if len(child) == 0 {
		delete(m, head)
	}
}
