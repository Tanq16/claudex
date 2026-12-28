package dictation

import (
	"context"
	"errors"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"

	"github.com/tanq16/claudex/internal/speech"
)

var (
	ErrBadLink = errors.New("paste a link to a .gguf file on huggingface.co")
	ErrNoModel = errors.New("no such speech model")
	ErrBusy    = errors.New("a dictation is using this model")

	modelLink = regexp.MustCompile(`^/([\w.-]+)/([\w.-]+)/(?:resolve|blob)/([\w.-]+)/((?:[\w.-]+/)*[\w.-]+\.gguf)$`)
)

type Model struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Note   string `json:"note,omitempty"`
	URL    string `json:"url"`
	Size   int64  `json:"size,omitzero"`
	SHA256 string `json:"-"`
}

var presets = []Model{
	{
		ID:     "parakeet-ultra",
		Name:   "Parakeet Ultra",
		Note:   "Fastest. English and 24 other European languages",
		URL:    "https://huggingface.co/handy-computer/parakeet-ultra-gguf/resolve/a1539be1b849ea7463b88343e5277b373d0c4ea9/parakeet-ultra-Q8_0.gguf",
		Size:   740363168,
		SHA256: "007a59761e9258779f189df396b50d12b83bb5b79e66df4b955c230d2f2a0a59",
	},
	{
		ID:     "qwen3-asr-1.7b",
		Name:   "Qwen3-ASR 1.7B",
		Note:   "Fewer mistakes on some speech, but slower and larger",
		URL:    "https://huggingface.co/handy-computer/Qwen3-ASR-1.7B-gguf/resolve/0e0a596e3959c3f3f2ab7d443a5b6f0f4a4bba6f/Qwen3-ASR-1.7B-Q8_0.gguf",
		Size:   2185030624,
		SHA256: "9a0d81792dfea2d5f278b8a63deb3ea6e02139ce42c2301f32ea19c4f77526b7",
	},
	{
		ID:     "whisper-large-v3-turbo",
		Name:   "Whisper Large v3 Turbo",
		Note:   "The widest choice of languages",
		URL:    "https://huggingface.co/handy-computer/whisper-large-v3-turbo-gguf/resolve/18ada752005f5fddef499256f9a458d0b37a203a/whisper-large-v3-turbo-Q8_0.gguf",
		Size:   886381728,
		SHA256: "257aa7ec9121c22c167d5e2c49e3e76b4ba0e6e27ebc13074eba0a80f8190220",
	},
}

func linked(raw string) (Model, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Scheme != "https" || u.Host != "huggingface.co" {
		return Model{}, ErrBadLink
	}
	m := modelLink.FindStringSubmatch(u.Path)
	if m == nil || strings.Contains(u.Path, "..") {
		return Model{}, ErrBadLink
	}
	owner, repo, revision, file := m[1], m[2], m[3], m[4]
	name := strings.TrimSuffix(filepath.Base(file), ".gguf")
	return Model{
		ID:   strings.Join([]string{owner, repo, strings.ReplaceAll(strings.TrimSuffix(file, ".gguf"), "/", "--")}, "--"),
		Name: name,
		Note: owner + "/" + repo,
		URL:  "https://huggingface.co/" + owner + "/" + repo + "/resolve/" + revision + "/" + file,
	}, nil
}

type job struct {
	cancel context.CancelFunc
	phase  string
	done   int64
	total  int64
	err    string
}

func (m *Manager) path(id string) string {
	return filepath.Join(m.cfg.Dir, "models", id+".gguf")
}

func (m *Manager) downloaded(id string) bool {
	_, checked := m.settings.Checked[id]
	_, err := os.Stat(m.path(id))
	return checked && err == nil && speech.EngineInstalled(m.cfg.Dir)
}

func (m *Manager) modelsLocked() []Model {
	return slices.Concat(presets, m.settings.Custom)
}

func (m *Manager) modelLocked(id string) (Model, error) {
	for _, model := range m.modelsLocked() {
		if model.ID == id {
			return model, nil
		}
	}
	return Model{}, ErrNoModel
}

func (m *Manager) AddModel(link string) error {
	model, err := linked(link)
	if err != nil {
		return err
	}
	if err := m.saveModel(model); err != nil {
		return err
	}
	return m.DownloadModel(model.ID)
}

func (m *Manager) saveModel(model Model) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	next := m.settings
	next.Custom = slices.Clone(next.Custom)
	i := slices.IndexFunc(next.Custom, func(x Model) bool { return x.ID == model.ID })
	switch {
	case i < 0:
		next.Custom = append(next.Custom, model)
	case next.Custom[i].URL == model.URL:
		return nil
	case m.active != nil && m.active.model == model.ID:
		return ErrBusy
	default:
		next.Custom[i] = model
		next.Checked = cloneWithout(next.Checked, model.ID)
	}
	if err := m.saveLocked(next); err != nil {
		return err
	}
	m.cancelLocked(model.ID)
	return nil
}

func (m *Manager) DownloadModel(id string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	model, err := m.modelLocked(id)
	if err != nil {
		return err
	}
	if j := m.jobs[id]; m.downloaded(id) || (j != nil && j.err == "") {
		return nil
	}
	ctx, cancel := context.WithCancel(m.ctx)
	j := &job{cancel: cancel, phase: "engine"}
	m.jobs[id] = j
	m.changedLocked()
	go func() {
		defer logPanic()
		defer cancel()
		m.finish(ctx, model, j, m.install(ctx, model, j))
	}()
	return nil
}

func (m *Manager) install(ctx context.Context, model Model, j *job) error {
	progress := func(done, total int64) {
		m.mu.Lock()
		defer m.mu.Unlock()
		j.done, j.total = done, total
		m.changedLocked()
	}
	m.engine.Lock()
	err := speech.InstallEngine(ctx, m.cfg.Dir, progress)
	m.engine.Unlock()
	if err != nil {
		return err
	}
	phase := func(name string) {
		m.mu.Lock()
		defer m.mu.Unlock()
		j.phase, j.done, j.total = name, 0, model.Size
		m.changedLocked()
	}
	phase("model")
	file := m.path(model.ID)
	if err := speech.Download(ctx, speech.File{URL: model.URL, SHA256: model.SHA256, Size: model.Size}, file, progress); err != nil {
		return err
	}
	m.workerMu.Lock()
	if m.loaded == model.ID {
		m.unloadLocked()
	}
	m.workerMu.Unlock()
	phase("check")
	if !speech.IsModel(file) {
		os.Remove(file)
		return errors.New("the file is not a GGUF model")
	}
	w, err := speech.Start(ctx, speech.EngineDir(m.cfg.Dir), file)
	if err != nil {
		os.Remove(file)
		return err
	}
	w.Close()
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := ctx.Err(); err != nil {
		os.Remove(file)
		return err
	}
	next := m.settings
	next.Checked = cloneWith(next.Checked, model.ID, w.Info)
	next.Model = model.ID
	return m.saveLocked(next)
}

func (m *Manager) finish(ctx context.Context, model Model, j *job, err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.jobs[model.ID] != j {
		return
	}
	if err == nil || ctx.Err() != nil {
		delete(m.jobs, model.ID)
	} else {
		j.err = err.Error()
	}
	m.changedLocked()
}

func (m *Manager) CancelDownload(id string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.cancelLocked(id)
}

func (m *Manager) cancelLocked(id string) {
	if j := m.jobs[id]; j != nil {
		j.cancel()
		delete(m.jobs, id)
		m.changedLocked()
	}
}

func (m *Manager) SelectModel(id string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if !m.downloaded(id) {
		return ErrNoModel
	}
	next := m.settings
	next.Model = id
	return m.saveLocked(next)
}

func (m *Manager) RemoveModel(id string) error {
	m.CancelDownload(id)
	m.mu.Lock()
	defer m.mu.Unlock()
	if _, err := m.modelLocked(id); err != nil {
		return err
	}
	if m.active != nil && m.active.model == id {
		return ErrBusy
	}
	next := m.settings
	next.Custom = slices.DeleteFunc(slices.Clone(next.Custom), func(x Model) bool { return x.ID == id })
	next.Checked = cloneWithout(next.Checked, id)
	if next.Model == id {
		next.Model = ""
		for _, other := range m.modelsLocked() {
			if other.ID != id && m.downloaded(other.ID) {
				next.Model = other.ID
				break
			}
		}
	}
	if err := m.saveLocked(next); err != nil {
		return err
	}
	if err := os.Remove(m.path(id)); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return nil
}
