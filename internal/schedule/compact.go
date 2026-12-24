package schedule

import (
	"errors"
	"strings"
)

type Compact struct {
	Threshold int    `json:"threshold"`
	Command   string `json:"command,omitempty"`
	Snippet   string `json:"snippet,omitempty"`
	Off       bool   `json:"off,omitzero"`
}

func (c *Compact) Normalize() error {
	c.Command = strings.TrimSpace(c.Command)
	switch {
	case c.Command != "" && c.Snippet != "":
		return invalid("command", errors.New("set either a command or a snippet, not both"))
	case c.Command == "" && c.Snippet == "":
		c.Command = DefaultReset
	}
	if c.Threshold == 0 {
		c.Threshold = DefaultThreshold
	}
	return checkThreshold(c.Threshold)
}
