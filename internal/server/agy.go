package server

import (
	"context"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"time"

	"github.com/tanq16/claudex/internal/accounts"
	"github.com/tanq16/claudex/internal/agy"
	"github.com/tanq16/claudex/internal/paths"
	"github.com/tanq16/claudex/internal/state"
)

const (
	agyCatalogTTL     = time.Hour
	agyCatalogTimeout = 30 * time.Second
)

type agySettings struct {
	Installed     bool              `json:"installed"`
	Dir           string            `json:"dir"`
	SettingsFound bool              `json:"settingsFound"`
	Drift         []accounts.Drift  `json:"drift"`
	Projects      int               `json:"projects"`
	Globals       []accounts.Global `json:"globals"`
}

func (s *Server) handleAgyModels(r *http.Request) (any, error) {
	s.agyMu.Lock()
	defer s.agyMu.Unlock()
	if s.agyModels != nil && time.Since(s.agyFetched) < agyCatalogTTL {
		return s.agyModels, nil
	}
	ctx, cancel := context.WithTimeout(r.Context(), agyCatalogTimeout)
	defer cancel()
	models, err := agy.Catalog(ctx)
	if err != nil {
		return nil, fail(http.StatusBadGateway, "listing the Antigravity models failed: %v", err)
	}
	s.agyModels, s.agyFetched = models, time.Now()
	return models, nil
}

func (s *Server) agySettings(st *state.State) (agySettings, error) {
	dir := agy.DataDir(s.cfg.Home)
	_, missing := exec.LookPath(agy.Binary)
	defaults, err := s.agyDefaults().load()
	if err != nil {
		return agySettings{}, err
	}
	report := accounts.Audit(dir, defaults, nil)
	count := 0
	for _, p := range st.Projects {
		if p.Antigravity() {
			count++
		}
	}
	globals, err := agy.Globals(s.cfg.Home)
	if err != nil {
		return agySettings{}, fmt.Errorf("listing Antigravity globals failed: %w", err)
	}
	for i := range globals {
		globals[i].Path = s.abbrev(globals[i].Path)
	}
	return agySettings{Installed: missing == nil, Dir: s.abbrev(dir), SettingsFound: report.Found, Drift: report.Drift, Projects: count, Globals: globals}, nil
}

func (s *Server) handleAgyClearGlobals(r *http.Request) (any, error) {
	var req struct {
		Items []accounts.Global `json:"items"`
	}
	if err := decode(r, &req); err != nil {
		return nil, err
	}
	for i := range req.Items {
		req.Items[i].Path = paths.Expand(s.cfg.Home, req.Items[i].Path)
	}
	removed, err := agy.ClearGlobals(s.cfg.Home, req.Items)
	if err != nil {
		return nil, fmt.Errorf("clearing Antigravity globals stopped after %d removed: %w", removed, err)
	}
	return map[string]any{"removed": removed}, nil
}

func (s *Server) handleAgyApplyDefaults(r *http.Request) (any, error) {
	dir := agy.DataDir(s.cfg.Home)
	if info, err := os.Stat(dir); err != nil || !info.IsDir() {
		return nil, fail(http.StatusConflict, "%s does not exist; run agy once in a terminal first", s.abbrev(dir))
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	t := s.agyDefaults()
	defaults, err := t.load()
	if err != nil {
		return nil, err
	}
	if err := accounts.Configure(dir, defaults); err != nil {
		return nil, fail(http.StatusConflict, "%v", err)
	}
	if err := defaults.Save(t.file); err != nil {
		return nil, err
	}
	return map[string]string{"dir": s.abbrev(dir)}, nil
}
