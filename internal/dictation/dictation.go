package dictation

import (
	"context"
	"errors"
	"log/slog"
	"maps"
	"path/filepath"
	"runtime/debug"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/tanq16/claudex/internal/fsutil"
	"github.com/tanq16/claudex/internal/speech"
)

const idleWorker = 10 * time.Minute

var (
	ErrNoWord  = errors.New("write the word")
	ErrRunning = errors.New("stop the running dictation first")
)

type Word struct {
	Word string `json:"word"`
	Note string `json:"note,omitempty"`
}

type Settings struct {
	Enabled bool                   `json:"enabled,omitzero"`
	Model   string                 `json:"model,omitempty"`
	Custom  []Model                `json:"custom,omitempty"`
	Checked map[string]speech.Info `json:"checked,omitempty"`
	Words   []Word                 `json:"words,omitempty"`
	Rules   string                 `json:"rules,omitempty"`
}

type Config struct {
	File    string
	Dir     string
	Version string
}

type Manager struct {
	cfg    Config
	ctx    context.Context
	engine sync.Mutex

	mu       sync.Mutex
	settings Settings
	jobs     map[string]*job
	watchers map[chan struct{}]struct{}
	active   *Recording

	workerMu sync.Mutex
	worker   *speech.Worker
	loaded   string
	idle     *time.Timer
}

type ModelView struct {
	Model
	State      string `json:"state"`
	Done       int64  `json:"done,omitzero"`
	Total      int64  `json:"total,omitzero"`
	Error      string `json:"error,omitempty"`
	Dictionary bool   `json:"dictionary,omitzero"`
	Selected   bool   `json:"selected,omitzero"`
	Custom     bool   `json:"custom,omitzero"`
}

type View struct {
	Enabled bool        `json:"enabled"`
	Ready   bool        `json:"ready"`
	Models  []ModelView `json:"models"`
	Words   []Word      `json:"words"`
	Rules   string      `json:"rules"`
	Wispr   bool        `json:"wispr,omitzero"`
}

func New(ctx context.Context, cfg Config) (*Manager, error) {
	m := &Manager{cfg: cfg, ctx: ctx, jobs: map[string]*job{}, watchers: map[chan struct{}]struct{}{}}
	return m, fsutil.ReadJSON(cfg.File, &m.settings)
}

func cloneWith(from map[string]speech.Info, id string, info speech.Info) map[string]speech.Info {
	out := map[string]speech.Info{id: info}
	for k, v := range from {
		if k != id {
			out[k] = v
		}
	}
	return out
}

func cloneWithout(from map[string]speech.Info, id string) map[string]speech.Info {
	out := maps.Clone(from)
	delete(out, id)
	return out
}

func (m *Manager) saveLocked(next Settings) error {
	if err := fsutil.WriteJSON(m.cfg.File, next); err != nil {
		return err
	}
	m.settings = next
	m.changedLocked()
	return nil
}

func (m *Manager) changedLocked() {
	for ch := range m.watchers {
		select {
		case ch <- struct{}{}:
		default:
		}
	}
}

func (m *Manager) Watch() (<-chan struct{}, func()) {
	ch := make(chan struct{}, 1)
	m.mu.Lock()
	m.watchers[ch] = struct{}{}
	m.mu.Unlock()
	return ch, func() {
		m.mu.Lock()
		delete(m.watchers, ch)
		m.mu.Unlock()
	}
}

func (m *Manager) View() View {
	m.mu.Lock()
	defer m.mu.Unlock()
	v := View{Enabled: m.settings.Enabled, Ready: m.downloaded(m.settings.Model), Words: slices.Clone(m.settings.Words), Rules: m.settings.Rules}
	if v.Words == nil {
		v.Words = []Word{}
	}
	for i, model := range m.modelsLocked() {
		row := ModelView{Model: model, State: "none", Custom: i >= len(presets)}
		if m.downloaded(model.ID) {
			row.State = "ready"
			row.Dictionary = m.settings.Checked[model.ID].Dictionary
			row.Selected = model.ID == m.settings.Model
		} else if j := m.jobs[model.ID]; j != nil {
			row.State, row.Done, row.Total, row.Error = j.phase, j.done, j.total, j.err
			if j.err != "" {
				row.State = "failed"
			}
		}
		v.Models = append(v.Models, row)
	}
	return v
}

func cleanWord(w Word) Word {
	return Word{Word: strings.Join(strings.Fields(w.Word), " "), Note: strings.Join(strings.Fields(w.Note), " ")}
}

func (m *Manager) SaveWord(was string, w Word) error {
	if w = cleanWord(w); w.Word == "" {
		return ErrNoWord
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	next := m.settings
	next.Words = slices.DeleteFunc(slices.Clone(next.Words), func(x Word) bool { return x.Word == was || strings.EqualFold(x.Word, w.Word) })
	next.Words = append(next.Words, w)
	sortWords(next.Words)
	return m.saveLocked(next)
}

func sortWords(words []Word) {
	slices.SortFunc(words, func(a, b Word) int { return strings.Compare(strings.ToLower(a.Word), strings.ToLower(b.Word)) })
}

func (m *Manager) RemoveWord(word string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	next := m.settings
	next.Words = slices.DeleteFunc(slices.Clone(next.Words), func(x Word) bool { return x.Word == word })
	return m.saveLocked(next)
}

func (m *Manager) ImportWords(words []Word) (int, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	next := m.settings
	next.Words = slices.Clone(next.Words)
	added := 0
	for _, w := range words {
		if w = cleanWord(w); w.Word == "" || slices.ContainsFunc(next.Words, func(x Word) bool { return strings.EqualFold(x.Word, w.Word) }) {
			continue
		}
		next.Words = append(next.Words, w)
		added++
	}
	if added == 0 {
		return 0, nil
	}
	sortWords(next.Words)
	return added, m.saveLocked(next)
}

func (m *Manager) Enable(on bool) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if !on && m.active != nil {
		return ErrRunning
	}
	next := m.settings
	next.Enabled = on
	return m.saveLocked(next)
}

func (m *Manager) SetRules(rules string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	next := m.settings
	next.Rules = strings.TrimSpace(rules)
	return m.saveLocked(next)
}

func (m *Manager) speechWorker(ctx context.Context, model string) (*speech.Worker, error) {
	m.workerMu.Lock()
	defer m.workerMu.Unlock()
	if m.idle != nil {
		m.idle.Stop()
	}
	if m.worker != nil && m.loaded == model {
		return m.worker, nil
	}
	m.unloadLocked()
	w, err := speech.Start(ctx, speech.EngineDir(m.cfg.Dir), m.path(model))
	if err != nil {
		return nil, err
	}
	m.worker, m.loaded = w, model
	return w, nil
}

func (m *Manager) unloadLocked() {
	if m.worker != nil {
		m.worker.Close()
		m.worker = nil
	}
}

func (m *Manager) unload() {
	m.workerMu.Lock()
	defer m.workerMu.Unlock()
	m.unloadLocked()
}

func (m *Manager) rest() {
	m.workerMu.Lock()
	defer m.workerMu.Unlock()
	if m.idle != nil {
		m.idle.Stop()
	}
	m.idle = time.AfterFunc(idleWorker, func() {
		defer logPanic()
		m.mu.Lock()
		busy := m.active != nil
		m.mu.Unlock()
		if !busy {
			m.unload()
		}
	})
}

func (m *Manager) Close() {
	m.mu.Lock()
	r := m.active
	m.mu.Unlock()
	if r != nil {
		r.Cancel()
		<-r.over
	}
	m.unload()
}

func (m *Manager) cleanupDir() string {
	return filepath.Join(m.cfg.Dir, "cleanup")
}

func logPanic() {
	if p := recover(); p != nil {
		slog.Error("recovered from a panic", "panic", p, "stack", string(debug.Stack()))
	}
}
