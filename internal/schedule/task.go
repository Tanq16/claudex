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
	maxHours         = 168
)

type Task struct {
	Prompt    string   `json:"prompt"`
	Every     int      `json:"every,omitzero"`
	Hours     int      `json:"hours,omitzero"`
	MaxRuns   int      `json:"maxRuns,omitzero"`
	Threshold int      `json:"threshold"`
	Reset     []string `json:"reset"`
	Runs      int      `json:"runs"`
	Step      int      `json:"step,omitzero"`
	NextAt    int64    `json:"nextAt,omitzero"`
	Anchor    int64    `json:"anchor,omitzero"`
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
	if t.Hours != 0 {
		t.MaxRuns = 0
	} else if t.MaxRuns == 0 {
		t.MaxRuns = DefaultMaxRuns
	}
	if t.Threshold == 0 {
		t.Threshold = DefaultThreshold
	}
	switch {
	case t.Prompt == "":
		return invalid("prompt", errors.New("the prompt is empty"))
	case t.Hours != 0 && t.Every != 0:
		return invalid("hours", errors.New("set either an interval in minutes or a cadence in hours, not both"))
	case t.Hours != 0 && (t.Hours < 1 || t.Hours > maxHours):
		return invalid("hours", fmt.Errorf("the cadence must be between 1 and %d hours", maxHours))
	case t.Hours == 0 && t.Every < 1:
		return invalid("every", errors.New("the interval must be at least 1 minute"))
	case t.Hours == 0 && (t.MaxRuns < 1 || t.MaxRuns > maxRunsCap):
		return invalid("maxRuns", fmt.Errorf("the run cap must be between 1 and %d", maxRunsCap))
	}
	return checkThreshold(t.Threshold)
}

func checkThreshold(n int) error {
	if n < 10 || n > 95 {
		return invalid("threshold", errors.New("the context threshold must be between 10% and 95%"))
	}
	return nil
}

func (t *Task) Start(now time.Time) {
	t.Runs, t.Step, t.NextAt, t.Anchor = 0, 0, 0, 0
	if t.Hours != 0 {
		t.Anchor = time.Date(now.Year(), now.Month(), now.Day(), now.Hour(), 0, 0, 0, now.Location()).UnixMilli()
	}
}

func (t *Task) Capped() bool {
	return t.Hours == 0 && t.Runs >= t.MaxRuns
}

func (t *Task) NextSend(now time.Time) time.Time {
	if t.Hours == 0 {
		return now.Add(time.Duration(t.Every) * time.Minute)
	}
	a := time.UnixMilli(t.Anchor)
	step := time.Duration(t.Hours) * time.Hour
	for k := max(int(now.Sub(a)/step)-1, 0); ; k++ {
		at := time.Date(a.Year(), a.Month(), a.Day(), a.Hour()+k*t.Hours, 0, 0, 0, a.Location())
		if at.After(now) {
			return at
		}
	}
}

func (t *Task) Clone() *Task {
	c := *t
	c.Reset = slices.Clone(t.Reset)
	return &c
}
