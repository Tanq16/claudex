package schedule

import (
	"errors"
	"fmt"
	"strings"
	"time"
)

const (
	maxRunsCap = 1000
	maxHours   = 168
)

type Task struct {
	Prompt  string   `json:"prompt,omitempty"`
	Title   string   `json:"title,omitempty"`
	Prompts []string `json:"prompts,omitempty"`
	Every   int      `json:"every,omitzero"`
	Hours   int      `json:"hours,omitzero"`
	MaxRuns int      `json:"maxRuns,omitzero"`
	Runs    int      `json:"runs"`
	NextAt  int64    `json:"nextAt,omitzero"`
	Anchor  int64    `json:"anchor,omitzero"`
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
	switch {
	case t.Prompt == "" && len(t.Prompts) == 0:
		return invalid("prompt", errors.New("the prompt is empty"))
	case t.Hours != 0 && t.Every != 0:
		return invalid("hours", errors.New("set either an interval in minutes or a cadence in hours, not both"))
	case t.Hours != 0 && (t.Hours < 1 || t.Hours > maxHours):
		return invalid("hours", fmt.Errorf("the cadence must be between 1 and %d hours", maxHours))
	case t.Every < 0:
		return invalid("every", errors.New("the interval cannot be negative"))
	case t.MaxRuns < 0 || t.MaxRuns > maxRunsCap:
		return invalid("maxRuns", fmt.Errorf("the run cap must be between 0 and %d", maxRunsCap))
	}
	return nil
}

func (t *Task) Start(now time.Time) {
	t.Runs, t.NextAt, t.Anchor = 0, 0, 0
	if t.Hours != 0 {
		t.Anchor = time.Date(now.Year(), now.Month(), now.Day(), now.Hour(), 0, 0, 0, now.Location()).UnixMilli()
	}
}

func (t *Task) Steps() []string {
	if len(t.Prompts) > 0 {
		return t.Prompts
	}
	return []string{t.Prompt}
}

func (t *Task) Capped() bool {
	return t.MaxRuns > 0 && t.Runs >= t.MaxRuns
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
	return &c
}
