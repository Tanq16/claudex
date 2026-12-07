package server

import (
	"net/http"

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
