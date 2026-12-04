package convo

import (
	"errors"
	"os"
	"strings"
	"time"
)

func SessionIDs(configDir, projectPath string) ([]string, error) {
	entries, err := os.ReadDir(ProjectDir(configDir, projectPath))
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var ids []string
	for _, e := range entries {
		if id, ok := strings.CutSuffix(e.Name(), ".jsonl"); ok && e.Type().IsRegular() {
			ids = append(ids, id)
		}
	}
	return ids, nil
}

func LastActivity(configDir, projectPath string) time.Time {
	entries, err := os.ReadDir(ProjectDir(configDir, projectPath))
	if err != nil {
		return time.Time{}
	}
	var latest time.Time
	for _, e := range entries {
		if !strings.HasSuffix(e.Name(), ".jsonl") {
			continue
		}
		if info, err := e.Info(); err == nil && info.ModTime().After(latest) {
			latest = info.ModTime()
		}
	}
	return latest
}
