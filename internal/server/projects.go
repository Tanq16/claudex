package server

import (
	"cmp"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/tanq16/claudex/internal/attached"
	"github.com/tanq16/claudex/internal/convo"
	"github.com/tanq16/claudex/internal/mcp"
	"github.com/tanq16/claudex/internal/paths"
	"github.com/tanq16/claudex/internal/schedule"
	"github.com/tanq16/claudex/internal/state"
	"github.com/tanq16/claudex/internal/workspace"
)

var (
	newDirName = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]*$`)
	repoName   = regexp.MustCompile(`^[\w.-]+/[\w.-]+$`)
)

type projectView struct {
	ID         string            `json:"id"`
	Root       string            `json:"root"`
	Dir        string            `json:"dir"`
	Name       string            `json:"name"`
	Agent      string            `json:"agent"`
	Account    string            `json:"account"`
	Active     bool              `json:"active"`
	StartedAt  *int64            `json:"startedAt"`
	LastActive *int64            `json:"lastActive"`
	MCP        []string          `json:"mcp"`
	MCPPicked  []string          `json:"mcpPicked"`
	Connectors bool              `json:"connectors"`
	Cleanable  bool              `json:"cleanable"`
	Compact    *schedule.Compact `json:"compact"`
	Run        *attached.Summary `json:"run,omitzero"`
	Branch     string            `json:"branch,omitempty"`
	path       string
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
	roots, names := s.rootViews()
	projects := s.projects(st, names)
	if r.URL.Query().Has("branches") {
		var wg sync.WaitGroup
		for i := range projects {
			if projects[i].Active {
				wg.Go(func() {
					defer logPanic()
					projects[i].Branch, _ = currentBranch(r.Context(), projects[i].path)
				})
			}
		}
		wg.Wait()
	}
	return map[string]any{
		"roots":    roots,
		"accounts": s.accounts(),
		"projects": projects,
		"presets":  s.presets(st),
	}, nil
}

func (s *Server) projects(st *state.State, names map[string][]string) []projectView {
	live, runs := s.host.Settings(), s.host.Summary()

	var dirs []string
	for root, found := range names {
		for _, name := range found {
			dirs = append(dirs, filepath.Join(root, name))
		}
	}
	views := []projectView{}
	for _, dir := range dirs {
		id := projectID(dir)
		p := s.entry(st, dir)
		run, active := live[id]
		picked := slices.DeleteFunc(slices.Clone(p.MCP), func(server string) bool { return !s.mcp.Has(server) })
		servers := slices.Concat(mcp.ProjectNames(dir), picked)
		slices.Sort(servers)
		v := projectView{
			ID:         id,
			Root:       rootID(filepath.Dir(dir)),
			Dir:        s.abbrev(dir),
			Name:       filepath.Base(dir),
			Agent:      p.Agent,
			Account:    s.abbrev(p.Account),
			Active:     active,
			MCP:        slices.Compact(servers),
			MCPPicked:  picked,
			Connectors: p.Connectors,
			Cleanable:  workspace.Applied(dir),
			Compact:    p.Compact.Filled(),
			path:       dir,
		}
		if sum, ok := runs[id]; ok {
			v.Run = &sum
		}
		if active {
			v.StartedAt = millis(run.StartedAt)
		}
		var last time.Time
		if files, _ := convo.Transcripts(p.Account, dir); len(files) > 0 {
			last = files[0].ModTime
		}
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
		return cmp.Or(strings.Compare(a.Name, b.Name), strings.Compare(a.Dir, b.Dir))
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

type startRequest struct {
	Root           string   `json:"root"`
	Name           string   `json:"name"`
	Agent          string   `json:"agent"`
	Source         string   `json:"source"`
	Continue       bool     `json:"continue"`
	Model          string   `json:"model"`
	Effort         string   `json:"effort"`
	PermissionMode string   `json:"permissionMode"`
	Account        string   `json:"account"`
	Connectors     bool     `json:"connectors"`
	Servers        []string `json:"servers"`
	Repo           string   `json:"repo"`
	InitGit        bool     `json:"initGit"`
}

func (r startRequest) id() string { return r.Root + idSep + r.Name }

func (s *Server) readStart(r *http.Request) (req startRequest, agent, dir, account string, err error) {
	if err = decode(r, &req); err != nil {
		return
	}
	if agent, err = agentOf(req.Agent); err != nil {
		return
	}
	if agent == state.AgentAntigravity {
		req.Connectors = false
	}
	if req.Servers, err = s.pickedServers(req.Servers); err != nil {
		return
	}
	if dir, err = s.dirOf(req.id()); err != nil {
		return
	}
	account, err = s.resolveAccount(req.Account)
	return
}

func launchProject(req startRequest, agent, account string, previous state.Project) state.Project {
	if req.Source != "existing" {
		previous = state.Project{}
	}
	last := state.Attached{}
	if previous.Attached != nil && previous.Agent == agent {
		last = *previous.Attached
	}
	servers := previous.MCP
	if req.Servers != nil {
		servers = req.Servers
	}
	return state.Project{
		Account:    account,
		Connectors: req.Connectors,
		MCP:        servers,
		LastActive: time.Now().UnixMilli(),
		Agent:      agent,
		Attached: &state.Attached{
			Model:          cmp.Or(strings.TrimSpace(req.Model), last.Model),
			Effort:         cmp.Or(strings.TrimSpace(req.Effort), last.Effort),
			PermissionMode: cmp.Or(strings.TrimSpace(req.PermissionMode), last.PermissionMode),
		},
		Schedule:  previous.Schedule,
		Later:     previous.Later,
		Sequences: previous.Sequences,
		Compact:   previous.Compact,
	}
}

func (s *Server) handleCommand(r *http.Request) (any, error) {
	req, agent, dir, account, err := s.readStart(r)
	if err != nil {
		return nil, err
	}
	s.mu.Lock()
	st, err := s.loadState()
	s.mu.Unlock()
	if err != nil {
		return nil, err
	}
	p := launchProject(req, agent, account, st.Projects[dir])
	cfg := s.launchConfig(req.id(), dir, p, req.Continue)
	l := attached.LaunchFor(cfg)
	if !cfg.Antigravity && account != s.defaultAccount {
		l.Env = append([]string{"CLAUDE_CONFIG_DIR=" + s.abbrev(account)}, l.Env...)
	}
	for i, arg := range l.Args {
		if arg == cfg.LogFile || arg == paths.MCPSessionFile(s.config, req.id()) {
			l.Args[i] = s.abbrev(arg)
		}
	}
	return l, nil
}

func (s *Server) handleStart(r *http.Request) (any, error) {
	req, agent, dir, account, err := s.readStart(r)
	if err != nil {
		return nil, err
	}

	if s.host.Live(req.id()) {
		return nil, fail(http.StatusConflict, "%s already has a running session", req.Name)
	}
	if err := s.prepareSource(r, req, dir); err != nil {
		return nil, err
	}
	discard := func() {
		if req.Source == "existing" {
			return
		}
		if err := os.RemoveAll(dir); err != nil {
			slog.Warn("could not remove the folder of a failed launch", "dir", dir, "err", err)
		}
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	if _, err := s.dirOf(req.id()); err != nil {
		discard()
		return nil, err
	}
	st, err := s.loadState()
	if err != nil {
		discard()
		return nil, err
	}
	if s.host.Live(req.id()) {
		return nil, fail(http.StatusConflict, "%s already has a running session", req.Name)
	}

	p := launchProject(req, agent, account, st.Projects[dir])
	if err := s.startAttached(req.id(), dir, p, req.Continue); err != nil {
		discard()
		return nil, err
	}
	st.Projects[dir] = p
	if err := s.saveState(st); err != nil {
		return nil, err
	}
	slog.Info("session started", "project", dir, "agent", cmp.Or(agent, "claude"), "continue", req.Continue)
	return map[string]any{"id": req.id(), "continue": req.Continue}, nil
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
		return s.requireDir(dir)
	}
	if req.Source != "empty" && req.Source != "clone" {
		return fail(http.StatusBadRequest, "source must be existing, empty, or clone")
	}
	if err := s.requireDir(filepath.Dir(dir)); err != nil {
		return err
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

func (s *Server) stopProject(id string) (*state.State, string, state.Project, error) {
	st, err := s.loadState()
	if err != nil {
		return nil, "", state.Project{}, err
	}
	dir, p, err := s.project(st, id)
	if err != nil {
		return nil, "", state.Project{}, err
	}
	if live, ok := s.host.Settings()[id]; ok {
		next := state.Attached{}
		if p.Attached != nil {
			next = *p.Attached
		}
		next.Model, next.Effort, next.PermissionMode = live.Model, live.Effort, live.PermissionMode
		next.Unread, next.Failed = live.Unread, live.Failed
		p.Attached, p.Schedule, p.Later, p.Sequences = &next, live.Schedule, live.Later, live.Sequences
	}
	return st, dir, p, s.host.Stop(id)
}

func (s *Server) handleStop(r *http.Request) (any, error) {
	id := r.PathValue("project")
	s.mu.Lock()
	defer s.mu.Unlock()
	st, dir, p, err := s.stopProject(id)
	if errors.Is(err, attached.ErrNotRunning) {
		return nil, fail(http.StatusConflict, "%s is not running", nameOf(id))
	}
	if err != nil {
		return nil, err
	}
	p.LastActive = time.Now().UnixMilli()
	st.Projects[dir] = p
	if err := s.saveState(st); err != nil {
		return nil, err
	}
	return map[string]string{"id": id}, nil
}

func (s *Server) handleRestart(r *http.Request) (any, error) {
	id := r.PathValue("project")
	if err := s.restartProject(id, nil); err != nil {
		return nil, err
	}
	return map[string]string{"id": id}, nil
}

func (s *Server) restartProject(id string, change func(*state.Project)) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	st, dir, p, err := s.stopProject(id)
	if err != nil && !errors.Is(err, attached.ErrNotRunning) {
		return err
	}
	if change != nil {
		change(&p)
	}
	p.LastActive = time.Now().UnixMilli()
	st.Projects[dir] = p
	if err := s.saveState(st); err != nil {
		return err
	}
	return s.startAttached(id, dir, p, true)
}

func (s *Server) pickedServers(names []string) ([]string, error) {
	for _, name := range names {
		if !s.mcp.Has(name) {
			return nil, fail(http.StatusBadRequest, "no MCP server named %s", name)
		}
	}
	slices.Sort(names)
	return slices.Compact(names), nil
}

func (s *Server) handleSetConnectors(r *http.Request) (any, error) {
	var req struct {
		Connectors bool     `json:"connectors"`
		Servers    []string `json:"servers"`
	}
	if err := decode(r, &req); err != nil {
		return nil, err
	}
	servers, err := s.pickedServers(req.Servers)
	if err != nil {
		return nil, err
	}
	id := r.PathValue("project")
	running, err := s.storeConnectors(id, req.Connectors, servers)
	if err != nil {
		return nil, err
	}
	if running {
		if err := s.restartProject(id, nil); err != nil {
			return nil, err
		}
	}
	return map[string]any{"id": id, "restarted": running}, nil
}

func (s *Server) storeConnectors(id string, on bool, servers []string) (running bool, err error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	st, err := s.loadState()
	if err != nil {
		return false, err
	}
	dir, p, err := s.project(st, id)
	if err != nil {
		return false, err
	}
	if on && p.Antigravity() {
		return false, fail(http.StatusBadRequest, "%s runs Antigravity, which has no claude.ai connectors", nameOf(id))
	}
	p.Connectors, p.MCP = on, servers
	st.Projects[dir] = p
	return s.host.Live(id), s.saveState(st)
}

func (s *Server) handleClean(r *http.Request) (any, error) {
	id := r.PathValue("project")
	s.mu.Lock()
	defer s.mu.Unlock()
	dir, err := s.projectDir(id)
	if err != nil {
		return nil, err
	}
	if err := workspace.Clean(dir); err != nil {
		return nil, err
	}
	return map[string]string{"id": id}, nil
}

func (s *Server) handlePresetStatus(r *http.Request) (any, error) {
	dir, err := s.projectDir(r.PathValue("project"))
	if err != nil {
		return nil, err
	}
	existing, err := workspace.Existing(dir)
	if err != nil {
		return nil, err
	}
	inGit, excluded, err := workspace.ExcludeBlock(dir)
	if err != nil {
		return nil, err
	}
	return map[string]any{"existing": existing, "git": inGit, "excluded": excluded}, nil
}

func (s *Server) handleApplyPresets(r *http.Request) (any, error) {
	id := r.PathValue("project")
	var req struct {
		Presets  []string `json:"presets"`
		Existing string   `json:"existing"`
	}
	if err := decode(r, &req); err != nil {
		return nil, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	dir, err := s.projectDir(id)
	if err != nil {
		return nil, err
	}
	res, err := workspace.Apply(workspace.ApplyConfig{
		Root:       dir,
		PresetsDir: paths.RemotePresetsDir(s.config),
		Presets:    req.Presets,
		Existing:   req.Existing,
	})
	if err != nil {
		return nil, err
	}
	slog.Info("presets applied", "project", dir, "presets", req.Presets, "renamed", len(res.Renamed))
	return res, nil
}

func (s *Server) requireDir(dir string) error {
	if info, err := os.Stat(dir); err != nil || !info.IsDir() {
		return fail(http.StatusNotFound, "%s is not a directory", s.abbrev(dir))
	}
	return nil
}
