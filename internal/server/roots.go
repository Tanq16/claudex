package server

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io/fs"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/tanq16/claudex/internal/fsutil"
	"github.com/tanq16/claudex/internal/paths"
	"github.com/tanq16/claudex/internal/state"
)

const idSep = "~"

type rootView struct {
	ID       string `json:"id"`
	Path     string `json:"path"`
	Projects int    `json:"projects"`
	Default  bool   `json:"default,omitzero"`
	Error    string `json:"error,omitempty"`
}

func rootID(root string) string {
	sum := sha256.Sum256([]byte(root))
	return hex.EncodeToString(sum[:4])
}

func projectID(dir string) string {
	return rootID(filepath.Dir(dir)) + idSep + filepath.Base(dir)
}

func nameOf(id string) string {
	_, name, _ := strings.Cut(id, idSep)
	return name
}

func (s *Server) useRoots(st *state.State) {
	roots := slices.Clone(st.Roots)
	if len(roots) == 0 {
		roots = []string{s.defaultRoot}
	}
	s.roots.Store(&roots)
}

func (s *Server) hasRoot(dir string) bool {
	return slices.Contains(*s.roots.Load(), dir)
}

func projectNames(root string) ([]string, error) {
	entries, err := os.ReadDir(root)
	if err != nil {
		return nil, err
	}
	names := []string{}
	for _, e := range entries {
		if e.IsDir() && !strings.HasPrefix(e.Name(), ".") {
			names = append(names, e.Name())
		}
	}
	return names, nil
}

func rootProblem(err error) string {
	switch {
	case errors.Is(err, fs.ErrNotExist):
		return "this folder does not exist"
	case errors.Is(err, fs.ErrPermission):
		return "ClaudeX is not allowed to read this folder"
	}
	return err.Error()
}

func (s *Server) rootViews() ([]rootView, map[string][]string) {
	roots := *s.roots.Load()
	views, names := []rootView{}, map[string][]string{}
	for _, root := range roots {
		v := rootView{ID: rootID(root), Path: s.abbrev(root), Default: len(roots) == 1 && root == s.defaultRoot}
		found, err := projectNames(root)
		if err != nil {
			slog.Debug("could not list a project root", "root", root, "err", err)
			v.Error = rootProblem(err)
		}
		v.Projects, names[root] = len(found), found
		views = append(views, v)
	}
	return views, names
}

func (s *Server) readRoot(typed string) (string, []string, error) {
	refuse := func(format string, args ...any) (string, []string, error) {
		return "", nil, failField(http.StatusBadRequest, "path", format, args...)
	}
	path := filepath.Clean(paths.Expand(s.cfg.Home, strings.TrimSpace(typed)))
	if !filepath.IsAbs(path) {
		return refuse("Enter a full path, such as ~/Documents")
	}
	resolved, err := fsutil.Canonical(path)
	if err != nil {
		return refuse("%s: %s", s.abbrev(path), rootProblem(err))
	}
	path = resolved
	info, err := os.Stat(path)
	if err != nil {
		return refuse("%s: %s", s.abbrev(path), rootProblem(err))
	}
	if !info.IsDir() {
		return refuse("%s is not a folder", s.abbrev(path))
	}
	names, err := projectNames(path)
	if err != nil {
		return refuse("%s: %s", s.abbrev(path), rootProblem(err))
	}
	for _, root := range *s.roots.Load() {
		if other, err := os.Stat(root); err == nil && os.SameFile(info, other) {
			return refuse("%s is already a project root", s.abbrev(root))
		}
	}
	return path, names, nil
}

func (s *Server) handleLookRoot(r *http.Request) (any, error) {
	var req struct {
		Path string `json:"path"`
	}
	if err := decode(r, &req); err != nil {
		return nil, err
	}
	path, names, err := s.readRoot(req.Path)
	if err != nil {
		return nil, err
	}
	return map[string]any{"path": s.abbrev(path), "projects": names, "repo": fileExists(filepath.Join(path, ".git"))}, nil
}

func (s *Server) handleAddRoot(r *http.Request) (any, error) {
	var req struct {
		Path string `json:"path"`
	}
	if err := decode(r, &req); err != nil {
		return nil, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	path, _, err := s.readRoot(req.Path)
	if err != nil {
		return nil, err
	}
	st, err := s.loadState()
	if err != nil {
		return nil, err
	}
	if len(st.Roots) == 0 {
		if used, err := projectNames(s.defaultRoot); err == nil && len(used) > 0 {
			st.Roots = append(st.Roots, s.defaultRoot)
		}
	}
	st.Roots = append(st.Roots, path)
	if err := s.saveState(st); err != nil {
		return nil, err
	}
	s.useRoots(st)
	slog.Info("project root added", "root", path)
	return map[string]any{"path": s.abbrev(path), "resumed": s.resumeAttached(st, path)}, nil
}

func (s *Server) handleRemoveRoot(r *http.Request) (any, error) {
	id := r.PathValue("id")
	s.mu.Lock()
	defer s.mu.Unlock()
	st, err := s.loadState()
	if err != nil {
		return nil, err
	}
	i := slices.IndexFunc(st.Roots, func(root string) bool { return rootID(root) == id })
	if i < 0 {
		return nil, fail(http.StatusNotFound, "no added project root has the ID %s", id)
	}
	var active []string
	for project := range s.host.Settings() {
		if strings.HasPrefix(project, id+idSep) {
			active = append(active, nameOf(project))
		}
	}
	if len(active) > 0 {
		slices.Sort(active)
		return nil, fail(http.StatusConflict, "stop these sessions first: %s", strings.Join(active, ", "))
	}
	root := st.Roots[i]
	st.Roots = slices.Delete(st.Roots, i, i+1)
	if err := s.saveState(st); err != nil {
		return nil, err
	}
	s.useRoots(st)
	slog.Info("project root removed", "root", root)
	return map[string]string{"path": s.abbrev(root)}, nil
}
