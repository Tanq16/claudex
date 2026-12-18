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
	ErrScheduleRunning = errors.New("pause the scheduled task before editing it")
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
	if !c.Paused {
		c.Paused, c.Reason = true, "The session restarted"
	}
	c.NextAt = 0
	return c
}

type Save func(task *schedule.Task, later []schedule.Later) error

func (s *Session) SetSchedule(t *schedule.Task, save Save) (*schedule.Task, error) {
	s.mu.Lock()
	cur := s.r.snap.Schedule
	if cur != nil && !cur.Paused {
		s.mu.Unlock()
		return nil, ErrScheduleRunning
	}
	next := t.Clone()
	next.Runs, next.Paused, next.Reason, next.Step, next.NextAt = 0, false, "", 0, 0
	if cur != nil {
		next.Paused, next.Reason = true, cur.Reason
		if cur.SameWork(next) {
			next.Runs, next.NextAt = cur.Runs, cur.NextAt
			if cur.Step <= len(next.Reset)+1 {
				next.Step = cur.Step
			}
		}
	}
	if err := save(next, s.r.snap.Later); err != nil {
		s.mu.Unlock()
		return nil, err
	}
	s.r.snap.Schedule = next
	if !next.Paused {
		s.taskResumeLocked()
	}
	out := next.Clone()
	s.taskChangedLocked()
	return out, nil
}

func (s *Session) PauseSchedule(save Save) error {
	return s.taskEdit(save, func(t *schedule.Task) *schedule.Task {
		if !t.Paused {
			t.Paused, t.Reason = true, ""
		}
		return t
	}, s.stopTaskTimerLocked)
}

func (s *Session) ResumeSchedule(save Save) error {
	return s.taskEdit(save, func(t *schedule.Task) *schedule.Task {
		if t.Paused {
			t.Paused, t.Reason = false, ""
		}
		return t
	}, s.taskResumeLocked)
}

func (s *Session) StopSchedule(save Save) error {
	return s.taskEdit(save, func(*schedule.Task) *schedule.Task {
		return nil
	}, func() {
		s.stopTaskTimerLocked()
		s.awaiting = false
	})
}

func (s *Session) taskEdit(save Save, stage func(t *schedule.Task) *schedule.Task, after func()) error {
	s.mu.Lock()
	cur := s.r.snap.Schedule
	if cur == nil {
		s.mu.Unlock()
		return ErrNoSchedule
	}
	next := stage(cur.Clone())
	if err := save(next, s.r.snap.Later); err != nil {
		s.mu.Unlock()
		return err
	}
	s.r.snap.Schedule = next
	if next == nil || next.Paused != cur.Paused {
		after()
	}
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
	t := s.r.snap.Schedule
	now := time.Now()
	switch {
	case t.Step > 0:
		s.taskFireLocked()
	case t.Pattern == schedule.PatternCron:
		s.taskWaitLocked(t.NextSend(now))
	case t.Pattern == schedule.PatternInterval && t.NextAt > now.UnixMilli():
		s.taskWaitLocked(time.UnixMilli(t.NextAt))
	default:
		s.taskFireLocked()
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
	case t.Paused:
		if sent && t.Step > 0 {
			t.Step++
		}
	case slices.Contains(overflowReasons, reason) || strings.Contains(result, "Prompt is too long"):
		s.taskPauseLocked("The context filled up before a reset could run")
	case strings.Contains(result, agyOverflow):
		s.taskPauseLocked("The prompt is larger than the model's context window")
	case strings.Contains(result, agyQuota):
		s.taskPauseLocked("Antigravity is out of quota")
	case strings.TrimSpace(result) == schedule.EndMarker:
		who := "Claude"
		if s.acp != nil {
			who = "Antigravity"
		}
		s.taskEndLocked(who + " replied " + schedule.EndMarker)
	case !sent:
		if t.NextAt <= time.Now().UnixMilli() {
			s.taskFireLocked()
		}
	case t.Step > 0:
		t.Step++
		s.taskFireLocked()
	case t.Runs >= t.MaxRuns:
		s.taskEndLocked(capped(t))
	case t.Pattern == schedule.PatternGoal:
		s.taskFireLocked()
	default:
		s.taskWaitLocked(t.NextSend(time.Now()))
	}
}

func (s *Session) taskFireLocked() {
	t := s.r.snap.Schedule
	if t == nil || t.Paused || !s.running() {
		return
	}
	if s.awaiting || s.laterTurn || s.r.snap.Turn {
		if t.Pattern == schedule.PatternCron && t.Step == 0 {
			s.taskWaitLocked(t.NextSend(time.Now()))
		}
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
		s.taskEndLocked(capped(t))
		return
	case s.r.snap.Context != nil && s.r.snap.Context.Percentage >= float64(t.Threshold):
		t.Step = 1
		s.taskSendLocked(t.Reset[0])
		return
	}
	t.Runs++
	s.taskSendLocked(t.Message())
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
		s.taskPauseLocked("Sending the prompt failed: " + err.Error())
		s.taskChangedLocked()
	})
}

func (s *Session) taskWaitLocked(at time.Time) {
	t := s.r.snap.Schedule
	if at.IsZero() {
		s.taskPauseLocked("The cron expression has no upcoming time")
		return
	}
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

func (s *Session) taskPauseLocked(reason string) {
	t := s.r.snap.Schedule
	if t == nil || t.Paused {
		return
	}
	s.stopTaskTimerLocked()
	t.Paused, t.Reason = true, reason
	s.noticeLocked("warning", "Scheduled task paused: "+reason)
}

func (s *Session) taskEndLocked(why string) {
	s.stopTaskTimerLocked()
	s.r.snap.Schedule, s.awaiting = nil, false
	s.noticeLocked("info", "Scheduled task ended: "+why)
}

func (s *Session) noticeLocked(level, msg string) {
	s.acpEmitLocked("system/informational", map[string]any{"type": "system", "subtype": "informational", "level": level, "content": msg})
}
