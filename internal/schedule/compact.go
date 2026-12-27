package schedule

import (
	"cmp"
	"errors"
	"strings"
)

const (
	DefaultThreshold = 60
	DefaultCommand   = "/compact"
	defaultGap       = 10
	minThreshold     = 10
	minGap           = 5
	maxGap           = 40
	maxStopAt        = 85
)

type Compact struct {
	Threshold int    `json:"threshold"`
	StopAt    int    `json:"stopAt,omitzero"`
	Command   string `json:"command,omitempty"`
	Snippet   string `json:"snippet,omitempty"`
	Off       bool   `json:"off,omitzero"`
}

func (c *Compact) Normalize() error {
	c.Command = strings.TrimSpace(c.Command)
	switch {
	case c.Command != "" && c.Snippet != "":
		return invalid("command", errors.New("set either a command or a saved prompt, not both"))
	case c.Command == "" && c.Snippet == "":
		c.Command = DefaultCommand
	}
	c.Threshold = cmp.Or(c.Threshold, DefaultThreshold)
	c.StopAt = cmp.Or(c.StopAt, min(c.Threshold+defaultGap, maxStopAt))
	switch gap := c.StopAt - c.Threshold; {
	case c.Threshold < minThreshold:
		return invalid("limits", errors.New("the lower limit must be at least 10%"))
	case c.StopAt > maxStopAt:
		return invalid("limits", errors.New("the upper limit must be at most 85%"))
	case gap < minGap || gap > maxGap:
		return invalid("limits", errors.New("the upper limit must be 5 to 40 points above the lower one"))
	}
	return nil
}

func (c *Compact) Filled() *Compact {
	if c == nil {
		return nil
	}
	f := *c
	f.Threshold = min(max(f.Threshold, minThreshold), maxStopAt-minGap)
	f.StopAt = min(cmp.Or(f.StopAt, f.Threshold+defaultGap), maxStopAt)
	return &f
}
