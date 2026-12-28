package paths

import (
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
)

func Expand(home, path string) string {
	if len(path) > 0 && path[0] == '~' {
		return filepath.Join(home, path[1:])
	}
	return path
}

func Abbreviate(home, path string) string {
	if rest, ok := strings.CutPrefix(path, home); ok && (rest == "" || rest[0] == filepath.Separator) {
		return "~" + rest
	}
	return path
}

func DefaultAccount(home string) string {
	return filepath.Join(home, ".claude")
}

func DiscoverAccounts(home string) []string {
	entries, err := os.ReadDir(home)
	if err != nil {
		return []string{DefaultAccount(home)}
	}

	var found []string
	for _, e := range entries {
		name := e.Name()
		if name != ".claude" && !numberedAccount(name) {
			continue
		}
		dir := filepath.Join(home, name)
		if info, err := os.Stat(dir); err == nil && info.IsDir() {
			found = append(found, dir)
		}
	}

	if len(found) == 0 {
		return []string{DefaultAccount(home)}
	}

	slices.Sort(found)
	return found
}

func numberedAccount(name string) bool {
	suffix, ok := strings.CutPrefix(name, ".claude")
	if !ok || suffix == "" {
		return false
	}
	for _, r := range suffix {
		if r < '0' || r > '9' {
			return false
		}
	}
	return true
}

func AccountNumber(dir string) int {
	n, _ := strconv.Atoi(strings.TrimPrefix(filepath.Base(dir), ".claude"))
	return max(n, 1)
}

func ConfigDir(home string) string {
	return filepath.Join(home, ".config", "claudex")
}

func RemotePresetsDir(config string) string {
	return filepath.Join(config, "remote-presets")
}

func ImagesDir(config string) string {
	return filepath.Join(config, "images")
}

func StateFile(config string) string {
	return filepath.Join(config, "state.json")
}

func LockFile(config string) string {
	return filepath.Join(config, "claudex.lock")
}

func SnippetsFile(config string) string {
	return filepath.Join(config, "snippets.json")
}

func MCPServersFile(config string) string {
	return filepath.Join(config, "mcp-servers.json")
}

func MCPSessionsDir(config string) string {
	return filepath.Join(config, "mcp-sessions")
}

func MCPSessionFile(config, project string) string {
	return filepath.Join(MCPSessionsDir(config), project+".json")
}

func DictationFile(config string) string {
	return filepath.Join(config, "dictation.json")
}

func DictationHistoryDir(config string) string {
	return filepath.Join(config, "dictations")
}

func SpeechDir(config string) string {
	return filepath.Join(config, "speech")
}

func DefaultsFile(config string) string {
	return filepath.Join(config, "defaults.json")
}

func AgyDefaultsFile(config string) string {
	return filepath.Join(config, "agy-defaults.json")
}

func SettingsSchemaFile(config string) string {
	return filepath.Join(config, "settings-schema.json")
}

func AgySettingsSchemaFile(config string) string {
	return filepath.Join(config, "agy-settings-schema.json")
}

func AgyLogFile(config, project string) string {
	return filepath.Join(config, "agy-logs", project+".log")
}

func ProjectsDir(config string) string {
	return filepath.Join(config, "projects")
}

func UsageProbeDir(config string) string {
	return filepath.Join(config, "usage-probe")
}
