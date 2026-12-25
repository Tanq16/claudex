package schedule

type Sequence struct {
	ID      string   `json:"id"`
	Title   string   `json:"title"`
	Prompts []string `json:"prompts"`
	Sent    int      `json:"sent"`
	Held    bool     `json:"held,omitzero"`
	Now     bool     `json:"now,omitzero"`
	Compact bool     `json:"compact,omitzero"`
}

func (q Sequence) Done() bool {
	return q.Sent >= len(q.Prompts)
}
