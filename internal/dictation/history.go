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

type Totals struct {
	Dictations int `json:"dictations"`
	Words      int `json:"words"`
	Seconds    int `json:"seconds"`
}

func (t *Totals) add(o Totals) {
	t.Dictations += o.Dictations
	t.Words += o.Words
	t.Seconds += o.Seconds
}

func sum(entries []Entry) Totals {
	t := Totals{Dictations: len(entries)}
	for _, e := range entries {
		t.Words += e.Words
		t.Seconds += e.Seconds
	}
	return t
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

func (m *Manager) History() (entries []Entry, totals Totals, older bool, err error) {
	m.historyMu.Lock()
	defer m.historyMu.Unlock()
	files, err := os.ReadDir(m.cfg.HistoryDir)
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return nil, Totals{}, false, err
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
			return nil, Totals{}, false, err
		}
		entries = append(entries, month...)
	}
	totals = sum(entries)
	for _, name := range months[:first] {
		t, err := m.monthTotals(name)
		if err != nil {
			slog.Warn("failed to count a month of dictations", "err", err)
			continue
		}
		totals.add(t)
	}
	slices.Reverse(entries)
	return entries, totals, first > 0, nil
}

func (m *Manager) monthTotals(name string) (Totals, error) {
	if t, ok := m.months[name]; ok {
		return t, nil
	}
	var month []Entry
	if err := fsutil.ReadJSON(filepath.Join(m.cfg.HistoryDir, name), &month); err != nil {
		return Totals{}, err
	}
	m.months[name] = sum(month)
	return m.months[name], nil
}
