package paths

import (
	"crypto/sha256"
	"encoding/hex"
	"os"
	"path/filepath"
	"slices"
	"strings"
)

func Expand(home, path string) string {
	if len(path) > 0 && path[0] == '~' {
		return filepath.Join(home, path[1:])
	}
	return path
}

func Abbreviate(home, path string) string {
	if strings.HasPrefix(path, home) {
		return "~" + path[len(home):]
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
		if !e.IsDir() {
			continue
		}
		if name == ".claude" || numberedAccount(name) {
			found = append(found, filepath.Join(home, name))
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

func ConfigDir(home string) string {
	return filepath.Join(home, ".config", "claudex")
}

func GlobalPluginDir(config string) string {
	return filepath.Join(config, "global")
}

func PresetsDir(config string) string {
	return filepath.Join(config, "presets")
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

func MCPLibraryFile(config string) string {
	return filepath.Join(config, "mcp-library.json")
}

func DefaultsFile(config string) string {
	return filepath.Join(config, "defaults.json")
}

func SettingsSchemaFile(config string) string {
	return filepath.Join(config, "settings-schema.json")
}

func AgyLogFile(config, project string) string {
	return filepath.Join(config, "agy-logs", project+".log")
}

func ProjectsDir(config string) string {
	return filepath.Join(config, "projects")
}

func ResumeStash(config, projectDir string) string {
	sum := sha256.Sum256([]byte(projectDir))
	return filepath.Join(config, "resume-stash", filepath.Base(projectDir)+"-"+hex.EncodeToString(sum[:6])+".md")
}
