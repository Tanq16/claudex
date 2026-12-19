package schedule

import (
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"
)

const (
	DefaultMaxRuns   = 20
	DefaultThreshold = 60
	DefaultReset     = "/compact"
	maxRunsCap       = 1000
)

type Task struct {
	Prompt    string   `json:"prompt"`
	Every     int      `json:"every"`
	MaxRuns   int      `json:"maxRuns"`
	Threshold int      `json:"threshold"`
	Reset     []string `json:"reset"`
	Runs      int      `json:"runs"`
	Step      int      `json:"step,omitzero"`
	NextAt    int64    `json:"nextAt,omitzero"`
}

type FieldError struct {
	Field string
	Err   error
}

func (e *FieldError) Error() string { return e.Err.Error() }

func (e *FieldError) Unwrap() error { return e.Err }

func invalid(field string, err error) error {
	return &FieldError{Field: field, Err: err}
}

func (t *Task) Normalize() error {
	t.Prompt = strings.TrimSpace(t.Prompt)
	t.Reset = slices.DeleteFunc(t.Reset, func(s string) bool { return strings.TrimSpace(s) == "" })
	for i, s := range t.Reset {
		t.Reset[i] = strings.TrimSpace(s)
	}
	if len(t.Reset) == 0 {
		t.Reset = []string{DefaultReset}
	}
	if t.MaxRuns == 0 {
		t.MaxRuns = DefaultMaxRuns
	}
	if t.Threshold == 0 {
		t.Threshold = DefaultThreshold
	}
	switch {
	case t.Prompt == "":
		return invalid("prompt", errors.New("the prompt is empty"))
	case t.Every < 1:
		return invalid("every", errors.New("the interval must be at least 1 minute"))
	case t.MaxRuns < 1 || t.MaxRuns > maxRunsCap:
		return invalid("maxRuns", fmt.Errorf("the run cap must be between 1 and %d", maxRunsCap))
	case t.Threshold < 10 || t.Threshold > 95:
		return invalid("threshold", errors.New("the context threshold must be between 10% and 95%"))
	}
	return nil
}

func (t *Task) NextSend(now time.Time) time.Time {
	return now.Add(time.Duration(t.Every) * time.Minute)
}

func (t *Task) Clone() *Task {
	c := *t
	c.Reset = slices.Clone(t.Reset)
	return &c
}
