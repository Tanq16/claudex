package schedule

type Sequence struct {
	ID         string   `json:"id"`
	Title      string   `json:"title"`
	Prompts    []string `json:"prompts"`
	Sent       int      `json:"sent"`
	Held       bool     `json:"held,omitzero"`
	Unfinished bool     `json:"unfinished,omitzero"`
	Request    []string `json:"request,omitempty"`
	Now        bool     `json:"now,omitzero"`
	Compact    bool     `json:"compact,omitzero"`
	Task       bool     `json:"task,omitzero"`
}

func (q Sequence) Done() bool {
	return q.Sent >= len(q.Prompts) && !q.Unfinished
}
