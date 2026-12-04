package server

import (
	"cmp"
	"context"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/tanq16/claudex/internal/attached"
	"github.com/tanq16/claudex/internal/convo"
	"github.com/tanq16/claudex/internal/mcp"
	"github.com/tanq16/claudex/internal/paths"
	"github.com/tanq16/claudex/internal/state"
	"github.com/tanq16/claudex/internal/workspace"
)

var (
	newDirName = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]*$`)
	repoName   = regexp.MustCompile(`^[\w.-]+/[\w.-]+$`)
)

type projectView struct {
	Dir        string   `json:"dir"`
	Name       string   `json:"name"`
	Agent      string   `json:"agent"`
	Account    string   `json:"account"`
	Active     bool     `json:"active"`
	StartedAt  *int64   `json:"startedAt"`
	LastActive *int64   `json:"lastActive"`
	Presets    []string `json:"presets"`
	MCP        []string `json:"mcp"`
	Connectors bool     `json:"connectors"`
	Stash      bool     `json:"stash"`
}

type mcpSummary struct {
	Name      string `json:"name"`
	Transport string `json:"transport"`
}

func millis(t time.Time) *int64 {
	if t.IsZero() {
		return nil
	}
	return new(t.UnixMilli())
}

func (s *Server) handleState(r *http.Request) (any, error) {
	st, err := s.loadState()
	if err != nil {
		return nil, err
	}
	lib, err := mcp.LoadLibrary(paths.MCPLibraryFile(s.config))
	if err != nil {
		return nil, err
	}
	summaries := make([]mcpSummary, len(lib))
	for i, e := range lib {
		summaries[i] = mcpSummary{Name: e.Name, Transport: e.Transport}
	}
	return map[string]any{
		"root":       s.abbrev(s.root),
		"accounts":   s.accounts(),
		"projects":   s.projects(st),
		"presets":    s.presets(st),
		"mcpLibrary": summaries,
	}, nil
}

func (s *Server) projects(st *state.State) []projectView {
	live := s.host.Settings()

	views := []projectView{}
	for dir, p := range st.Projects {
		if filepath.Dir(dir) != s.root {
			continue
		}
		name := filepath.Base(dir)
		run, active := live[name]
		v := projectView{
			Dir:        s.abbrev(dir),
			Name:       name,
			Agent:      p.Agent,
			Account:    s.abbrev(p.Account),
			Active:     active,
			Presets:    workspace.AppliedPresets(dir),
			MCP:        mcp.ProjectNames(dir),
			Connectors: p.Connectors,
			Stash:      fileExists(s.stashPath(dir)) && !fileExists(filepath.Join(dir, workspace.ResumeFile)),
		}
		if active {
			v.StartedAt = millis(run.StartedAt)
		}
		last := convo.LastActivity(p.Account, dir)
		if stored := time.UnixMilli(p.LastActive); p.LastActive > 0 && stored.After(last) {
			last = stored
		}
		v.LastActive = millis(last)
		views = append(views, v)
	}
	slices.SortFunc(views, func(a, b projectView) int {
		if a.Active != b.Active {
			if a.Active {
				return -1
			}
			return 1
		}
		if c := cmp.Compare(deref(b.LastActive), deref(a.LastActive)); c != 0 {
			return c
		}
		return strings.Compare(a.Name, b.Name)
	})
	return views
}

func deref(p *int64) int64 {
	if p == nil {
		return 0
	}
	return *p
}

func fileExists(path string) bool {
	_, err := os.Lstat(path)
	return err == nil
}

func (s *Server) stashPath(dir string) string {
	return paths.ResumeStash(s.config, dir)
}

func (s *Server) handleDirectories(r *http.Request) (any, error) {
	st, err := s.loadState()
	if err != nil {
		return nil, err
	}
	entries, err := os.ReadDir(s.root)
	if err != nil {
		return nil, err
	}
	type directory struct {
		Name    string   `json:"name"`
		Foreign []string `json:"foreign"`
		Presets []string `json:"presets"`
		MCP     []string `json:"mcp"`
	}
	dirs := []directory{}
	for _, e := range entries {
		dir := filepath.Join(s.root, e.Name())
		if !e.IsDir() || strings.HasPrefix(e.Name(), ".") {
			continue
		}
		if _, tracked := st.Projects[dir]; tracked {
			continue
		}
		dirs = append(dirs, directory{Name: e.Name(), Foreign: workspace.Foreign(dir), Presets: workspace.AppliedPresets(dir), MCP: mcp.ProjectNames(dir)})
	}
	return dirs, nil
}

type startRequest struct {
	Name           string   `json:"name"`
	Agent          string   `json:"agent"`
	Source         string   `json:"source"`
	Continue       bool     `json:"continue"`
	Model          string   `json:"model"`
	Effort         string   `json:"effort"`
	PermissionMode string   `json:"permissionMode"`
	Account        string   `json:"account"`
	Presets        []string `json:"presets"`
	MCP            []string `json:"mcp"`
	Connectors     bool     `json:"connectors"`
	Repo           string   `json:"repo"`
	InitGit        bool     `json:"initGit"`
	oldChoice
}

func (s *Server) handleStart(r *http.Request) (any, error) {
	var req startRequest
	if err := decode(r, &req); err != nil {
		return nil, err
	}
	agent, err := agentOf(req.Agent)
	if err != nil {
		return nil, err
	}
	if agent == state.AgentAntigravity {
		req.Connectors = false
	}
	dir, err := s.dirOf(req.Name)
	if err != nil {
		return nil, err
	}
	account, err := s.resolveAccount(req.Account)
	if err != nil {
		return nil, err
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	st, err := s.loadState()
	if err != nil {
		return nil, err
	}
	previous, tracked := st.Projects[dir]
	if s.host.Live(req.Name) {
		return nil, fail(http.StatusConflict, "%s already has a running session", req.Name)
	}

	if err := s.prepareSource(r, req, dir); err != nil {
		return nil, err
	}

	if err := s.refreshRemotePresets(r.Context(), st, req.Presets); err != nil {
		return nil, err
	}
	cfg, err := s.presetConfig(dir, req.Presets)
	if err != nil {
		return nil, err
	}
	old, err := launchOldFiles(cfg, tracked)
	if err != nil {
		return nil, err
	}
	choice := req.oldChoice
	if req.Source == "clone" {
		choice = oldChoice{ReplaceOld: true, KeepResume: true}
	}
	if err := s.replaceOld(dir, old, choice, func() error {
		if err := s.selectLibraryMCP(dir, req.MCP); err != nil {
			return err
		}
		if !applies(cfg) {
			return nil
		}
		return workspace.Apply(cfg)
	}); err != nil {
		return nil, err
	}

	last := state.Attached{}
	if previous.Attached != nil && previous.Agent == agent {
		last = *previous.Attached
	}
	p := state.Project{
		Account:    account,
		Connectors: req.Connectors,
		LastActive: time.Now().UnixMilli(),
		Agent:      agent,
		Attached: &state.Attached{
			Model:          cmp.Or(strings.TrimSpace(req.Model), last.Model),
			Effort:         cmp.Or(strings.TrimSpace(req.Effort), last.Effort),
			PermissionMode: cmp.Or(strings.TrimSpace(req.PermissionMode), last.PermissionMode),
		},
	}
	st.Projects[dir] = p
	if err := s.saveState(st); err != nil {
		return nil, err
	}
	if err := s.startAttached(req.Name, dir, p, req.Continue); err != nil {
		return nil, err
	}
	slog.Info("session started", "project", req.Name, "agent", cmp.Or(agent, "claude"), "continue", req.Continue)
	return map[string]any{"name": req.Name, "continue": req.Continue}, nil
}

func agentOf(v string) (string, error) {
	switch v {
	case "", "claude":
		return "", nil
	case state.AgentAntigravity:
		return state.AgentAntigravity, nil
	}
	return "", fail(http.StatusBadRequest, "agent must be claude or antigravity")
}

func (s *Server) prepareSource(r *http.Request, req startRequest, dir string) error {
	if req.Source == "existing" {
		return s.requireDir(req.Name, dir)
	}
	if req.Source != "empty" && req.Source != "clone" {
		return fail(http.StatusBadRequest, "source must be existing, empty, or clone")
	}
	if !newDirName.MatchString(req.Name) {
		return fail(http.StatusBadRequest, "%q is not a valid directory name; use lowercase letters, digits, dots, dashes, and underscores", req.Name)
	}
	if fileExists(dir) {
		return fail(http.StatusConflict, "%s already exists", s.abbrev(dir))
	}
	if req.Source == "empty" {
		if err := os.Mkdir(dir, 0o755); err != nil || !req.InitGit {
			return err
		}
		cmd := exec.CommandContext(r.Context(), "git", "init", "-b", "main")
		cmd.Dir = dir
		if out, err := cmd.CombinedOutput(); err != nil {
			os.RemoveAll(dir)
			return fmt.Errorf("git init in %s failed: %s", s.abbrev(dir), cmp.Or(strings.TrimSpace(string(out)), err.Error()))
		}
		return nil
	}
	if !repoName.MatchString(req.Repo) {
		return fail(http.StatusBadRequest, "repo must look like owner/name")
	}
	cmd := exec.CommandContext(r.Context(), "gh", "repo", "clone", req.Repo, dir)
	cmd.WaitDelay = 2 * time.Second
	if out, err := cmd.CombinedOutput(); err != nil {
		return fail(http.StatusBadGateway, "cloning %s failed: %s", req.Repo, cmp.Or(strings.TrimSpace(string(out)), err.Error()))
	}
	return nil
}

func (s *Server) handleStop(r *http.Request) (any, error) {
	name := r.PathValue("name")
	s.mu.Lock()
	defer s.mu.Unlock()
	st, err := s.loadState()
	if err != nil {
		return nil, err
	}
	dir, p, err := s.tracked(st, name)
	if err != nil {
		return nil, err
	}
	if err := s.host.Stop(name); errors.Is(err, attached.ErrNotRunning) {
		return nil, fail(http.StatusConflict, "%s is not running", name)
	} else if err != nil {
		return nil, err
	}
	p.LastActive = time.Now().UnixMilli()
	st.Projects[dir] = p
	if err := s.saveState(st); err != nil {
		return nil, err
	}
	return map[string]string{"name": name}, nil
}

func (s *Server) handleRestart(r *http.Request) (any, error) {
	name := r.PathValue("name")
	s.mu.Lock()
	defer s.mu.Unlock()
	st, err := s.loadState()
	if err != nil {
		return nil, err
	}
	dir, p, err := s.tracked(st, name)
	if err != nil {
		return nil, err
	}
	if err := s.host.Stop(name); err != nil && !errors.Is(err, attached.ErrNotRunning) {
		return nil, err
	}
	if err := s.startAttached(name, dir, p, true); err != nil {
		return nil, err
	}
	p.LastActive = time.Now().UnixMilli()
	st.Projects[dir] = p
	if err := s.saveState(st); err != nil {
		return nil, err
	}
	return map[string]string{"name": name}, nil
}

func (s *Server) handleUntrack(r *http.Request) (any, error) {
	name := r.PathValue("name")
	s.mu.Lock()
	defer s.mu.Unlock()
	st, err := s.loadState()
	if err != nil {
		return nil, err
	}
	dir, _, err := s.tracked(st, name)
	if err != nil {
		return nil, err
	}
	if s.host.Live(name) {
		return nil, fail(http.StatusConflict, "stop the session before untracking %s", name)
	}
	if err := s.host.Stop(name); err != nil && !errors.Is(err, attached.ErrNotRunning) {
		return nil, err
	}
	delete(st.Projects, dir)
	if err := s.saveState(st); err != nil {
		return nil, err
	}
	return map[string]string{"name": name}, nil
}

func (s *Server) handleClean(r *http.Request) (any, error) {
	name := r.PathValue("name")
	s.mu.Lock()
	defer s.mu.Unlock()
	st, err := s.loadState()
	if err != nil {
		return nil, err
	}
	dir, _, err := s.tracked(st, name)
	if err != nil {
		return nil, err
	}
	stashed, err := workspace.StashResume(dir, s.stashPath(dir))
	if err != nil {
		return nil, err
	}
	if err := workspace.Clean(dir); err != nil {
		return nil, err
	}
	return map[string]any{"name": name, "stashed": stashed}, nil
}

func (s *Server) handleRestoreResume(r *http.Request) (any, error) {
	name := r.PathValue("name")
	s.mu.Lock()
	defer s.mu.Unlock()
	st, err := s.loadState()
	if err != nil {
		return nil, err
	}
	dir, _, err := s.tracked(st, name)
	if err != nil {
		return nil, err
	}
	if err := workspace.RestoreResume(dir, s.stashPath(dir)); err != nil {
		return nil, err
	}
	return map[string]string{"name": name}, nil
}

func (s *Server) handleApplyPresets(r *http.Request) (any, error) {
	name := r.PathValue("name")
	var req struct {
		Presets []string `json:"presets"`
		oldChoice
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
	dir, _, err := s.tracked(st, name)
	if err != nil {
		return nil, err
	}
	if err := s.refreshRemotePresets(r.Context(), st, req.Presets); err != nil {
		return nil, err
	}
	cfg, err := s.presetConfig(dir, req.Presets)
	if err != nil {
		return nil, err
	}
	old, err := launchOldFiles(cfg, true)
	if err != nil {
		return nil, err
	}
	if err := s.replaceOld(dir, old, req.oldChoice, func() error {
		if !applies(cfg) {
			return nil
		}
		return workspace.Apply(cfg)
	}); err != nil {
		return nil, err
	}
	if err := s.saveState(st); err != nil {
		return nil, err
	}
	return map[string]any{"name": name, "presets": workspace.AppliedPresets(dir)}, nil
}

func (s *Server) handlePreflight(r *http.Request) (any, error) {
	name := r.PathValue("name")
	var req struct {
		Presets []string `json:"presets"`
	}
	if err := decode(r, &req); err != nil {
		return nil, err
	}
	dir, err := s.dirOf(name)
	if err != nil {
		return nil, err
	}
	st, err := s.loadState()
	if err != nil {
		return nil, err
	}
	_, tracked := st.Projects[dir]
	if err := s.requireDir(name, dir); err != nil {
		return nil, err
	}
	cfg, err := s.presetConfig(dir, req.Presets)
	if err != nil {
		return nil, err
	}
	old, err := launchOldFiles(cfg, tracked)
	if err != nil {
		return nil, err
	}
	return map[string]any{"old": old.Paths, "resume": old.Resume}, nil
}

type oldChoice struct {
	ReplaceOld bool `json:"replaceOld"`
	KeepResume bool `json:"keepResume"`
}

func applies(cfg workspace.ApplyConfig) bool {
	return len(cfg.Presets) > 0 || workspace.Applied(cfg.Root)
}

func launchOldFiles(cfg workspace.ApplyConfig, tracked bool) (workspace.OldFiles, error) {
	return workspace.FindOldFiles(cfg, !tracked, applies(cfg))
}

func (s *Server) replaceOld(dir string, old workspace.OldFiles, choice oldChoice, apply func() error) error {
	if len(old.Paths) > 0 {
		if !choice.ReplaceOld {
			return fail(http.StatusConflict, "%s holds older AI files that have to be replaced first: %s", filepath.Base(dir), strings.Join(old.Paths, ", "))
		}
		if old.Resume {
			if _, err := workspace.StashResume(dir, s.stashPath(dir)); err != nil {
				return err
			}
		}
		if err := old.Remove(dir); err != nil {
			return err
		}
	}
	if apply != nil {
		if err := apply(); err != nil {
			return err
		}
	}
	if old.Resume && choice.KeepResume {
		return workspace.RestoreResume(dir, s.stashPath(dir))
	}
	return nil
}

func (s *Server) presetConfig(dir string, refs []string) (workspace.ApplyConfig, error) {
	local, remote := paths.PresetsDir(s.config), paths.RemotePresetsDir(s.config)
	for _, ref := range refs {
		if _, err := workspace.FindPreset(local, remote, ref); errors.Is(err, fs.ErrNotExist) {
			return workspace.ApplyConfig{}, fail(http.StatusBadRequest, "no preset named %s", ref)
		} else if err != nil {
			return workspace.ApplyConfig{}, fail(http.StatusBadRequest, "preset %s: %v", ref, err)
		}
	}
	return workspace.ApplyConfig{Root: dir, LocalPresets: local, RemotePresets: remote, Presets: refs}, nil
}

func (s *Server) requireDir(name, dir string) error {
	if info, err := os.Stat(dir); err != nil || !info.IsDir() {
		return fail(http.StatusNotFound, "%s is not a directory under %s", name, s.abbrev(s.root))
	}
	return nil
}

func (s *Server) refreshRemotePresets(ctx context.Context, st *state.State, refs []string) error {
	pulled := map[state.RemotePreset]bool{}
	for _, ref := range refs {
		if err := ctx.Err(); err != nil {
			return err
		}
		tracked, ok := st.RemotePresets[ref]
		source := state.RemotePreset{Repo: tracked.Repo, Path: tracked.Path}
		if !ok || tracked.Repo == "" || pulled[source] {
			continue
		}
		pulled[source] = true
		if _, err := s.pullRemote(ctx, st, tracked.Repo, tracked.Path); err != nil && ctx.Err() == nil {
			slog.Warn("could not update the remote preset; applying the local copy", "preset", ref, "err", err)
		}
	}
	return ctx.Err()
}

func (s *Server) handleSetMCP(r *http.Request) (any, error) {
	name := r.PathValue("name")
	var req struct {
		Servers []jsontext.Value `json:"servers"`
	}
	if err := decode(r, &req); err != nil {
		return nil, err
	}
	var names []string
	var custom []mcp.Entry
	for _, raw := range req.Servers {
		if raw.Kind() == '"' {
			var n string
			if err := json.Unmarshal(raw, &n); err != nil {
				return nil, fail(http.StatusBadRequest, "invalid server name: %v", err)
			}
			names = append(names, n)
			continue
		}
		var e mcp.Entry
		if err := json.Unmarshal(raw, &e); err != nil {
			return nil, fail(http.StatusBadRequest, "invalid server entry: %v", err)
		}
		if err := e.Validate(); err != nil {
			return nil, fail(http.StatusBadRequest, "%v", err)
		}
		custom = append(custom, e)
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	st, err := s.loadState()
	if err != nil {
		return nil, err
	}
	dir, _, err := s.tracked(st, name)
	if err != nil {
		return nil, err
	}
	if err := s.writeProjectMCP(dir, names, custom); err != nil {
		return nil, err
	}
	return map[string]any{"name": name, "mcp": mcp.ProjectNames(dir)}, nil
}

func (s *Server) selectLibraryMCP(dir string, selected []string) error {
	lib, err := mcp.LoadLibrary(paths.MCPLibraryFile(s.config))
	if err != nil {
		return err
	}
	names := slices.Clone(selected)
	for _, n := range mcp.ProjectNames(dir) {
		inLibrary := slices.ContainsFunc(lib, func(e mcp.Entry) bool { return e.Name == n })
		if !inLibrary && !slices.Contains(names, n) {
			names = append(names, n)
		}
	}
	if len(names) == 0 && !fileExists(filepath.Join(dir, workspace.MCPFile)) {
		return nil
	}
	return s.writeProjectMCP(dir, names, nil)
}

func (s *Server) writeProjectMCP(dir string, names []string, custom []mcp.Entry) error {
	lib, err := mcp.LoadLibrary(paths.MCPLibraryFile(s.config))
	if err != nil {
		return err
	}
	existing, err := mcp.ProjectServers(dir)
	if err != nil {
		return fail(http.StatusConflict, "%v", err)
	}
	servers := map[string]jsontext.Value{}
	for _, n := range names {
		if i := slices.IndexFunc(lib, func(e mcp.Entry) bool { return e.Name == n }); i >= 0 {
			if servers[n], err = lib[i].Config(); err != nil {
				return err
			}
			continue
		}
		raw, ok := existing[n]
		if !ok {
			return fail(http.StatusBadRequest, "%s is neither in the MCP library nor in the project's %s", n, workspace.MCPFile)
		}
		servers[n] = raw
	}
	for _, e := range custom {
		if servers[e.Name], err = e.Config(); err != nil {
			return err
		}
	}
	if err := mcp.WriteProject(dir, servers); err != nil {
		return err
	}
	return workspace.WriteGitExclude(dir)
}
