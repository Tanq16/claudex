package attached

import (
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

const failedRunWait = time.Minute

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
	next := t.Clone()
	next.Start(time.Now())
	if err := save(next, s.r.snap.Later, s.r.snap.Sequences); err != nil {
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
	s.taskClearLocked()
	s.kickLocked()
	s.taskChangedLocked()
	return nil
}

func (s *Session) taskClearLocked() {
	s.r.snap.Schedule, s.runOpen, s.runFailed = nil, false, false
	s.r.snap.Sequences = slices.DeleteFunc(slices.Clone(s.r.snap.Sequences), func(q schedule.Sequence) bool { return q.Task })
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
	s.sending = false
	clean := m.Subtype == "success" && !m.IsError && slices.Contains(cleanEndings, m.TerminalReason)
	if clean && !s.unfinished && !s.compactingNowLocked() && !s.r.agentsRunning() {
		s.answered = true
	}
	if s.compact == nil && !s.cut.open && !s.unfinished && s.r.snap.Schedule == nil && len(s.r.snap.Later) == 0 && len(s.r.snap.Sequences) == 0 {
		s.mu.Unlock()
		return
	}
	switch {
	case s.cut.open:
		s.cutTurnEndedLocked(clean)
	case clean:
		s.compactTurnEndedLocked(s.stepDoneLocked())
	default:
		s.holdLocked(true)
	}
	s.kickLocked()
	if s.r.snap.Schedule != nil {
		s.taskTurnEndedLocked(m.Result, m.TerminalReason)
	}
	s.taskChangedLocked()
}

func (s *Session) idleLocked(open bool) {
	switch {
	case s.cut.open:
		s.cutTurnEndedLocked(false)
	case open:
		s.sending = false
		s.holdLocked(true)
	}
	s.kickLocked()
	if s.r.snap.Schedule != nil {
		s.taskTurnEndedLocked("", "")
	}
	s.background(s.host.persistLater)
}

func (s *Session) taskTurnEndedLocked(result, reason string) {
	t := s.r.snap.Schedule
	switch {
	case slices.Contains(overflowReasons, reason) || strings.Contains(result, "Prompt is too long"):
		s.taskEndLocked("warning", "The context is full")
		return
	case strings.Contains(result, agyOverflow):
		s.taskEndLocked("warning", "The prompt is larger than the model's context window")
		return
	case strings.Contains(result, agyQuota):
		s.taskEndLocked("warning", "Antigravity is out of quota")
		return
	}
	if s.runOpen {
		if s.cut.open || s.unfinished || s.sending || s.r.snap.Turn || s.r.agentsRunning() || slices.ContainsFunc(s.r.snap.Sequences, func(q schedule.Sequence) bool { return q.Task }) {
			return
		}
		failed := s.runFailed
		s.runOpen, s.runFailed = false, false
		if t.Capped() {
			s.taskEndLocked("info", capped(t))
			return
		}
		s.taskWaitLocked()
		if failed && t.Hours == 0 && t.Every == 0 {
			t.NextAt = time.Now().Add(failedRunWait).UnixMilli()
		}
	}
	switch {
	case t.NextAt > time.Now().UnixMilli():
	case t.Hours != 0 && t.NextAt != 0:
		s.taskWaitLocked()
	default:
		s.taskFireLocked()
	}
}

func (s *Session) taskFireLocked() {
	t := s.r.snap.Schedule
	if t == nil || s.runOpen || s.unfinished || !s.readyLocked() || s.sequencingLocked() || s.r.agentsRunning() {
		return
	}
	t.NextAt = 0
	if t.Capped() {
		s.taskEndLocked("info", capped(t))
		return
	}
	t.Runs++
	s.runOpen, s.runFailed = true, false
	q := newSequence(t.Title, t.Steps())
	q.Task = true
	s.r.snap.Sequences = slices.Insert(slices.Clone(s.r.snap.Sequences), 0, q)
	s.answered = true
	s.sequenceKickLocked()
}

func (s *Session) taskWaitLocked() {
	t := s.r.snap.Schedule
	t.NextAt = t.NextSend(time.Now()).UnixMilli()
}

func (s *Session) taskEndLocked(level, why string) {
	s.taskClearLocked()
	s.noticeLocked(level, "Scheduled task ended: "+why)
}

func (s *Session) noticeLocked(level, msg string) {
	s.acpEmitLocked("system/informational", map[string]any{"type": "system", "subtype": "informational", "level": level, "content": msg})
}
