package schedule

type Later struct {
	ID   string `json:"id"`
	Text string `json:"text"`
	At   int64  `json:"at"`
	Held bool   `json:"held,omitzero"`
	Now  bool   `json:"now,omitzero"`
}
