package server

import (
	"cmp"
	"encoding/json/v2"
	"fmt"
	"maps"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/tanq16/claudex/internal/accounts"
	"github.com/tanq16/claudex/internal/paths"
	"github.com/tanq16/claudex/internal/state"
	"github.com/tanq16/claudex/internal/workspace"
)

type accountView struct {
	Dir       string `json:"dir"`
	Label     string `json:"label"`
	N         int    `json:"n"`
	IsDefault bool   `json:"isDefault"`
	path      string
}

type accountSettings struct {
	accountView
	SettingsFound bool                 `json:"settingsFound"`
	Drift         []accounts.Drift     `json:"drift"`
	Unmanaged     []accounts.Unmanaged `json:"unmanaged"`
	Globals       []accounts.Global    `json:"globals"`
	Projects      int                  `json:"projects"`
}

type presetView struct {
	Name        string `json:"name"`
	Repo        string `json:"repo"`
	Description string `json:"description"`
	UpdatedAt   *int64 `json:"updatedAt"`
}

type variableView struct {
	Name  string `json:"name"`
	Value string `json:"value"`
}

func (s *Server) accounts() []accountView {
	var views []accountView
	for _, dir := range paths.DiscoverAccounts(s.cfg.Home) {
		label := cmp.Or(accounts.Email(dir, s.defaultAccount), s.abbrev(dir))
		views = append(views, accountView{Dir: s.abbrev(dir), Label: label, N: paths.AccountNumber(dir), IsDefault: dir == s.defaultAccount, path: dir})
	}
	return views
}

func (s *Server) presets(st *state.State) []presetView {
	views := []presetView{}
	for _, p := range workspace.ListPresets(paths.RemotePresetsDir(s.config)) {
		tracked := st.RemotePresets[p.Ref]
		updated := time.UnixMilli(tracked.UpdatedAt)
		if tracked.UpdatedAt == 0 {
			updated = time.Time{}
			if info, err := os.Stat(p.Dir); err == nil {
				updated = info.ModTime()
			}
		}
		views = append(views, presetView{Name: p.Ref, Repo: tracked.Repo, Description: p.Description, UpdatedAt: millis(updated)})
	}
	return views
}

func (s *Server) variables() ([]variableView, error) {
	vars, err := workspace.LoadVariables(paths.VariablesFile(s.config))
	if err != nil {
		return nil, err
	}
	views := []variableView{}
	for _, name := range slices.Sorted(maps.Keys(vars)) {
		views = append(views, variableView{Name: name, Value: vars[name]})
	}
	return views, nil
}

func (s *Server) handleSettings(r *http.Request) (any, error) {
	st, err := s.loadState()
	if err != nil {
		return nil, err
	}
	vars, err := s.variables()
	if err != nil {
		return nil, err
	}
	defaults, err := s.loadDefaults()
	if err != nil {
		return nil, err
	}
	c, _ := s.claudeDefaults().catalog(r.Context())
	schemaKeys := catalogKeys(c)
	var views []accountSettings
	for _, a := range s.accounts() {
		dir := a.path
		report := accounts.Audit(dir, defaults, schemaKeys)
		for i := range report.Drift {
			report.Drift[i].Expected = s.abbrev(report.Drift[i].Expected)
			report.Drift[i].Actual = s.abbrev(report.Drift[i].Actual)
		}
		globals, err := accounts.Globals(dir, paths.DefaultAccount(s.cfg.Home))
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
	antigravity, err := s.agySettings(st)
	if err != nil {
		return nil, err
	}
	return map[string]any{
		"root":          s.abbrev(s.root),
		"accounts":      views,
		"defaultsCount": len(defaults.Settings),
		"presets":       s.presets(st),
		"variables":     vars,
		"antigravity":   antigravity,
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
		req.Items[i].Path = paths.Expand(s.cfg.Home, req.Items[i].Path)
	}
	removed, err := accounts.ClearGlobals(r.Context(), dir, paths.DefaultAccount(s.cfg.Home), req.Items)
	if err != nil {
		return nil, fmt.Errorf("clearing globals in %s stopped after %d removed: %w", s.abbrev(dir), removed, err)
	}
	return map[string]any{"dir": s.abbrev(dir), "removed": removed}, nil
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

func (s *Server) installRemote(st *state.State, c *workspace.Clone, repo, path string) (string, error) {
	if err := c.Install(paths.RemotePresetsDir(s.config)); err != nil {
		return "", err
	}
	ref := c.Slug + "/" + c.Name
	st.RemotePresets[ref] = state.RemotePreset{Repo: repo, Path: path, UpdatedAt: time.Now().UnixMilli()}
	return ref, nil
}

func trackedRemote(st *state.State, name string) (state.RemotePreset, error) {
	tracked, ok := st.RemotePresets[name]
	if !ok || tracked.Repo == "" {
		return tracked, fail(http.StatusNotFound, "%s has no tracked repository; track it again from its repository", name)
	}
	return tracked, nil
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
	c, err := workspace.CloneRemote(r.Context(), repo, path)
	if err != nil {
		return nil, fail(http.StatusBadRequest, "pulling a preset from %s failed: %v", repo, err)
	}
	defer c.Close()
	s.mu.Lock()
	defer s.mu.Unlock()
	st, err := s.loadState()
	if err != nil {
		return nil, err
	}
	ref, err := s.installRemote(st, c, repo, path)
	if err != nil {
		return nil, fail(http.StatusBadRequest, "pulling a preset from %s failed: %v", repo, err)
	}
	if err := s.saveState(st); err != nil {
		return nil, err
	}
	return map[string]string{"name": ref}, nil
}

func (s *Server) handleUpdateRemotePreset(r *http.Request) (any, error) {
	var req struct {
		Name string `json:"name"`
	}
	if err := decode(r, &req); err != nil {
		return nil, err
	}
	s.mu.Lock()
	st, err := s.loadState()
	var tracked state.RemotePreset
	if err == nil {
		tracked, err = trackedRemote(st, req.Name)
	}
	s.mu.Unlock()
	if err != nil {
		return nil, err
	}
	c, err := workspace.CloneRemote(r.Context(), tracked.Repo, tracked.Path)
	if err != nil {
		return nil, fail(http.StatusBadGateway, "updating %s failed: %v", req.Name, err)
	}
	defer c.Close()
	s.mu.Lock()
	defer s.mu.Unlock()
	if st, err = s.loadState(); err != nil {
		return nil, err
	}
	if _, err := trackedRemote(st, req.Name); err != nil {
		return nil, err
	}
	ref, err := s.installRemote(st, c, tracked.Repo, tracked.Path)
	if err != nil {
		return nil, fail(http.StatusBadGateway, "updating %s failed: %v", req.Name, err)
	}
	if ref != req.Name {
		if err := workspace.RemoveRemotePreset(paths.RemotePresetsDir(s.config), req.Name); err != nil {
			return nil, err
		}
		delete(st.RemotePresets, req.Name)
	}
	if err := s.saveState(st); err != nil {
		return nil, err
	}
	return map[string]string{"name": ref}, nil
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

func (s *Server) handleSaveVariable(r *http.Request) (any, error) {
	var req struct {
		Name         string `json:"name"`
		Value        string `json:"value"`
		PreviousName string `json:"previousName"`
	}
	if err := decode(r, &req); err != nil {
		return nil, err
	}
	name := strings.TrimSpace(req.Name)
	if !workspace.ValidVariableName(name) {
		return nil, fail(http.StatusBadRequest, "%q is not a valid variable name; use letters, digits, and underscores, starting with a letter or underscore", name)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	path := paths.VariablesFile(s.config)
	vars, err := workspace.LoadVariables(path)
	if err != nil {
		return nil, err
	}
	if prev := req.PreviousName; prev != "" && prev != name {
		if _, taken := vars[name]; taken {
			return nil, fail(http.StatusConflict, "%s already exists", name)
		}
		delete(vars, prev)
	}
	vars[name] = req.Value
	if err := workspace.SaveVariables(path, vars); err != nil {
		return nil, err
	}
	return map[string]string{"name": name}, nil
}

func (s *Server) handleDeleteVariable(r *http.Request) (any, error) {
	name := r.PathValue("name")
	s.mu.Lock()
	defer s.mu.Unlock()
	path := paths.VariablesFile(s.config)
	vars, err := workspace.LoadVariables(path)
	if err != nil {
		return nil, err
	}
	if _, ok := vars[name]; !ok {
		return nil, fail(http.StatusNotFound, "no variable named %s", name)
	}
	delete(vars, name)
	if err := workspace.SaveVariables(path, vars); err != nil {
		return nil, err
	}
	return map[string]string{"name": name}, nil
}
