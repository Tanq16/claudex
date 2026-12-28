package dictation

import (
	"errors"
	"io/fs"
	"log/slog"
	"math"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/tanq16/claudex/internal/fsutil"
	"github.com/tanq16/claudex/internal/speech"
)

const (
	monthFile   = "2006-01.json"
	shownMonths = 2
)

type Entry struct {
	ID      string    `json:"id,omitempty"`
	At      time.Time `json:"at"`
	Seconds int       `json:"seconds"`
	Words   int       `json:"words"`
	Text    string    `json:"text"`
	Raw     string    `json:"raw,omitempty"`
}

func (m *Manager) remember(r *Recording) {
	var raw, text []string
	for _, piece := range r.Status(0).Pieces {
		raw = append(raw, piece.Raw)
		text = append(text, piece.Text)
	}
	e := Entry{
		ID:      r.ID,
		At:      time.Now().Truncate(time.Second),
		Seconds: max(1, int(math.Round(float64(r.bytes())/(speech.SampleRate*2)))),
		Text:    strings.TrimSpace(strings.Join(text, " ")),
	}
	if e.Text == "" {
		return
	}
	e.Words = len(strings.Fields(e.Text))
	if heard := strings.TrimSpace(strings.Join(raw, " ")); heard != e.Text {
		e.Raw = heard
	}
	if err := m.record(e); err != nil {
		slog.Error("failed to save a dictation to the history", "err", err)
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.recorded++
	m.changedLocked()
}

func (m *Manager) record(e Entry) error {
	m.historyMu.Lock()
	defer m.historyMu.Unlock()
	file := filepath.Join(m.cfg.HistoryDir, e.At.Format(monthFile))
	var entries []Entry
	if err := fsutil.ReadJSON(file, &entries); err != nil {
		return err
	}
	if slices.ContainsFunc(entries, func(x Entry) bool { return x.ID == e.ID }) {
		return nil
	}
	return fsutil.WriteJSON(file, append(entries, e))
}

func (m *Manager) History() (entries []Entry, older bool, err error) {
	m.historyMu.Lock()
	defer m.historyMu.Unlock()
	files, err := os.ReadDir(m.cfg.HistoryDir)
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return nil, false, err
	}
	var months []string
	for _, f := range files {
		if _, err := time.Parse(monthFile, f.Name()); err == nil {
			months = append(months, f.Name())
		}
	}
	first := max(0, len(months)-shownMonths)
	entries = []Entry{}
	for _, name := range months[first:] {
		var month []Entry
		if err := fsutil.ReadJSON(filepath.Join(m.cfg.HistoryDir, name), &month); err != nil {
			return nil, false, err
		}
		entries = append(entries, month...)
	}
	slices.Reverse(entries)
	return entries, first > 0, nil
}
