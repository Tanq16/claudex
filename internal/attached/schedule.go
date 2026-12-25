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
	ErrScheduleRunning = errors.New("stop the scheduled task first")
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

type Save func(task *schedule.Task, later []schedule.Later, sequences []schedule.Sequence) error

func (s *Session) SetSchedule(t *schedule.Task, save Save) (*schedule.Task, error) {
	s.mu.Lock()
	if s.r.snap.Schedule != nil {
		s.mu.Unlock()
		return nil, ErrScheduleRunning
	}
	if slices.ContainsFunc(s.r.snap.Sequences, func(q schedule.Sequence) bool { return !q.Compact }) {
		s.mu.Unlock()
		return nil, ErrSequencePending
	}
	next := t.Clone()
	next.Start(time.Now())
	if err := save(next, s.r.snap.Later, nil); err != nil {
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
	if err := save(nil, s.r.snap.Later, s.r.snap.Sequences); err != nil {
		s.mu.Unlock()
		return err
	}
	s.r.snap.Schedule = nil
	s.awaiting, s.trailing = false, false
	s.kickLocked()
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
	if s.r.snap.Schedule != nil {
		s.taskWaitLocked()
	}
}

func (s *Session) taskDue(now time.Time) {
	s.mu.Lock()
	t := s.r.snap.Schedule
	if t == nil || t.NextAt == 0 || t.NextAt > now.UnixMilli() {
		s.mu.Unlock()
		return
	}
	s.taskFireLocked()
	if s.r.snap.Schedule == t && t.NextAt != 0 {
		s.mu.Unlock()
		return
	}
	s.taskChangedLocked()
}

func (s *Session) turnEnded(line []byte) {
	var m struct {
		Subtype        string `json:"subtype"`
		IsError        bool   `json:"is_error"`
		Result         string `json:"result"`
		TerminalReason string `json:"terminal_reason"`
	}
	json.Unmarshal(line, &m, lenient)
	s.mu.Lock()
	s.ending--
	sent := s.awaiting || s.trailing
	s.awaiting, s.laterTurn, s.trailing = false, false, false
	if s.compact == nil && s.r.snap.Schedule == nil && len(s.r.snap.Later) == 0 && len(s.r.snap.Sequences) == 0 {
		s.mu.Unlock()
		return
	}
	s.r.snap.Settling = s.compact != nil && s.ending > 0
	clean := s.cut || (m.Subtype == "success" && !m.IsError && slices.Contains(cleanEndings, m.TerminalReason))
	compacted := s.compactingLocked() && s.r.snap.Sequences[0].Done()
	s.sequenceTurnEndedLocked(clean)
	s.compactLocked(clean, compacted)
	s.kickLocked()
	if s.r.snap.Schedule != nil {
		s.taskTurnEndedLocked(m.Result, m.TerminalReason, sent)
	}
	s.taskChangedLocked()
}

func (s *Session) idleLocked(open bool) {
	sent := s.trailing
	s.trailing = false
	if open {
		sent = sent || s.awaiting
		s.awaiting, s.laterTurn = false, false
		s.sequenceHoldLocked()
	}
	s.kickLocked()
	if s.r.snap.Schedule != nil && !s.awaiting {
		s.taskTurnEndedLocked("", "", sent)
	}
	s.background(s.host.persistLater)
}

func (s *Session) taskTurnEndedLocked(result, reason string, sent bool) {
	t := s.r.snap.Schedule
	switch {
	case slices.Contains(overflowReasons, reason) || strings.Contains(result, "Prompt is too long"):
		s.taskEndLocked("warning", "The context is full")
	case strings.Contains(result, agyOverflow):
		s.taskEndLocked("warning", "The prompt is larger than the model's context window")
	case strings.Contains(result, agyQuota):
		s.taskEndLocked("warning", "Antigravity is out of quota")
	case sent && s.r.agentsRunning():
		s.trailing = true
	case !sent:
		switch {
		case t.NextAt > time.Now().UnixMilli():
		case t.Hours != 0 && t.NextAt != 0:
			s.taskWaitLocked()
		default:
			s.taskFireLocked()
		}
	case t.Capped():
		s.taskEndLocked("info", capped(t))
	default:
		s.taskWaitLocked()
	}
}

func (s *Session) taskFireLocked() {
	t := s.r.snap.Schedule
	if t == nil || !s.readyLocked() || s.sequencingLocked() || s.r.agentsRunning() {
		return
	}
	t.NextAt = 0
	if t.Capped() {
		s.taskEndLocked("info", capped(t))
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

func (s *Session) taskWaitLocked() {
	t := s.r.snap.Schedule
	t.NextAt = t.NextSend(time.Now()).UnixMilli()
}

func (s *Session) taskEndLocked(level, why string) {
	s.r.snap.Schedule, s.awaiting, s.trailing = nil, false, false
	s.noticeLocked(level, "Scheduled task ended: "+why)
}

func (s *Session) noticeLocked(level, msg string) {
	s.acpEmitLocked("system/informational", map[string]any{"type": "system", "subtype": "informational", "level": level, "content": msg})
}
