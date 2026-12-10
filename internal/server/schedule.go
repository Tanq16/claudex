package server

import (
	"net/http"
	"strings"
	"time"

	"github.com/tanq16/claudex/internal/attached"
	"github.com/tanq16/claudex/internal/schedule"
)

func (s *Server) handleSetSchedule(r *http.Request) (any, error) {
	var t schedule.Task
	if err := decode(r, &t); err != nil {
		return nil, err
	}
	if err := t.Normalize(); err != nil {
		return nil, fail(http.StatusBadRequest, "%v", err)
	}
	sess, err := s.attachedSession(r.PathValue("name"))
	if err != nil {
		return nil, err
	}
	return sess.SetSchedule(&t)
}

func (s *Server) handleSchedule(apply func(*attached.Session) error) func(r *http.Request) (any, error) {
	return func(r *http.Request) (any, error) {
		sess, err := s.attachedSession(r.PathValue("name"))
		if err != nil {
			return nil, err
		}
		if err := apply(sess); err != nil {
			return nil, err
		}
		return map[string]string{"project": r.PathValue("name")}, nil
	}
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
	sess, err := s.attachedSession(r.PathValue("name"))
	if err != nil {
		return nil, err
	}
	return sess.AddLater(text, at), nil
}

func (s *Server) handleLater(apply func(*attached.Session, string) error) func(r *http.Request) (any, error) {
	return func(r *http.Request) (any, error) {
		sess, err := s.attachedSession(r.PathValue("name"))
		if err != nil {
			return nil, err
		}
		if err := apply(sess, r.PathValue("id")); err != nil {
			return nil, err
		}
		return map[string]string{"id": r.PathValue("id")}, nil
	}
}
