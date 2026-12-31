package server

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json/jsontext"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"time"

	"github.com/tanq16/claudex/internal/accounts"
	"github.com/tanq16/claudex/internal/attached"
	"github.com/tanq16/claudex/internal/auth"
	"github.com/tanq16/claudex/internal/convo"
	"github.com/tanq16/claudex/internal/fsutil"
	"github.com/tanq16/claudex/internal/mcp"
	"github.com/tanq16/claudex/internal/paths"
	"github.com/tanq16/claudex/internal/respond"
	"github.com/tanq16/claudex/internal/session"
	"github.com/tanq16/claudex/internal/state"
)

const (
	commandTimeout = 30 * time.Second
	heartbeat      = 15 * time.Second
)

func (s *Server) launchConfig(id, dir string, p state.Project, continueLast bool) attached.Config {
	cfg := attached.Config{Name: id, Dir: dir, Continue: continueLast, Schedule: p.Schedule, Later: p.Later, Sequences: p.Sequences, Compaction: s.compaction(p.Compact)}
	if p.Antigravity() {
		cfg.Antigravity = true
		cfg.Env = os.Environ()
		cfg.LogFile = paths.AgyLogFile(s.config, id)
		cfg.ClientVersion = s.cfg.Version
	} else {
		if continueLast {
			files, err := convo.Transcripts(p.Account, dir)
			cfg.Continue = err == nil && len(files) > 0
		}
		cfg.Env = accounts.Env(p.Account, s.defaultAccount)
		cfg.Args = session.SharedArgs(p.Connectors)
		if slices.ContainsFunc(p.MCP, s.mcp.Has) {
			cfg.Args = append(cfg.Args, "--mcp-config", paths.MCPSessionFile(s.config, id))
		}
	}
	if p.Attached != nil {
		cfg.Model, cfg.Effort, cfg.PermissionMode = p.Attached.Model, p.Attached.Effort, p.Attached.PermissionMode
		cfg.Unread, cfg.Failed = p.Attached.Unread, p.Attached.Failed
	}
	cfg.PermissionMode = cmp.Or(cfg.PermissionMode, "bypassPermissions")
	return cfg
}

func (s *Server) startAttached(id, dir string, p state.Project, continueLast bool) error {
	cfg := s.launchConfig(id, dir, p, continueLast)
	picked, err := s.mcp.Grant(id, s.localURL(), p.MCP)
	if err != nil {
		return err
	}
	sessionFile := paths.MCPSessionFile(s.config, id)
	if !cfg.Antigravity && len(picked) > 0 {
		if err := fsutil.WriteJSON(sessionFile, map[string]any{"mcpServers": picked}); err != nil {
			return err
		}
	} else if err := os.Remove(sessionFile); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	if cfg.Antigravity {
		servers, err := mcp.ACPServers(dir, picked)
		if err != nil {
			return fail(http.StatusConflict, "%v", err)
		}
		if err := os.MkdirAll(filepath.Dir(cfg.LogFile), 0o700); err != nil {
			return err
		}
		if err := os.Remove(cfg.LogFile); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return err
		}
		cfg.MCP = servers
	}
	return s.host.Start(cfg)
}

func logAttached(r attached.Report) {
	switch r.Kind {
	case attached.Exited:
		slog.Info("attached session exited", "session", r.Session, "code", r.Code)
	case attached.InitializeFailed:
		slog.Warn("initialize failed", "session", r.Session, "err", r.Err)
	case attached.ImageNotStored:
		slog.Warn("could not store an image from a tool result", "session", r.Session, "err", r.Err)
	case attached.WriteFailed:
		slog.Debug("write to claude failed", "session", r.Session, "err", r.Err)
	case attached.LineUnreadable:
		slog.Debug("unreadable line from claude", "session", r.Session, "err", r.Err)
	case attached.ContextRefreshFailed:
		slog.Debug("context refresh failed", "session", r.Session, "err", r.Err)
	case attached.SettingsRefreshFailed:
		slog.Debug("settings refresh failed", "session", r.Session, "err", r.Err)
	case attached.UsageReadFailed:
		slog.Debug("agy usage read failed", "err", r.Err)
	case attached.Panicked:
		slog.Error("recovered from a panic", "session", r.Session, "err", r.Err)
	}
}

func (s *Server) syncAttached() {
	s.mu.Lock()
	defer s.mu.Unlock()
	st, err := s.loadState()
	if err != nil {
		slog.Warn("could not load state to record attached sessions", "err", err)
		return
	}
	live := s.host.Settings()
	changed := false
	for dir, p := range st.Projects {
		if !s.hasRoot(filepath.Dir(dir)) {
			continue
		}
		cur, running := live[projectID(dir)]
		if !running && p.Attached == nil {
			continue
		}
		var next state.Attached
		task, later, sequences := p.Schedule, p.Later, p.Sequences
		if running {
			next = state.Attached{Model: cur.Model, Effort: cur.Effort, PermissionMode: cur.PermissionMode, PID: cur.PID, StartedAt: cur.StartedAt.UnixMilli(), Unread: cur.Unread, Failed: cur.Failed}
			task, later, sequences = cur.Schedule, cur.Later, cur.Sequences
		} else {
			next = state.Attached{Model: p.Attached.Model, Effort: p.Attached.Effort, PermissionMode: p.Attached.PermissionMode}
		}
		if p.Attached != nil && *p.Attached == next && reflect.DeepEqual(p.Schedule, task) && reflect.DeepEqual(p.Later, later) && reflect.DeepEqual(p.Sequences, sequences) {
			continue
		}
		p.Attached, p.Schedule, p.Later, p.Sequences = &next, task, later, sequences
		st.Projects[dir] = p
		changed = true
	}
	if !changed {
		return
	}
	if err := s.saveState(st); err != nil {
		slog.Warn("could not record attached sessions", "err", err)
	}
}

func (s *Server) resumeAttached(st *state.State, roots ...string) (resumed int) {
	for dir, p := range st.Projects {
		if p.Attached == nil || p.Attached.PID == 0 || !slices.Contains(roots, filepath.Dir(dir)) {
			continue
		}
		if attached.KillLeftover(p.Attached.PID, time.UnixMilli(p.Attached.StartedAt)) {
			slog.Info("stopped a leftover attached session", "project", dir, "pid", p.Attached.PID)
		}
		if err := s.startAttached(projectID(dir), dir, p, true); err != nil {
			slog.Warn("could not respawn the attached session", "project", dir, "err", err)
			continue
		}
		slog.Info("attached session respawned with --continue", "project", dir)
		resumed++
	}
	return resumed
}

func (s *Server) shutdown() {
	s.cancel()
	s.syncAttached()
	s.dictation.Close()
	s.host.Shutdown()
	s.lock.Close()
}

func (s *Server) attachedSession(id string) (*attached.Session, error) {
	if _, err := s.dirOf(id); err != nil {
		return nil, err
	}
	sess, err := s.host.Session(id)
	if err != nil {
		return nil, fail(http.StatusConflict, "%s has no running attached session", nameOf(id))
	}
	return sess, nil
}

func (s *Server) handleOpened(r *http.Request) (any, error) {
	id := r.PathValue("project")
	if sess, err := s.host.Session(id); err == nil {
		sess.Opened()
	}
	return map[string]string{"id": id}, nil
}

func commandContext(r *http.Request) (context.Context, context.CancelFunc) {
	return context.WithTimeout(r.Context(), commandTimeout)
}

func payloadOrEmpty(v jsontext.Value) jsontext.Value {
	if len(v) == 0 {
		return jsontext.Value("{}")
	}
	return v
}

func (s *Server) handlePrompt(r *http.Request) (any, error) {
	sess, err := s.attachedSession(r.PathValue("project"))
	if err != nil {
		return nil, err
	}
	if err := parseForm(r, maxPromptBody, "prompt"); err != nil {
		return nil, err
	}
	defer r.MultipartForm.RemoveAll()
	text := r.FormValue("text")
	blocks, err := imageBlocks(r.MultipartForm.File["files"])
	if err != nil {
		return nil, err
	}
	ctx, cancel := commandContext(r)
	defer cancel()
	id, err := sess.Prompt(ctx, text, blocks)
	if err != nil {
		return nil, err
	}
	return map[string]string{"uuid": id}, nil
}

func (s *Server) handleAnswer(r *http.Request) (any, error) {
	var payload jsontext.Value
	if err := decode(r, &payload); err != nil {
		return nil, err
	}
	sess, err := s.attachedSession(r.PathValue("project"))
	if err != nil {
		return nil, err
	}
	ctx, cancel := commandContext(r)
	defer cancel()
	if err := sess.Answer(ctx, r.PathValue("id"), payload); err != nil {
		return nil, err
	}
	return map[string]string{"requestId": r.PathValue("id")}, nil
}

func (s *Server) handleInterrupt(r *http.Request) (any, error) {
	sess, err := s.attachedSession(r.PathValue("project"))
	if err != nil {
		return nil, err
	}
	ctx, cancel := commandContext(r)
	defer cancel()
	resp, err := sess.Interrupt(ctx)
	return payloadOrEmpty(resp), err
}

func (s *Server) handleStopTask(r *http.Request) (any, error) {
	sess, err := s.attachedSession(r.PathValue("project"))
	if err != nil {
		return nil, err
	}
	ctx, cancel := commandContext(r)
	defer cancel()
	resp, err := sess.StopTask(ctx, r.PathValue("task"))
	return payloadOrEmpty(resp), err
}

func (s *Server) handleTaskOutput(r *http.Request) (any, error) {
	sess, err := s.attachedSession(r.PathValue("project"))
	if err != nil {
		return nil, err
	}
	ctx, cancel := commandContext(r)
	defer cancel()
	resp, err := sess.TaskOutput(ctx, r.PathValue("task"))
	return payloadOrEmpty(resp), err
}

func (s *Server) handleSetting(apply func(*attached.Session, context.Context, string) error, field string) func(r *http.Request) (any, error) {
	return func(r *http.Request) (any, error) {
		var req map[string]string
		if err := decode(r, &req); err != nil {
			return nil, err
		}
		value := strings.TrimSpace(req[field])
		if value == "" {
			return nil, fail(http.StatusBadRequest, "%s is required", field)
		}
		sess, err := s.attachedSession(r.PathValue("project"))
		if err != nil {
			return nil, err
		}
		ctx, cancel := commandContext(r)
		defer cancel()
		if err := apply(sess, ctx, value); err != nil {
			return nil, err
		}
		return map[string]string{field: value}, nil
	}
}

func (s *Server) handlePermissionMode(r *http.Request) (any, error) {
	var req map[string]string
	if err := decode(r, &req); err != nil {
		return nil, err
	}
	mode := strings.TrimSpace(req["mode"])
	if mode == "" {
		return nil, fail(http.StatusBadRequest, "mode is required")
	}
	id := r.PathValue("project")
	sess, err := s.attachedSession(id)
	if err != nil {
		return nil, err
	}
	ctx, cancel := commandContext(r)
	defer cancel()
	err = sess.SetPermissionMode(ctx, mode)
	if errors.Is(err, attached.ErrNeedsRestart) {
		err = s.restartProject(id, func(p *state.Project) {
			next := state.Attached{}
			if p.Attached != nil {
				next = *p.Attached
			}
			next.PermissionMode = mode
			p.Attached = &next
		})
	}
	if err != nil {
		return nil, err
	}
	return map[string]string{"mode": mode}, nil
}

func (s *Server) handleImage(w http.ResponseWriter, r *http.Request, _ auth.Access) {
	name := r.PathValue("file")
	path, ok := s.images.Path(name)
	if !ok {
		respond.Error(w, r, http.StatusNotFound, "no such image")
		return
	}
	if r.URL.Query().Has("thumb") {
		if thumb, err := s.images.Thumb(path); err != nil {
			slog.Warn("could not make a thumbnail", "image", name, "err", err)
		} else {
			path = thumb
		}
	}
	w.Header().Set("Cache-Control", "private, max-age=604800, immutable")
	sandbox(w.Header())
	http.ServeFile(w, r, path)
}

type sseWriter struct {
	w           http.ResponseWriter
	lastSummary []byte
}

func (sw *sseWriter) event(id, name string, data []byte) {
	if id != "" {
		fmt.Fprintf(sw.w, "id: %s\n", id)
	}
	fmt.Fprintf(sw.w, "event: %s\ndata: %s\n\n", name, data)
}

func (sw *sseWriter) summary(host *attached.Host) {
	data := host.SummaryJSON()
	if data == nil || bytes.Equal(data, sw.lastSummary) {
		return
	}
	sw.lastSummary = data
	sw.event("", "summary", data)
}

func (sw *sseWriter) open(sub *attached.Subscription) {
	if sub.Reset != nil {
		sw.event(sub.ResetID, "reset", sub.Reset)
		return
	}
	if data, ok := sub.Snapshot(); ok {
		sw.event("", "session", data)
	}
	for _, ev := range sub.Backlog {
		sw.event(ev.ID, ev.Name, ev.Data)
	}
}

func (s *Server) handleEvents(w http.ResponseWriter, r *http.Request, a auth.Access) {
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	defer s.auth.Track(a, cancel)()
	id := r.URL.Query().Get("session")
	if id != "" {
		if _, err := s.dirOf(id); err != nil {
			respond.Error(w, r, http.StatusBadRequest, err.Error())
			return
		}
	}
	cursor := cmp.Or(r.Header.Get("Last-Event-ID"), r.URL.Query().Get("after"))
	wake, unwatch := s.host.Watch()
	defer unwatch()

	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	rc := http.NewResponseController(w)
	sw := &sseWriter{w: w}
	sw.summary(s.host)

	var sub *attached.Subscription
	if id != "" {
		sub = s.host.Subscribe(id, cursor)
		defer func() { sub.Close() }()
		sw.open(sub)
	}
	if rc.Flush() != nil {
		return
	}

	beat := time.Tick(heartbeat)
	for {
		var live <-chan attached.Event
		if sub != nil {
			live = sub.Live
		}
		select {
		case <-ctx.Done():
			return
		case <-beat:
			sw.event("", "ping", []byte("{}"))
		case ev, ok := <-live:
			if !ok {
				return
			}
			sw.event(ev.ID, ev.Name, ev.Data)
		case <-wake:
			sw.summary(s.host)
			if sub == nil {
				break
			}
			if s.host.Epoch(id) != sub.Epoch {
				sub.Close()
				sub = s.host.Subscribe(id, "")
				sw.open(sub)
			} else if data, ok := sub.Snapshot(); ok {
				sw.event("", "session", data)
			}
		}
		if rc.Flush() != nil {
			return
		}
	}
}
