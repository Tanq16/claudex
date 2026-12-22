package snippets

import (
	"cmp"
	"slices"

	"github.com/tanq16/claudex/internal/fsutil"
)

type Snippet struct {
	ID        string   `json:"id"`
	Title     string   `json:"title"`
	Text      string   `json:"text,omitempty"`
	Prompts   []string `json:"prompts,omitempty"`
	Uses      int      `json:"uses"`
	UsedAt    int64    `json:"usedAt,omitzero"`
	CreatedAt int64    `json:"createdAt"`
}

func Load(path string) ([]Snippet, error) {
	list := []Snippet{}
	if err := fsutil.ReadJSON(path, &list); err != nil {
		return nil, err
	}
	return list, nil
}

func Save(path string, list []Snippet) error {
	return fsutil.WriteJSON(path, list)
}

func Sort(list []Snippet) {
	slices.SortStableFunc(list, func(a, b Snippet) int {
		return cmp.Or(cmp.Compare(b.Uses, a.Uses), cmp.Compare(b.UsedAt, a.UsedAt), cmp.Compare(b.CreatedAt, a.CreatedAt))
	})
}
