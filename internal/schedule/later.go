package schedule

type Later struct {
	ID      string   `json:"id"`
	Text    string   `json:"text,omitempty"`
	Title   string   `json:"title,omitempty"`
	Prompts []string `json:"prompts,omitempty"`
	At      int64    `json:"at"`
	Held    bool     `json:"held,omitzero"`
	Now     bool     `json:"now,omitzero"`
}
