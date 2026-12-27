package server

import (
	"net/http"
	"slices"
	"strings"
	"time"
	"uuid"

	"github.com/tanq16/claudex/internal/paths"
	"github.com/tanq16/claudex/internal/snippets"
)

func (s *Server) changeSnippets(change func([]snippets.Snippet) ([]snippets.Snippet, error)) ([]snippets.Snippet, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	path := paths.SnippetsFile(s.config)
	list, err := snippets.Load(path)
	if err != nil {
		return nil, err
	}
	if list, err = change(list); err != nil {
		return nil, err
	}
	if err := snippets.Save(path, list); err != nil {
		return nil, err
	}
	snippets.Sort(list)
	return list, nil
}

func snippetIndex(list []snippets.Snippet, id string) (int, error) {
	i := slices.IndexFunc(list, func(x snippets.Snippet) bool { return x.ID == id })
	if i < 0 {
		return -1, fail(http.StatusNotFound, "no saved prompt or playbook with id %s", id)
	}
	return i, nil
}

func (s *Server) snippet(id string) (snippets.Snippet, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	list, err := snippets.Load(paths.SnippetsFile(s.config))
	if err != nil {
		return snippets.Snippet{}, err
	}
	i, err := snippetIndex(list, id)
	if err != nil {
		return snippets.Snippet{}, err
	}
	return list[i], nil
}

func decodeSnippet(r *http.Request) (snippets.Snippet, error) {
	var req struct {
		Title   string   `json:"title"`
		Text    string   `json:"text"`
		Prompts []string `json:"prompts"`
	}
	if err := decode(r, &req); err != nil {
		return snippets.Snippet{}, err
	}
	out := snippets.Snippet{Title: strings.TrimSpace(req.Title), Text: strings.TrimSpace(req.Text)}
	for _, p := range req.Prompts {
		if p = strings.TrimSpace(p); p != "" {
			out.Prompts = append(out.Prompts, p)
		}
	}
	switch {
	case out.Title == "":
		return snippets.Snippet{}, failField(http.StatusBadRequest, "title", "a title is required")
	case req.Prompts != nil && len(out.Prompts) == 0:
		return snippets.Snippet{}, failField(http.StatusBadRequest, "prompts", "write at least one prompt")
	case len(out.Prompts) > 0 && out.Text != "":
		return snippets.Snippet{}, failField(http.StatusBadRequest, "text", "send either text or a list of prompts, not both")
	case len(out.Prompts) == 0 && out.Text == "":
		return snippets.Snippet{}, failField(http.StatusBadRequest, "text", "write the prompt")
	}
	return out, nil
}

func (s *Server) handleSnippets(r *http.Request) (any, error) {
	s.mu.Lock()
	list, err := snippets.Load(paths.SnippetsFile(s.config))
	s.mu.Unlock()
	if err != nil {
		return nil, err
	}
	snippets.Sort(list)
	return list, nil
}

func (s *Server) handleAddSnippet(r *http.Request) (any, error) {
	next, err := decodeSnippet(r)
	if err != nil {
		return nil, err
	}
	next.ID, next.CreatedAt = uuid.New().String(), time.Now().UnixMilli()
	return s.changeSnippets(func(list []snippets.Snippet) ([]snippets.Snippet, error) {
		return append(list, next), nil
	})
}

func (s *Server) handleUpdateSnippet(r *http.Request) (any, error) {
	next, err := decodeSnippet(r)
	if err != nil {
		return nil, err
	}
	return s.changeSnippets(func(list []snippets.Snippet) ([]snippets.Snippet, error) {
		i, err := snippetIndex(list, r.PathValue("id"))
		if err != nil {
			return nil, err
		}
		list[i].Title, list[i].Text, list[i].Prompts = next.Title, next.Text, next.Prompts
		return list, nil
	})
}

func (s *Server) handleDeleteSnippet(r *http.Request) (any, error) {
	return s.changeSnippets(func(list []snippets.Snippet) ([]snippets.Snippet, error) {
		i, err := snippetIndex(list, r.PathValue("id"))
		if err != nil {
			return nil, err
		}
		return slices.Delete(list, i, i+1), nil
	})
}

func (s *Server) handleUseSnippet(r *http.Request) (any, error) {
	return s.useSnippet(r.PathValue("id"))
}

func (s *Server) useSnippet(id string) ([]snippets.Snippet, error) {
	return s.changeSnippets(func(list []snippets.Snippet) ([]snippets.Snippet, error) {
		i, err := snippetIndex(list, id)
		if err != nil {
			return nil, err
		}
		list[i].Uses++
		list[i].UsedAt = time.Now().UnixMilli()
		return list, nil
	})
}
