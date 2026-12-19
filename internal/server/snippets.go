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
		return -1, fail(http.StatusNotFound, "no snippet with id %s", id)
	}
	return i, nil
}

func decodeSnippet(r *http.Request) (title, text string, err error) {
	var req struct {
		Title string `json:"title"`
		Text  string `json:"text"`
	}
	if err := decode(r, &req); err != nil {
		return "", "", err
	}
	title, text = strings.TrimSpace(req.Title), strings.TrimSpace(req.Text)
	if title == "" {
		return "", "", failField(http.StatusBadRequest, "title", "name the snippet")
	}
	if text == "" {
		return "", "", failField(http.StatusBadRequest, "text", "write the snippet's text")
	}
	return title, text, nil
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
	title, text, err := decodeSnippet(r)
	if err != nil {
		return nil, err
	}
	return s.changeSnippets(func(list []snippets.Snippet) ([]snippets.Snippet, error) {
		return append(list, snippets.Snippet{ID: uuid.New().String(), Title: title, Text: text, CreatedAt: time.Now().UnixMilli()}), nil
	})
}

func (s *Server) handleUpdateSnippet(r *http.Request) (any, error) {
	title, text, err := decodeSnippet(r)
	if err != nil {
		return nil, err
	}
	return s.changeSnippets(func(list []snippets.Snippet) ([]snippets.Snippet, error) {
		i, err := snippetIndex(list, r.PathValue("id"))
		if err != nil {
			return nil, err
		}
		list[i].Title, list[i].Text = title, text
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
	return s.changeSnippets(func(list []snippets.Snippet) ([]snippets.Snippet, error) {
		i, err := snippetIndex(list, r.PathValue("id"))
		if err != nil {
			return nil, err
		}
		list[i].Uses++
		list[i].UsedAt = time.Now().UnixMilli()
		return list, nil
	})
}
