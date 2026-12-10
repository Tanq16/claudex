package convo

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

type Transcript struct {
	Path    string
	ModTime time.Time
}

func Transcripts(configDir, projectPath string) ([]Transcript, error) {
	dir := ProjectDir(configDir, projectPath)
	entries, err := os.ReadDir(dir)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var files []Transcript
	for _, e := range entries {
		if !e.Type().IsRegular() || !strings.HasSuffix(e.Name(), ".jsonl") {
			continue
		}
		if info, err := e.Info(); err == nil {
			files = append(files, Transcript{filepath.Join(dir, e.Name()), info.ModTime()})
		}
	}
	slices.SortFunc(files, func(a, b Transcript) int { return b.ModTime.Compare(a.ModTime) })
	return files, nil
}
