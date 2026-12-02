package server

import (
	"log/slog"
	"net/http"

	"github.com/tanq16/claudex/internal/state"
	"github.com/tanq16/claudex/internal/workspace"
)

func (s *Server) handleTrack(r *http.Request) (any, error) {
	name := r.PathValue("name")
	var req oldChoice
	if err := decode(r, &req); err != nil {
		return nil, err
	}
	dir, err := s.dirOf(name)
	if err != nil {
		return nil, err
	}
	account, err := s.resolveAccount("")
	if err != nil {
		return nil, err
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	st, err := s.loadState()
	if err != nil {
		return nil, err
	}
	if _, tracked := st.Projects[dir]; tracked {
		return nil, fail(http.StatusConflict, "%s is already tracked", name)
	}
	if err := s.requireDir(name, dir); err != nil {
		return nil, err
	}
	old, err := workspace.FindOldFiles(workspace.ApplyConfig{Root: dir}, true, false)
	if err != nil {
		return nil, err
	}
	if err := s.replaceOld(dir, old, req, nil); err != nil {
		return nil, err
	}

	st.Projects[dir] = state.Project{Account: account, Mode: state.ModeAttached}
	if err := s.saveState(st); err != nil {
		return nil, err
	}
	slog.Info("tracking started", "project", name)
	return map[string]string{"name": name}, nil
}

func (s *Server) handleSetConnectors(r *http.Request) (any, error) {
	var req struct {
		Connectors bool `json:"connectors"`
	}
	if err := decode(r, &req); err != nil {
		return nil, err
	}
	if err := s.storeConnectors(r.PathValue("name"), req.Connectors); err != nil {
		return nil, err
	}
	return s.handleRestart(r)
}

func (s *Server) storeConnectors(name string, on bool) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	st, err := s.loadState()
	if err != nil {
		return err
	}
	dir, p, err := s.tracked(st, name)
	if err != nil {
		return err
	}
	if p.Antigravity() {
		return fail(http.StatusBadRequest, "%s runs Antigravity, which has no claude.ai connectors", name)
	}
	if !s.active(s.windows(), name) {
		return fail(http.StatusConflict, "%s is not running", name)
	}
	p.Connectors = on
	st.Projects[dir] = p
	return s.saveState(st)
}
