package attached

import (
	"context"
	"encoding/json/v2"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/tanq16/claudex/internal/schedule"
)

var (
	ErrNoSchedule      = errors.New("the session has no scheduled task")
	ErrScheduleRunning = errors.New("stop the scheduled task before starting another")
)

var overflowReasons = []string{"blocking_limit", "prompt_too_long"}

func cloneTask(t *schedule.Task) *schedule.Task {
	if t == nil {
		return nil
	}
	return t.Clone()
}

func capped(t *schedule.Task) string {
	return fmt.Sprintf("It reached its cap of %d runs", t.MaxRuns)
}

func restored(t *schedule.Task) *schedule.Task {
	c := t.Clone()
	if c.Normalize() != nil {
		return nil
	}
	c.NextAt = 0
	return c
}

type Save func(task *schedule.Task, later []schedule.Later) error

func (s *Session) SetSchedule(t *schedule.Task, save Save) (*schedule.Task, error) {
	s.mu.Lock()
	if s.r.snap.Schedule != nil {
		s.mu.Unlock()
		return nil, ErrScheduleRunning
	}
	next := t.Clone()
	next.Runs, next.Step, next.NextAt = 0, 0, 0
	if err := save(next, s.r.snap.Later); err != nil {
		s.mu.Unlock()
		return nil, err
	}
	s.r.snap.Schedule = next
	s.taskFireLocked()
	out := next.Clone()
	s.taskChangedLocked()
	return out, nil
}

func (s *Session) StopSchedule(save Save) error {
	s.mu.Lock()
	if s.r.snap.Schedule == nil {
		s.mu.Unlock()
		return ErrNoSchedule
	}
	if err := save(nil, s.r.snap.Later); err != nil {
		s.mu.Unlock()
		return err
	}
	s.r.snap.Schedule = nil
	s.stopTaskTimerLocked()
	s.awaiting = false
	s.taskChangedLocked()
	return nil
}

func (s *Session) taskChangedLocked() {
	s.changedLocked()
	s.mu.Unlock()
	s.host.notify()
	s.host.persistLater()
}

func (s *Session) taskResumeLocked() {
	if t := s.r.snap.Schedule; t != nil {
		s.taskWaitLocked(t.NextSend(time.Now()))
	}
}

func (s *Session) turnEnded(line []byte) {
	var m struct {
		Result         string `json:"result"`
		TerminalReason string `json:"terminal_reason"`
	}
	json.Unmarshal(line, &m, lenient)
	s.mu.Lock()
	sent := s.awaiting
	s.awaiting, s.laterTurn = false, false
	if s.r.snap.Schedule == nil && len(s.r.snap.Later) == 0 {
		s.mu.Unlock()
		return
	}
	s.laterKickLocked()
	if s.r.snap.Schedule != nil {
		s.taskTurnEndedLocked(m.Result, m.TerminalReason, sent)
	}
	s.taskChangedLocked()
}

func (s *Session) taskTurnEndedLocked(result, reason string, sent bool) {
	t := s.r.snap.Schedule
	switch {
	case slices.Contains(overflowReasons, reason) || strings.Contains(result, "Prompt is too long"):
		s.taskEndLocked("warning", "The context filled up before a reset could run")
	case strings.Contains(result, agyOverflow):
		s.taskEndLocked("warning", "The prompt is larger than the model's context window")
	case strings.Contains(result, agyQuota):
		s.taskEndLocked("warning", "Antigravity is out of quota")
	case !sent:
		if t.NextAt <= time.Now().UnixMilli() {
			s.taskFireLocked()
		}
	case t.Step > 0:
		t.Step++
		s.taskFireLocked()
	case t.Runs >= t.MaxRuns:
		s.taskEndLocked("info", capped(t))
	default:
		s.taskWaitLocked(t.NextSend(time.Now()))
	}
}

func (s *Session) taskFireLocked() {
	t := s.r.snap.Schedule
	if t == nil || !s.running() || s.awaiting || s.laterTurn || s.r.snap.Turn {
		return
	}
	t.NextAt = 0
	switch {
	case t.Step > len(t.Reset):
		t.Step = 0
	case t.Step > 0:
		s.taskSendLocked(t.Reset[t.Step-1])
		return
	case t.Runs >= t.MaxRuns:
		s.taskEndLocked("info", capped(t))
		return
	case s.r.snap.Context != nil && s.r.snap.Context.Percentage >= float64(t.Threshold):
		t.Step = 1
		s.taskSendLocked(t.Reset[0])
		return
	}
	t.Runs++
	s.taskSendLocked(t.Prompt)
}

func (s *Session) taskSendLocked(text string) {
	s.awaiting = true
	s.background(func() {
		ctx, cancel := context.WithTimeout(context.Background(), contextTimeout)
		defer cancel()
		_, err := s.Prompt(ctx, text, nil)
		if err == nil || errors.Is(err, ErrNotRunning) {
			return
		}
		s.mu.Lock()
		s.awaiting = false
		if s.r.snap.Schedule != nil {
			s.taskEndLocked("warning", "Sending the prompt failed: "+err.Error())
		}
		s.taskChangedLocked()
	})
}

func (s *Session) taskWaitLocked(at time.Time) {
	t := s.r.snap.Schedule
	s.stopTaskTimerLocked()
	t.NextAt = at.UnixMilli()
	gen := s.taskGen
	s.taskTimer = time.AfterFunc(time.Until(at), func() {
		defer s.host.recovered(s.name)
		s.mu.Lock()
		if gen == s.taskGen {
			s.taskFireLocked()
		}
		s.taskChangedLocked()
	})
}

func (s *Session) stopTaskTimerLocked() {
	s.taskGen++
	if s.taskTimer != nil {
		s.taskTimer.Stop()
		s.taskTimer = nil
	}
}

func (s *Session) taskEndLocked(level, why string) {
	s.stopTaskTimerLocked()
	s.r.snap.Schedule, s.awaiting = nil, false
	s.noticeLocked(level, "Scheduled task ended: "+why)
}

func (s *Session) noticeLocked(level, msg string) {
	s.acpEmitLocked("system/informational", map[string]any{"type": "system", "subtype": "informational", "level": level, "content": msg})
}
