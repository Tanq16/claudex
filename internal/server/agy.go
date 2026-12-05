package server

import (
	"context"
	"net/http"
	"os"
	"os/exec"
	"time"

	"github.com/tanq16/claudex/internal/accounts"
	"github.com/tanq16/claudex/internal/agy"
	"github.com/tanq16/claudex/internal/state"
)

const (
	agyCatalogTTL     = time.Hour
	agyCatalogTimeout = 30 * time.Second
)

type agySettings struct {
	Installed     bool             `json:"installed"`
	Dir           string           `json:"dir"`
	SettingsFound bool             `json:"settingsFound"`
	Drift         []accounts.Drift `json:"drift"`
	Projects      int              `json:"projects"`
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

func (s *Server) agySettings(st *state.State) agySettings {
	dir := agy.DataDir(s.cfg.Home)
	_, err := exec.LookPath(agy.Binary)
	report := accounts.Audit(dir, agy.Defaults(), nil)
	count := 0
	for _, p := range st.Projects {
		if p.Antigravity() {
			count++
		}
	}
	return agySettings{Installed: err == nil, Dir: s.abbrev(dir), SettingsFound: report.Found, Drift: report.Drift, Projects: count}
}

func (s *Server) handleAgyApplyDefaults(r *http.Request) (any, error) {
	dir := agy.DataDir(s.cfg.Home)
	if info, err := os.Stat(dir); err != nil || !info.IsDir() {
		return nil, fail(http.StatusConflict, "%s does not exist; run agy once in a terminal first", s.abbrev(dir))
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := accounts.Configure(dir, agy.Defaults()); err != nil {
		return nil, fail(http.StatusConflict, "%v", err)
	}
	return map[string]string{"dir": s.abbrev(dir)}, nil
}
