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

func (s *Server) changeAttached(name string, change func(sess *attached.Session, save attached.Save) error) error {
	sess, err := s.attachedSession(name)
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
		dir, p, err := s.project(st, name)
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
	var t schedule.Task
	if err := decode(r, &t); err != nil {
		return nil, err
	}
	if err := t.Normalize(); err != nil {
		return nil, invalidTask(err)
	}
	var out *schedule.Task
	err := s.changeAttached(r.PathValue("name"), func(sess *attached.Session, save attached.Save) (err error) {
		out, err = sess.SetSchedule(&t, save)
		return err
	})
	return out, err
}

func (s *Server) handleStopSchedule(r *http.Request) (any, error) {
	if err := s.changeAttached(r.PathValue("name"), (*attached.Session).StopSchedule); err != nil {
		return nil, err
	}
	return map[string]string{"project": r.PathValue("name")}, nil
}

func (s *Server) handleAddLater(r *http.Request) (any, error) {
	var req struct {
		Text string `json:"text"`
		At   int64  `json:"at"`
	}
	if err := decode(r, &req); err != nil {
		return nil, err
	}
	text, at := strings.TrimSpace(req.Text), time.UnixMilli(req.At)
	switch {
	case text == "":
		return nil, fail(http.StatusBadRequest, "the message is empty")
	case !at.After(time.Now()):
		return nil, fail(http.StatusBadRequest, "the send time has passed")
	}
	var out schedule.Later
	err := s.changeAttached(r.PathValue("name"), func(sess *attached.Session, save attached.Save) (err error) {
		out, err = sess.AddLater(text, at, save)
		return err
	})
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
		return nil, fail(http.StatusBadRequest, "%s is not a prompt sequence", snippet.Title)
	}
	var out schedule.Sequence
	err = s.changeAttached(r.PathValue("name"), func(sess *attached.Session, save attached.Save) (err error) {
		out, err = sess.AddSequence(snippet.Title, snippet.Prompts, save)
		return err
	})
	if err != nil {
		return nil, err
	}
	if _, err := s.useSnippet(snippet.ID); err != nil {
		slog.Warn("could not count a snippet's use", "err", err)
	}
	return out, nil
}

func (s *Server) handleWaiting(apply func(*attached.Session, string, attached.Save) error) func(r *http.Request) (any, error) {
	return func(r *http.Request) (any, error) {
		id := r.PathValue("id")
		err := s.changeAttached(r.PathValue("name"), func(sess *attached.Session, save attached.Save) error {
			return apply(sess, id, save)
		})
		if err != nil {
			return nil, err
		}
		return map[string]string{"id": id}, nil
	}
}
