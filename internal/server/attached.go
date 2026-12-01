package server

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/rs/zerolog/log"
	"github.com/tanq16/claudex/internal/accounts"
	"github.com/tanq16/claudex/internal/attached"
	"github.com/tanq16/claudex/internal/convo"
	"github.com/tanq16/claudex/internal/mcp"
	"github.com/tanq16/claudex/internal/paths"
	"github.com/tanq16/claudex/internal/session"
	"github.com/tanq16/claudex/internal/state"
)

const (
	commandTimeout = 30 * time.Second
	heartbeat      = 15 * time.Second
)

func (s *Server) startAttached(name, dir string, p state.Project, continueLast bool) error {
	if p.Antigravity() {
		return s.startAgy(name, dir, p, continueLast)
	}
	if err := accounts.Trust(p.Account, s.launcher.DefaultAccount, dir); err != nil {
		return fmt.Errorf("trusting %s for the account: %w", dir, err)
	}
	if continueLast {
		ids, err := convo.SessionIDs(p.Account, dir)
		continueLast = err == nil && len(ids) > 0
	}
	cfg := attached.Config{
		Name:     name,
		Dir:      dir,
		Env:      accounts.Env(p.Account, s.launcher.DefaultAccount),
		Args:     session.SharedArgs(p.Connectors, s.launcher.PluginDir),
		Continue: continueLast,
	}
	if a := p.Attached; a != nil {
		cfg.Model, cfg.Effort, cfg.PermissionMode = a.Model, a.Effort, a.PermissionMode
	}
	cfg.PermissionMode = cmp.Or(cfg.PermissionMode, "bypassPermissions")
	return s.host.Start(cfg)
}

func (s *Server) startAgy(name, dir string, p state.Project, continueLast bool) error {
	servers, err := mcp.ACPServers(dir)
	if err != nil {
		return fail(http.StatusConflict, "%v", err)
	}
	logFile := paths.AgyLogFile(s.config, name)
	if err := os.MkdirAll(filepath.Dir(logFile), 0o700); err != nil {
		return err
	}
	if err := os.Remove(logFile); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	cfg := attached.Config{
		Name:          name,
		Dir:           dir,
		Env:           os.Environ(),
		Continue:      continueLast,
		Antigravity:   true,
		MCP:           servers,
		LogFile:       logFile,
		ClientVersion: s.cfg.Version,
	}
	if a := p.Attached; a != nil {
		cfg.Model, cfg.Effort, cfg.PermissionMode = a.Model, a.Effort, a.PermissionMode
	}
	cfg.PermissionMode = cmp.Or(cfg.PermissionMode, "bypassPermissions")
	return s.host.Start(cfg)
}

func logAttached(r attached.Report) {
	switch r.Kind {
	case attached.Exited:
		log.Info().Str("session", r.Session).Int("code", r.Code).Msg("attached session exited")
	case attached.InitializeFailed:
		log.Warn().Err(r.Err).Str("session", r.Session).Msg("initialize failed")
	case attached.ImageNotStored:
		log.Warn().Err(r.Err).Str("session", r.Session).Msg("could not store an image from a tool result")
	case attached.WriteFailed:
		log.Debug().Err(r.Err).Str("session", r.Session).Msg("write to claude failed")
	case attached.LineUnreadable:
		log.Debug().Err(r.Err).Str("session", r.Session).Msg("unreadable line from claude")
	case attached.ContextRefreshFailed:
		log.Debug().Err(r.Err).Str("session", r.Session).Msg("context refresh failed")
	case attached.SettingsRefreshFailed:
		log.Debug().Err(r.Err).Str("session", r.Session).Msg("settings refresh failed")
	}
}

func (s *Server) syncAttached() {
	s.mu.Lock()
	defer s.mu.Unlock()
	st, err := s.loadState()
	if err != nil {
		log.Warn().Err(err).Msg("could not load state to record attached sessions")
		return
	}
	live := s.host.Settings()
	changed := false
	for dir, p := range st.Projects {
		if p.SessionMode() != state.ModeAttached || filepath.Dir(dir) != s.root {
			continue
		}
		next := state.Attached{}
		if cur, ok := live[filepath.Base(dir)]; ok {
			next = state.Attached{Model: cur.Model, Effort: cur.Effort, PermissionMode: cur.PermissionMode, PID: cur.PID, StartedAt: cur.StartedAt.UnixMilli()}
		} else if p.Attached != nil {
			next = state.Attached{Model: p.Attached.Model, Effort: p.Attached.Effort, PermissionMode: p.Attached.PermissionMode}
		}
		if p.Attached != nil && *p.Attached == next {
			continue
		}
		p.Attached = &next
		st.Projects[dir] = p
		changed = true
	}
	if !changed {
		return
	}
	if err := s.saveState(st); err != nil {
		log.Warn().Err(err).Msg("could not record attached sessions")
	}
}

func (s *Server) resumeAttached() error {
	st, err := s.loadState()
	if err != nil {
		return err
	}
	for dir, p := range st.Projects {
		if p.SessionMode() != state.ModeAttached || p.Attached == nil || p.Attached.PID == 0 || filepath.Dir(dir) != s.root {
			continue
		}
		name := filepath.Base(dir)
		if attached.KillLeftover(p.Attached.PID, time.UnixMilli(p.Attached.StartedAt)) {
			log.Info().Str("project", name).Int("pid", p.Attached.PID).Msg("stopped a leftover attached session")
		}
		if err := s.startAttached(name, dir, p, true); err != nil {
			log.Warn().Err(err).Str("project", name).Msg("could not respawn the attached session")
			continue
		}
		log.Info().Str("project", name).Msg("attached session respawned with --continue")
	}
	return nil
}

func (s *Server) Busy() map[string][]string {
	return s.host.Busy()
}

func (s *Server) Shutdown() {
	s.cancel()
	s.syncAttached()
	s.host.Shutdown()
}

func (s *Server) attachedSession(name string) (*attached.Session, error) {
	if _, err := s.dirOf(name); err != nil {
		return nil, err
	}
	sess, err := s.host.Session(name)
	if err != nil {
		return nil, fail(http.StatusConflict, "%s has no running attached session", name)
	}
	return sess, nil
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
	sess, err := s.attachedSession(r.PathValue("name"))
	if err != nil {
		return nil, err
	}
	if err := r.ParseMultipartForm(maxUploadMem); err != nil {
		return nil, fail(http.StatusBadRequest, "the prompt is not a multipart form: %v", err)
	}
	defer r.MultipartForm.RemoveAll()
	text := r.FormValue("text")
	blocks, saved, err := s.attachments(r, r.MultipartForm.File["files"], sess.Antigravity())
	if err != nil {
		return nil, err
	}
	if len(saved) > 0 {
		text = strings.TrimSpace(text + "\n\nAttached files, saved in the project:\n- " + strings.Join(saved, "\n- "))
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
	sess, err := s.attachedSession(r.PathValue("name"))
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
	sess, err := s.attachedSession(r.PathValue("name"))
	if err != nil {
		return nil, err
	}
	ctx, cancel := commandContext(r)
	defer cancel()
	resp, err := sess.Interrupt(ctx)
	return payloadOrEmpty(resp), err
}

func (s *Server) handleStopTask(r *http.Request) (any, error) {
	sess, err := s.attachedSession(r.PathValue("name"))
	if err != nil {
		return nil, err
	}
	ctx, cancel := commandContext(r)
	defer cancel()
	resp, err := sess.StopTask(ctx, r.PathValue("task"))
	return payloadOrEmpty(resp), err
}

func (s *Server) handleTaskOutput(r *http.Request) (any, error) {
	sess, err := s.attachedSession(r.PathValue("name"))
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
		sess, err := s.attachedSession(r.PathValue("name"))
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
	name := r.PathValue("name")
	sess, err := s.attachedSession(name)
	if err != nil {
		return nil, err
	}
	ctx, cancel := commandContext(r)
	defer cancel()
	err = sess.SetPermissionMode(ctx, mode)
	if errors.Is(err, attached.ErrNeedsRestart) {
		err = s.restartWithMode(name, mode)
	}
	if err != nil {
		return nil, err
	}
	return map[string]string{"mode": mode}, nil
}

func (s *Server) restartWithMode(name, mode string) error {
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
	next := state.Attached{}
	if p.Attached != nil {
		next = *p.Attached
	}
	if live, ok := s.host.Settings()[name]; ok {
		next.Model, next.Effort = live.Model, live.Effort
	}
	next.PermissionMode = mode
	p.Attached = &next
	p.LastActive = time.Now().UnixMilli()
	st.Projects[dir] = p
	if err := s.saveState(st); err != nil {
		return err
	}
	if err := s.host.Stop(name); err != nil && !errors.Is(err, attached.ErrNotRunning) {
		return err
	}
	return s.startAttached(name, dir, p, true)
}

func (s *Server) handleContext(r *http.Request) (any, error) {
	sess, err := s.attachedSession(r.PathValue("name"))
	if err != nil {
		return nil, err
	}
	ctx, cancel := commandContext(r)
	defer cancel()
	return sess.ContextUsage(ctx, "")
}

func (s *Server) handleImage(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("file")
	path, ok := s.images.Path(name)
	if !ok {
		writeError(w, http.StatusNotFound, "no such image")
		return
	}
	if r.URL.Query().Has("thumb") {
		if thumb, err := s.images.Thumb(path); err != nil {
			log.Warn().Err(err).Str("image", name).Msg("could not make a thumbnail")
		} else {
			path = thumb
		}
	}
	w.Header().Set("Cache-Control", "private, max-age=604800, immutable")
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
	data, err := json.Marshal(host.Summary(), json.Deterministic(true))
	if err != nil || bytes.Equal(data, sw.lastSummary) {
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

func (s *Server) handleEvents(w http.ResponseWriter, r *http.Request) {
	name := r.URL.Query().Get("session")
	if name != "" {
		if _, err := s.dirOf(name); err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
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
	if name != "" {
		sub = s.host.Subscribe(name, cursor)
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
		case <-r.Context().Done():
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
			if s.host.Epoch(name) != sub.Epoch {
				sub.Close()
				sub = s.host.Subscribe(name, "")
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
