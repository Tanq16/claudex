package server

import (
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/tanq16/claudex/internal/attached"
	"github.com/tanq16/claudex/internal/schedule"
)

func (s *Server) changeAttached(id string, change func(sess *attached.Session, save attached.Save) error) error {
	sess, err := s.attachedSession(id)
	if err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return change(sess, func(task *schedule.Task, later []schedule.Later, sequences []schedule.Sequence) error {
		st, err := s.loadState()
		if err != nil {
			return fmt.Errorf("could not load the saved state: %w", err)
		}
		dir, p, err := s.project(st, id)
		if err != nil {
			return err
		}
		p.Schedule, p.Later, p.Sequences = task, later, sequences
		st.Projects[dir] = p
		if err := s.saveState(st); err != nil {
			return fmt.Errorf("could not save the change: %w", err)
		}
		return nil
	})
}

func invalidTask(err error) error {
	if fe, ok := errors.AsType[*schedule.FieldError](err); ok {
		return failField(http.StatusBadRequest, fe.Field, "%v", err)
	}
	return fail(http.StatusBadRequest, "%v", err)
}

func (s *Server) handleSetSchedule(r *http.Request) (any, error) {
	var req struct {
		schedule.Task
		Snippet string `json:"snippet"`
	}
	if err := decode(r, &req); err != nil {
		return nil, err
	}
	t := req.Task
	if req.Snippet != "" {
		var err error
		if t.Prompt, t.Title, t.Prompts, err = s.savedPrompt(req.Snippet); err != nil {
			return nil, err
		}
	}
	if err := t.Normalize(); err != nil {
		return nil, invalidTask(err)
	}
	var out *schedule.Task
	err := s.changeAttached(r.PathValue("project"), func(sess *attached.Session, save attached.Save) (err error) {
		out, err = sess.SetSchedule(&t, save)
		return err
	})
	if err == nil {
		s.countUse(req.Snippet)
	}
	return out, err
}

func (s *Server) savedPrompt(id string) (text, title string, prompts []string, err error) {
	saved, err := s.snippet(id)
	switch {
	case err != nil:
		return "", "", nil, failField(http.StatusBadRequest, "snippet", "%v", err)
	case len(saved.Prompts) > 0:
		return "", saved.Title, saved.Prompts, nil
	}
	return saved.Text, "", nil, nil
}

func (s *Server) countUse(id string) {
	if id == "" {
		return
	}
	if _, err := s.useSnippet(id); err != nil {
		slog.Warn("could not count a saved prompt's use", "err", err)
	}
}

func (s *Server) handleStopSchedule(r *http.Request) (any, error) {
	if err := s.changeAttached(r.PathValue("project"), (*attached.Session).StopSchedule); err != nil {
		return nil, err
	}
	return map[string]string{"project": r.PathValue("project")}, nil
}

func (s *Server) handleAddLater(r *http.Request) (any, error) {
	var req struct {
		Text    string `json:"text"`
		Snippet string `json:"snippet"`
		At      int64  `json:"at"`
	}
	if err := decode(r, &req); err != nil {
		return nil, err
	}
	m := schedule.Later{Text: strings.TrimSpace(req.Text), At: req.At}
	if req.Snippet != "" {
		var err error
		if m.Text, m.Title, m.Prompts, err = s.savedPrompt(req.Snippet); err != nil {
			return nil, err
		}
	}
	switch {
	case m.Text == "" && len(m.Prompts) == 0:
		return nil, fail(http.StatusBadRequest, "the message is empty")
	case !time.UnixMilli(m.At).After(time.Now()):
		return nil, fail(http.StatusBadRequest, "the send time has passed")
	}
	var out schedule.Later
	err := s.changeAttached(r.PathValue("project"), func(sess *attached.Session, save attached.Save) (err error) {
		out, err = sess.AddLater(m, save)
		return err
	})
	if err == nil {
		s.countUse(req.Snippet)
	}
	return out, err
}

func (s *Server) handleAddSequence(r *http.Request) (any, error) {
	var req struct {
		Snippet string `json:"snippet"`
	}
	if err := decode(r, &req); err != nil {
		return nil, err
	}
	snippet, err := s.snippet(req.Snippet)
	if err != nil {
		return nil, err
	}
	if len(snippet.Prompts) == 0 {
		return nil, fail(http.StatusBadRequest, "%s is not a playbook", snippet.Title)
	}
	var out schedule.Sequence
	err = s.changeAttached(r.PathValue("project"), func(sess *attached.Session, save attached.Save) (err error) {
		out, err = sess.AddSequence(snippet.Title, snippet.Prompts, save)
		return err
	})
	if err != nil {
		return nil, err
	}
	s.countUse(snippet.ID)
	return out, nil
}

func (s *Server) handleWaiting(apply func(*attached.Session, string, attached.Save) error) func(r *http.Request) (any, error) {
	return func(r *http.Request) (any, error) {
		id := r.PathValue("id")
		err := s.changeAttached(r.PathValue("project"), func(sess *attached.Session, save attached.Save) error {
			return apply(sess, id, save)
		})
		if err != nil {
			return nil, err
		}
		return map[string]string{"id": id}, nil
	}
}
