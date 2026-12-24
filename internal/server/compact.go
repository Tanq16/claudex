package server

import (
	"log/slog"
	"net/http"

	"github.com/tanq16/claudex/internal/attached"
	"github.com/tanq16/claudex/internal/paths"
	"github.com/tanq16/claudex/internal/schedule"
	"github.com/tanq16/claudex/internal/snippets"
)

func (s *Server) compaction(c *schedule.Compact) *attached.Compaction {
	if c == nil {
		return nil
	}
	return &attached.Compaction{Threshold: c.Threshold, Prompts: func() []string {
		if c.Snippet == "" {
			return []string{schedule.DefaultReset}
		}
		list, err := snippets.Load(paths.SnippetsFile(s.config))
		if err != nil {
			slog.Warn("could not load the auto-compaction snippet", "err", err)
		}
		i, err := snippetIndex(list, c.Snippet)
		switch {
		case err != nil:
			return []string{schedule.DefaultReset}
		case len(list[i].Prompts) > 0:
			return list[i].Prompts
		}
		return []string{list[i].Text}
	}}
}

func (s *Server) storeCompact(name string, c *schedule.Compact) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	st, err := s.loadState()
	if err != nil {
		return err
	}
	dir, p, err := s.project(st, name)
	if err != nil {
		return err
	}
	p.Compact = c
	st.Projects[dir] = p
	if err := s.saveState(st); err != nil {
		return err
	}
	if sess, err := s.host.Session(name); err == nil {
		sess.SetCompaction(s.compaction(c))
	}
	return nil
}

func (s *Server) handleSetCompact(r *http.Request) (any, error) {
	var c schedule.Compact
	if err := decode(r, &c); err != nil {
		return nil, err
	}
	if err := c.Normalize(); err != nil {
		return nil, invalidTask(err)
	}
	if c.Snippet != "" {
		if _, err := s.snippet(c.Snippet); err != nil {
			return nil, failField(http.StatusBadRequest, "snippet", "%v", err)
		}
	}
	return c, s.storeCompact(r.PathValue("name"), &c)
}

func (s *Server) handleStopCompact(r *http.Request) (any, error) {
	name := r.PathValue("name")
	return map[string]string{"project": name}, s.storeCompact(name, nil)
}
