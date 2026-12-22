package schedule

type Sequence struct {
	ID      string   `json:"id"`
	Title   string   `json:"title"`
	Prompts []string `json:"prompts"`
	Sent    int      `json:"sent"`
	Held    bool     `json:"held,omitzero"`
}

func (q Sequence) Done() bool {
	return q.Sent >= len(q.Prompts)
}
