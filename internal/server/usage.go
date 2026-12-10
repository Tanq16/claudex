package server

import (
	"context"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/exec"
	"sync"
	"time"

	"github.com/tanq16/claudex/internal/accounts"
	"github.com/tanq16/claudex/internal/agy"
	"github.com/tanq16/claudex/internal/attached"
	"github.com/tanq16/claudex/internal/paths"
)

const (
	usageTTL     = 5 * time.Minute
	usageTimeout = 30 * time.Second
)

type usageWindow struct {
	Utilization float64 `json:"utilization"`
	ResetsAt    int64   `json:"resetsAt,omitzero"`
}

type usageGroup struct {
	Name     string       `json:"name,omitzero"`
	FiveHour *usageWindow `json:"fiveHour,omitzero"`
	Weekly   *usageWindow `json:"weekly,omitzero"`
}

type usageRow struct {
	Label       string       `json:"label"`
	Antigravity bool         `json:"antigravity,omitzero"`
	Groups      []usageGroup `json:"groups"`
	Error       string       `json:"error,omitzero"`
}

type usageView struct {
	Rows      []usageRow `json:"rows"`
	FetchedAt int64      `json:"fetchedAt"`
}

func (s *Server) handleUsage(r *http.Request) (any, error) {
	s.usageMu.Lock()
	defer s.usageMu.Unlock()
	if s.usage != nil && r.URL.Query().Get("refresh") == "" && time.Since(time.UnixMilli(s.usage.FetchedAt)) < usageTTL {
		return s.usage, nil
	}
	dir := paths.UsageProbeDir(s.config)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, fmt.Errorf("creating the usage probe directory: %w", err)
	}
	ctx, cancel := context.WithTimeout(s.ctx, usageTimeout)
	defer cancel()

	accts := s.accounts()
	n := len(accts)
	if _, err := exec.LookPath(agy.Binary); err == nil {
		n++
	}
	rows := make([]usageRow, n)
	var wg sync.WaitGroup
	for i, a := range accts {
		wg.Go(func() {
			defer logPanic()
			rows[i] = claudeUsage(ctx, a.Label, accounts.Env(paths.Expand(s.cfg.Home, a.Dir), s.defaultAccount), dir)
		})
	}
	if n > len(accts) {
		wg.Go(func() {
			defer logPanic()
			rows[n-1] = agyUsage(ctx)
		})
	}
	wg.Wait()
	s.usage = &usageView{Rows: rows, FetchedAt: time.Now().UnixMilli()}
	return s.usage, nil
}

func claudeUsage(ctx context.Context, label string, env []string, dir string) usageRow {
	row := usageRow{Label: label}
	u, err := attached.ProbeUsage(ctx, env, dir)
	if err != nil {
		slog.Warn("failed to read Claude usage", "account", label, "err", err)
		row.Error = err.Error()
		return row
	}
	if u.Available {
		row.Groups = []usageGroup{{FiveHour: planWindow(u.FiveHour), Weekly: planWindow(u.Weekly)}}
	}
	return row
}

func agyUsage(ctx context.Context) usageRow {
	row := usageRow{Label: "Antigravity", Antigravity: true}
	quotas, err := agy.ReadUsage(ctx)
	if err != nil {
		slog.Warn("failed to read Antigravity usage", "err", err)
		row.Error = err.Error()
		return row
	}
	for _, q := range quotas {
		row.Groups = append(row.Groups, usageGroup{Name: q.Name, FiveHour: bucketWindow(q.FiveHour), Weekly: bucketWindow(q.Weekly)})
	}
	return row
}

func planWindow(w *attached.PlanWindow) *usageWindow {
	if w == nil {
		return nil
	}
	return &usageWindow{Utilization: w.Utilization / 100, ResetsAt: unixOrZero(w.ResetsAt)}
}

func bucketWindow(b *agy.Bucket) *usageWindow {
	if b == nil {
		return nil
	}
	return &usageWindow{Utilization: 1 - b.Remaining, ResetsAt: unixOrZero(b.ResetAt)}
}

func unixOrZero(t time.Time) int64 {
	if t.IsZero() {
		return 0
	}
	return t.Unix()
}
