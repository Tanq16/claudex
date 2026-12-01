package server

import (
	"cmp"
	"context"
	"encoding/json/v2"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/tanq16/claudex/internal/accounts"
	"github.com/tanq16/claudex/internal/mcp"
	"github.com/tanq16/claudex/internal/parser"
	"github.com/tanq16/claudex/internal/paths"
	"github.com/tanq16/claudex/internal/state"
	"github.com/tanq16/claudex/internal/workspace"
)

type accountView struct {
	Dir       string `json:"dir"`
	Label     string `json:"label"`
	IsDefault bool   `json:"isDefault"`
}

type accountSettings struct {
	accountView
	SettingsFound bool                 `json:"settingsFound"`
	Drift         []accounts.Drift     `json:"drift"`
	Unmanaged     []accounts.Unmanaged `json:"unmanaged"`
	Globals       []accounts.Global    `json:"globals"`
	Projects      int                  `json:"projects"`
}

type localPreset struct {
	Name        string `json:"name"`
	Description string `json:"description"`
}

type remotePreset struct {
	Name        string `json:"name"`
	Repo        string `json:"repo"`
	Description string `json:"description"`
	UpdatedAt   *int64 `json:"updatedAt"`
}

type presetsView struct {
	Local  []localPreset  `json:"local"`
	Remote []remotePreset `json:"remote"`
}

func (s *Server) accounts() []accountView {
	def := paths.DefaultAccount(s.home)
	var views []accountView
	for _, dir := range paths.DiscoverAccounts(s.home) {
		label := s.abbrev(dir)
		if info, err := parser.ParseAccount(dir); err == nil && info.Email != "" {
			label = info.Email
		}
		views = append(views, accountView{Dir: s.abbrev(dir), Label: label, IsDefault: dir == def})
	}
	return views
}

func (s *Server) presets(st *state.State) presetsView {
	var view presetsView
	for _, p := range workspace.ListPresets(paths.PresetsDir(s.config), paths.RemotePresetsDir(s.config)) {
		if !strings.Contains(p.Ref, "/") {
			view.Local = append(view.Local, localPreset{Name: p.Ref, Description: p.Description})
			continue
		}
		tracked := st.RemotePresets[p.Ref]
		updated := time.UnixMilli(tracked.UpdatedAt)
		if tracked.UpdatedAt == 0 {
			updated = time.Time{}
			if info, err := os.Stat(p.Dir); err == nil {
				updated = info.ModTime()
			}
		}
		view.Remote = append(view.Remote, remotePreset{Name: p.Ref, Repo: tracked.Repo, Description: p.Description, UpdatedAt: millis(updated)})
	}
	return view
}

func (s *Server) handleSettings(r *http.Request) (any, error) {
	st, err := s.loadState()
	if err != nil {
		return nil, err
	}
	lib, err := mcp.LoadLibrary(paths.MCPLibraryFile(s.config))
	if err != nil {
		return nil, err
	}
	defaults, err := s.loadDefaults()
	if err != nil {
		return nil, err
	}
	c, _ := s.catalog(r.Context())
	schemaKeys := catalogKeys(c)
	var views []accountSettings
	for _, a := range s.accounts() {
		dir := paths.Expand(s.home, a.Dir)
		report := accounts.Audit(dir, defaults, schemaKeys)
		for i := range report.Drift {
			report.Drift[i].Expected = s.abbrev(report.Drift[i].Expected)
			report.Drift[i].Actual = s.abbrev(report.Drift[i].Actual)
		}
		globals, err := accounts.Globals(dir, paths.DefaultAccount(s.home))
		if err != nil {
			return nil, fmt.Errorf("listing globals in %s failed: %w", a.Dir, err)
		}
		for i := range globals {
			globals[i].Path = s.abbrev(globals[i].Path)
		}
		count := 0
		for _, p := range st.Projects {
			if p.Account == dir && !p.Antigravity() {
				count++
			}
		}
		views = append(views, accountSettings{accountView: a, SettingsFound: report.Found, Drift: report.Drift, Unmanaged: report.Unmanaged, Globals: globals, Projects: count})
	}
	return map[string]any{
		"root":          s.abbrev(s.root),
		"accounts":      views,
		"defaultsCount": len(defaults.Settings),
		"presets":       s.presets(st),
		"mcpLibrary":    lib,
		"antigravity":   s.agySettings(st),
	}, nil
}

func (s *Server) handleApplyDefaults(r *http.Request) (any, error) {
	var req struct {
		Dir string `json:"dir"`
	}
	if err := decode(r, &req); err != nil {
		return nil, err
	}
	dir, err := s.resolveAccount(req.Dir)
	if err != nil {
		return nil, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	defaults, err := s.loadDefaults()
	if err != nil {
		return nil, err
	}
	if err := accounts.Configure(dir, defaults); err != nil {
		return nil, fail(http.StatusConflict, "%v", err)
	}
	if err := defaults.Save(paths.DefaultsFile(s.config)); err != nil {
		return nil, err
	}
	return map[string]string{"dir": s.abbrev(dir)}, nil
}

func (s *Server) handleClearGlobals(r *http.Request) (any, error) {
	var req struct {
		Dir   string            `json:"dir"`
		Items []accounts.Global `json:"items"`
	}
	if err := decode(r, &req); err != nil {
		return nil, err
	}
	dir, err := s.resolveAccount(req.Dir)
	if err != nil {
		return nil, err
	}
	for i := range req.Items {
		req.Items[i].Path = paths.Expand(s.home, req.Items[i].Path)
	}
	removed, err := accounts.ClearGlobals(r.Context(), dir, paths.DefaultAccount(s.home), req.Items)
	if err != nil {
		return nil, fmt.Errorf("clearing globals in %s stopped after %d removed: %w", s.abbrev(dir), removed, err)
	}
	return map[string]any{"dir": s.abbrev(dir), "removed": removed}, nil
}

func (s *Server) handleValidatePreset(r *http.Request) (any, error) {
	name := strings.TrimSpace(r.URL.Query().Get("name"))
	if name == "" {
		return map[string]any{"ok": false, "name": name, "error": "Enter a preset name"}, nil
	}
	p, err := workspace.FindPreset(paths.PresetsDir(s.config), paths.RemotePresetsDir(s.config), name)
	if err == nil {
		_, err = p.MCPServers()
	}
	if err != nil {
		msg := err.Error()
		if errors.Is(err, fs.ErrNotExist) {
			msg = "No preset.yaml for " + name + "; track its repository in Settings first"
		}
		return map[string]any{"ok": false, "name": name, "error": msg}, nil
	}
	return map[string]any{"ok": true, "name": name, "note": "Found, preset.yaml parsed"}, nil
}

func (s *Server) handleRepos(r *http.Request) (any, error) {
	cmd := exec.CommandContext(r.Context(), "gh", "api", "--paginate", "--slurp", "user/repos?per_page=100")
	var stderr strings.Builder
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		return nil, fail(http.StatusBadGateway, "listing repositories with gh failed: %s", cmp.Or(strings.TrimSpace(stderr.String()), err.Error()))
	}
	var pages [][]struct {
		FullName    string    `json:"full_name"`
		Description string    `json:"description"`
		Private     bool      `json:"private"`
		UpdatedAt   time.Time `json:"updated_at"`
	}
	if err := json.Unmarshal(out, &pages); err != nil {
		return nil, fail(http.StatusBadGateway, "gh returned output that is not a list of repositories: %v", err)
	}
	type repo struct {
		Full        string `json:"full"`
		Description string `json:"description"`
		Private     bool   `json:"private"`
		UpdatedAt   int64  `json:"updatedAt"`
	}
	repos := []repo{}
	for _, page := range pages {
		for _, r := range page {
			repos = append(repos, repo{Full: r.FullName, Description: r.Description, Private: r.Private, UpdatedAt: r.UpdatedAt.UnixMilli()})
		}
	}
	slices.SortFunc(repos, func(a, b repo) int { return cmp.Compare(b.UpdatedAt, a.UpdatedAt) })
	return repos, nil
}

func (s *Server) pullRemote(ctx context.Context, st *state.State, repo, path string) ([]string, error) {
	res, err := workspace.PullPresets(ctx, workspace.PullConfig{Repo: repo, Path: path, Dir: paths.RemotePresetsDir(s.config)})
	if err != nil {
		return nil, err
	}
	now := time.Now().UnixMilli()
	refs := make([]string, len(res.Presets))
	for i, name := range res.Presets {
		refs[i] = res.Slug + "/" + name
		st.RemotePresets[refs[i]] = state.RemotePreset{Repo: repo, Path: path, UpdatedAt: now}
	}
	return refs, nil
}

func (s *Server) handleAddRemotePreset(r *http.Request) (any, error) {
	var req struct {
		Repo string `json:"repo"`
		Path string `json:"path"`
	}
	if err := decode(r, &req); err != nil {
		return nil, err
	}
	repo, path := strings.TrimSpace(req.Repo), strings.TrimSpace(req.Path)
	s.mu.Lock()
	defer s.mu.Unlock()
	st, err := s.loadState()
	if err != nil {
		return nil, err
	}
	refs, err := s.pullRemote(r.Context(), st, repo, path)
	if err != nil {
		return nil, fail(http.StatusBadRequest, "pulling presets from %s failed: %v", repo, err)
	}
	if err := s.saveState(st); err != nil {
		return nil, err
	}
	return map[string]string{"name": refs[0]}, nil
}

func (s *Server) handleUpdateRemotePreset(r *http.Request) (any, error) {
	var req struct {
		Name string `json:"name"`
	}
	if err := decode(r, &req); err != nil {
		return nil, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	st, err := s.loadState()
	if err != nil {
		return nil, err
	}
	tracked, ok := st.RemotePresets[req.Name]
	if !ok || tracked.Repo == "" {
		return nil, fail(http.StatusNotFound, "%s has no tracked repository; track it again from its repository", req.Name)
	}
	if _, err := s.pullRemote(r.Context(), st, tracked.Repo, tracked.Path); err != nil {
		return nil, fail(http.StatusBadGateway, "updating %s failed: %v", req.Name, err)
	}
	if err := s.saveState(st); err != nil {
		return nil, err
	}
	return map[string]string{"name": req.Name}, nil
}

func (s *Server) handleRemoveRemotePreset(r *http.Request) (any, error) {
	var req struct {
		Name string `json:"name"`
	}
	if err := decode(r, &req); err != nil {
		return nil, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	st, err := s.loadState()
	if err != nil {
		return nil, err
	}
	remoteDir := paths.RemotePresetsDir(s.config)
	_, tracked := st.RemotePresets[req.Name]
	if !tracked && !fileExists(filepath.Join(remoteDir, filepath.FromSlash(req.Name))) {
		return nil, fail(http.StatusNotFound, "%s is not a tracked remote preset", req.Name)
	}
	if err := workspace.RemoveRemotePreset(remoteDir, req.Name); err != nil {
		return nil, fail(http.StatusBadRequest, "%v", err)
	}
	delete(st.RemotePresets, req.Name)
	if err := s.saveState(st); err != nil {
		return nil, err
	}
	return map[string]string{"name": req.Name}, nil
}

func (s *Server) handleSaveMCP(r *http.Request) (any, error) {
	var req struct {
		Entry        mcp.Entry `json:"entry"`
		PreviousName string    `json:"previousName"`
	}
	if err := decode(r, &req); err != nil {
		return nil, err
	}
	if err := req.Entry.Validate(); err != nil {
		return nil, fail(http.StatusBadRequest, "%v", err)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	path := paths.MCPLibraryFile(s.config)
	lib, err := mcp.LoadLibrary(path)
	if err != nil {
		return nil, err
	}
	index := func(name string) int { return slices.IndexFunc(lib, func(e mcp.Entry) bool { return e.Name == name }) }
	key := cmp.Or(req.PreviousName, req.Entry.Name)
	if req.Entry.Name != key && index(req.Entry.Name) >= 0 {
		return nil, fail(http.StatusConflict, "%s already exists", req.Entry.Name)
	}
	if i := index(key); i >= 0 {
		lib[i] = req.Entry
	} else {
		lib = append(lib, req.Entry)
	}
	if err := mcp.SaveLibrary(path, lib); err != nil {
		return nil, err
	}
	return map[string]string{"name": req.Entry.Name}, nil
}

func (s *Server) handleDeleteMCP(r *http.Request) (any, error) {
	name := r.PathValue("name")
	s.mu.Lock()
	defer s.mu.Unlock()
	path := paths.MCPLibraryFile(s.config)
	lib, err := mcp.LoadLibrary(path)
	if err != nil {
		return nil, err
	}
	i := slices.IndexFunc(lib, func(e mcp.Entry) bool { return e.Name == name })
	if i < 0 {
		return nil, fail(http.StatusNotFound, "%s is not in the MCP library", name)
	}
	if err := mcp.SaveLibrary(path, slices.Delete(lib, i, i+1)); err != nil {
		return nil, err
	}
	return map[string]string{"name": name}, nil
}
