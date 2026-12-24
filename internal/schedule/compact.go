package schedule

type Compact struct {
	Threshold int    `json:"threshold"`
	Snippet   string `json:"snippet,omitempty"`
}

func (c *Compact) Normalize() error {
	if c.Threshold == 0 {
		c.Threshold = DefaultThreshold
	}
	return checkThreshold(c.Threshold)
}
