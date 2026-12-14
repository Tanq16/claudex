package server

import (
	"context"
	"fmt"
	"log/slog"
	"net/http"
	"path/filepath"
	"time"

	"github.com/tanq16/claudex/internal/auth"
	"github.com/tanq16/claudex/internal/respond"
	"github.com/tanq16/claudex/internal/update"
)

const (
	DevBuild      = "dev-build"
	checkTimeout  = 15 * time.Second
	updateTimeout = 5 * time.Minute
)

type updateView struct {
	Version string              `json:"version"`
	Latest  string              `json:"latest,omitzero"`
	Error   string              `json:"error,omitzero"`
	Busy    map[string][]string `json:"busy"`
}

func (s *Server) handleVersion(r *http.Request) (any, error) {
	return map[string]string{"version": s.cfg.Version}, nil
}

func (s *Server) handleCheckUpdate(r *http.Request) (any, error) {
	v := updateView{Version: s.cfg.Version, Busy: s.host.Busy()}
	if s.cfg.Version == DevBuild {
		return v, nil
	}
	exe, err := update.Executable()
	if err != nil {
		slog.Warn("failed to locate the claudex binary", "err", err)
		v.Error = "Locating the claudex binary failed"
		return v, nil
	}
	if err := update.Writable(exe); err != nil {
		slog.Warn("claudex cannot replace its own binary", "path", exe, "err", err)
		v.Error = fmt.Sprintf("claudex cannot update itself because it cannot write to %s", s.abbrev(filepath.Dir(exe)))
		return v, nil
	}
	ctx, cancel := context.WithTimeout(r.Context(), checkTimeout)
	defer cancel()
	rel, err := s.updater.Latest(ctx)
	if err != nil {
		slog.Warn("failed to check GitHub for a claudex release", "err", err)
		v.Error = "Checking GitHub for a release failed"
		return v, nil
	}
	v.Latest = rel.Tag
	return v, nil
}

func (s *Server) handleUpdate(w http.ResponseWriter, r *http.Request, _ auth.Access) {
	var req struct {
		Tag string `json:"tag"`
	}
	if err := decode(r, &req); err != nil {
		respond.Error(w, r, http.StatusBadRequest, err.Error())
		return
	}
	if s.cfg.Version == DevBuild {
		respond.Error(w, r, http.StatusConflict, "a local build does not update itself")
		return
	}
	if !s.updating.CompareAndSwap(false, true) {
		respond.Error(w, r, http.StatusConflict, "an update is already running")
		return
	}
	exe, err := s.install(r.Context(), req.Tag)
	if err != nil {
		s.updating.Store(false)
		respond.Error(w, r, statusOf(err), err.Error())
		return
	}
	respond.JSON(w, r, http.StatusOK, map[string]string{"version": req.Tag})
	http.NewResponseController(w).Flush()
	s.restart <- exe
}

func (s *Server) install(ctx context.Context, tag string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, updateTimeout)
	defer cancel()
	rel, err := s.updater.Latest(ctx)
	if err != nil {
		slog.Warn("failed to read the latest claudex release", "err", err)
		return "", fail(http.StatusBadGateway, "reading the latest release from GitHub failed: %v", err)
	}
	switch rel.Tag {
	case s.cfg.Version:
		return "", fail(http.StatusConflict, "claudex already runs %s", rel.Tag)
	case tag:
	default:
		return "", fail(http.StatusConflict, "the latest release is now %s; check again", rel.Tag)
	}
	exe, err := update.Executable()
	if err != nil {
		return "", fail(http.StatusInternalServerError, "locating the claudex binary failed: %v", err)
	}
	if err := s.updater.Install(ctx, rel, exe); err != nil {
		slog.Error("failed to install a claudex release", "tag", rel.Tag, "path", exe, "err", err)
		return "", fail(http.StatusBadGateway, "installing %s failed: %v", rel.Tag, err)
	}
	slog.Info("installed a claudex release", "tag", rel.Tag, "path", exe)
	return exe, nil
}
