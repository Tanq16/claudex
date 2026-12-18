package schedule

import (
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"
)

const (
	PatternGoal     = "goal"
	PatternInterval = "interval"
	PatternCron     = "cron"

	EndMarker = "TASK ENDED"

	DefaultMaxRuns   = 20
	DefaultThreshold = 60
	DefaultReset     = "/compact"
	maxRunsCap       = 1000
)

type Task struct {
	Pattern   string   `json:"pattern"`
	Prompt    string   `json:"prompt"`
	Every     int      `json:"every,omitzero"`
	Cron      string   `json:"cron,omitzero"`
	MaxRuns   int      `json:"maxRuns"`
	Threshold int      `json:"threshold"`
	Reset     []string `json:"reset"`
	Runs      int      `json:"runs"`
	Paused    bool     `json:"paused"`
	Reason    string   `json:"reason,omitzero"`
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
	t.Cron = strings.Join(strings.Fields(t.Cron), " ")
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
	case t.MaxRuns < 1 || t.MaxRuns > maxRunsCap:
		return invalid("maxRuns", fmt.Errorf("the run cap must be between 1 and %d", maxRunsCap))
	case t.Threshold < 10 || t.Threshold > 95:
		return invalid("threshold", errors.New("the context threshold must be between 10% and 95%"))
	}
	switch t.Pattern {
	case PatternGoal:
		t.Every, t.Cron = 0, ""
	case PatternInterval:
		if t.Every < 1 {
			return invalid("every", errors.New("the interval must be at least 1 minute"))
		}
		t.Cron = ""
	case PatternCron:
		if _, err := ParseCron(t.Cron); err != nil {
			return invalid("cron", fmt.Errorf("the cron expression is not valid: %w", err))
		}
		t.Every = 0
	default:
		return fmt.Errorf("%q is not a schedule pattern", t.Pattern)
	}
	return nil
}

func (t *Task) SameWork(o *Task) bool {
	return t.Pattern == o.Pattern && t.Prompt == o.Prompt && t.Every == o.Every && t.Cron == o.Cron
}

func (t *Task) Message() string {
	if t.Pattern != PatternGoal {
		return t.Prompt
	}
	return "Goal: " + t.Prompt + "\nIf the goal is met, reply with exactly " + EndMarker + " and nothing else. Otherwise keep working toward it."
}

func (t *Task) NextSend(now time.Time) time.Time {
	switch t.Pattern {
	case PatternInterval:
		return now.Add(time.Duration(t.Every) * time.Minute)
	case PatternCron:
		c, err := ParseCron(t.Cron)
		if err != nil {
			return time.Time{}
		}
		return c.Next(now)
	}
	return now
}

func (t *Task) Clone() *Task {
	c := *t
	c.Reset = slices.Clone(t.Reset)
	return &c
}
