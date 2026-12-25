package schedule

import (
	"cmp"
	"errors"
	"strings"
)

const (
	DefaultThreshold = 60
	DefaultBuffer    = 10
	DefaultCommand   = "/compact"
	maxBuffer        = 50
	maxContext       = 95
)

type Compact struct {
	Threshold int    `json:"threshold"`
	Buffer    int    `json:"buffer,omitzero"`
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
		c.Command = DefaultCommand
	}
	c.Threshold = cmp.Or(c.Threshold, DefaultThreshold)
	c.Buffer = cmp.Or(c.Buffer, DefaultBuffer)
	switch {
	case c.Threshold < 10 || c.Threshold > maxContext:
		return invalid("threshold", errors.New("the context limit must be between 10% and 95%"))
	case c.Buffer < 1 || c.Buffer > maxBuffer:
		return invalid("buffer", errors.New("the buffer must be between 1% and 50%"))
	}
	return nil
}

func (c *Compact) StopAt() int {
	return min(c.Threshold+cmp.Or(c.Buffer, DefaultBuffer), maxContext)
}
