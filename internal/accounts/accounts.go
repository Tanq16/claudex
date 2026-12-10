package accounts

import (
	"encoding/json/v2"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
)

func Configure(dir string, d *Defaults) error {
	info, err := os.Stat(dir)
	if err != nil || !info.IsDir() {
		return fmt.Errorf("account config dir not found: %s", dir)
	}

	settingsPath := filepath.Join(dir, "settings.json")
	settings := map[string]any{}
	if data, err := os.ReadFile(settingsPath); err == nil {
		if err := json.Unmarshal(data, &settings); err != nil {
			return fmt.Errorf("existing %s is not valid JSON; refusing to overwrite: %w", settingsPath, err)
		}
	} else if !os.IsNotExist(err) {
		return err
	}

	for _, key := range d.stale(dir) {
		deletePath(settings, key)
	}
	for key, value := range d.Settings {
		setPath(settings, key, value)
	}

	if err := writeSettings(dir, settings); err != nil {
		return err
	}
	d.Written[dir] = slices.Sorted(maps.Keys(d.Settings))
	return nil
}

func Env(dir, defaultDir string) []string {
	base := os.Environ()
	env := make([]string, 0, len(base)+1)
	for _, e := range base {
		if !strings.HasPrefix(e, "CLAUDE_CONFIG_DIR=") {
			env = append(env, e)
		}
	}
	if dir != defaultDir {
		env = append(env, "CLAUDE_CONFIG_DIR="+dir)
	}
	return env
}
