package accounts

import (
	"encoding/json/jsontext"
	"encoding/json/v2"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/tanq16/claudex/internal/fsutil"
)

func Configure(dir string, statusline []byte, d *Defaults) error {
	info, err := os.Stat(dir)
	if err != nil || !info.IsDir() {
		return fmt.Errorf("account config dir not found: %s", dir)
	}

	statuslinePath := filepath.Join(dir, "statusline.sh")
	if err := os.WriteFile(statuslinePath, statusline, 0o755); err != nil {
		return err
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
	for key, value := range owned {
		setPath(settings, key, value)
	}
	setPath(settings, statuslineKey, statuslinePath)

	out, err := json.Marshal(settings, jsontext.WithIndent("  "))
	if err != nil {
		return err
	}
	out = append(out, '\n')
	if err := fsutil.WriteFileAtomic(settingsPath, out, 0o644); err != nil {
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
