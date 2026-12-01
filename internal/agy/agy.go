package agy

import (
	"bufio"
	"bytes"
	"cmp"
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"

	"github.com/tanq16/claudex/internal/accounts"
)

const (
	Binary       = "agy"
	MinVersion   = "1.5.19"
	NoAutoUpdate = "AGY_CLI_DISABLE_AUTO_UPDATE=true"
)

var levels = []string{"low", "medium", "high", "xhigh", "max"}

type Entry struct {
	ID   string `json:"modelId"`
	Name string `json:"name"`
}

type Model struct {
	Value   string   `json:"value"`
	Label   string   `json:"label"`
	Efforts []string `json:"efforts"`
}

func Group(entries []Entry) []Model {
	var models []Model
	single := map[string]Entry{}
	for _, e := range entries {
		value, label, level := e.ID, e.Name, ""
		if base, suffix, ok := strings.CutLast(e.Name, " ("); ok {
			lvl := strings.ToLower(strings.TrimSuffix(suffix, ")"))
			if family, cut := strings.CutSuffix(e.ID, "-"+lvl); cut && slices.Contains(levels, lvl) {
				value, label, level = family, base, lvl
			}
		}
		i := slices.IndexFunc(models, func(m Model) bool { return m.Value == value })
		if i < 0 {
			models = append(models, Model{Value: value, Label: label, Efforts: []string{}})
			i = len(models) - 1
			single[value] = e
		}
		if level != "" {
			models[i].Efforts = append(models[i].Efforts, level)
		}
	}
	for i, m := range models {
		if len(m.Efforts) == 1 {
			e := single[m.Value]
			models[i] = Model{Value: e.ID, Label: e.Name, Efforts: []string{}}
			continue
		}
		slices.SortFunc(models[i].Efforts, func(a, b string) int {
			return cmp.Compare(slices.Index(levels, a), slices.Index(levels, b))
		})
	}
	return models
}

func Catalog(ctx context.Context) ([]Model, error) {
	cmd := exec.CommandContext(ctx, Binary, "models")
	cmd.Env = append(os.Environ(), NoAutoUpdate)
	out, err := cmd.Output()
	if err != nil {
		return nil, err
	}
	var entries []Entry
	sc := bufio.NewScanner(bytes.NewReader(out))
	for sc.Scan() {
		if id, name, ok := strings.Cut(sc.Text(), "\t"); ok {
			entries = append(entries, Entry{ID: strings.TrimSpace(id), Name: strings.TrimSpace(name)})
		}
	}
	return Group(entries), sc.Err()
}

func Supported(version string) bool {
	have, want := strings.Split(version, "."), strings.Split(MinVersion, ".")
	for i, w := range want {
		if i >= len(have) {
			return false
		}
		h, err := strconv.Atoi(have[i])
		if err != nil {
			return false
		}
		n, _ := strconv.Atoi(w)
		if h != n {
			return h > n
		}
	}
	return true
}

func DataDir(home string) string {
	return filepath.Join(home, ".gemini", "antigravity-cli")
}

func Defaults() *accounts.Defaults {
	return &accounts.Defaults{
		Settings: map[string]any{"allowNonWorkspaceAccess": true},
		Written:  map[string][]string{},
	}
}
