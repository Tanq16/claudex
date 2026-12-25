package attached

import (
	"context"
	"errors"
	"slices"
	"uuid"

	"github.com/tanq16/claudex/internal/schedule"
)

var (
	ErrNoSequence      = errors.New("no such prompt sequence")
	ErrSequencePending = errors.New("stop the prompt sequence first")
)

var cleanEndings = []string{"", "completed", "background_requested"}

func restoredSequences(list []schedule.Sequence) []schedule.Sequence {
	out := slices.DeleteFunc(slices.Clone(list), func(q schedule.Sequence) bool { return q.Compact || q.Done() })
	if len(out) > 0 {
		out[0].Held, out[0].Now = true, false
	}
	return out
}

func (s *Session) AddSequence(title string, prompts []string, save Save) (schedule.Sequence, error) {
	q := schedule.Sequence{ID: uuid.New().String(), Title: title, Prompts: prompts}
	s.mu.Lock()
	if s.r.snap.Schedule != nil {
		s.mu.Unlock()
		return schedule.Sequence{}, ErrScheduleRunning
	}
	next := append(slices.Clone(s.r.snap.Sequences), q)
	if err := save(nil, s.r.snap.Later, next); err != nil {
		s.mu.Unlock()
		return schedule.Sequence{}, err
	}
	s.r.snap.Sequences = next
	s.kickLocked()
	s.taskChangedLocked()
	return q, nil
}

func (s *Session) ResumeSequence(id string, save Save) error {
	return s.sequenceEdit(id, save, func(list []schedule.Sequence, i int) []schedule.Sequence {
		list[i].Held, list[i].Now = false, !list[i].Held
		return list
	})
}

func (s *Session) RemoveSequence(id string, save Save) error {
	return s.sequenceEdit(id, save, func(list []schedule.Sequence, i int) []schedule.Sequence {
		held := list[i].Held
		list = slices.Delete(list, i, i+1)
		if held && i < len(list) {
			list[i].Held = true
		}
		return list
	})
}

func (s *Session) sequenceEdit(id string, save Save, stage func(list []schedule.Sequence, i int) []schedule.Sequence) error {
	s.mu.Lock()
	i := slices.IndexFunc(s.r.snap.Sequences, func(q schedule.Sequence) bool { return q.ID == id })
	if i < 0 {
		s.mu.Unlock()
		return ErrNoSequence
	}
	next := stage(slices.Clone(s.r.snap.Sequences), i)
	if err := save(s.r.snap.Schedule, s.r.snap.Later, next); err != nil {
		s.mu.Unlock()
		return err
	}
	s.r.snap.Sequences = next
	s.kickLocked()
	s.taskChangedLocked()
	return nil
}

func (s *Session) compactingLocked() bool {
	return s.sequencingLocked() && s.r.snap.Sequences[0].Compact
}

func (s *Session) kickLocked() {
	if s.compactingLocked() {
		s.sequenceKickLocked()
	}
	s.laterKickLocked()
	s.sequenceKickLocked()
}

func (s *Session) agentsHoldLocked() bool {
	if !s.r.agentsRunning() {
		return false
	}
	return !s.compactingLocked() || (!s.cut && s.r.snap.Sequences[0].Sent == 0)
}

func (s *Session) sequencingLocked() bool {
	return len(s.r.snap.Sequences) > 0 && !s.r.snap.Sequences[0].Held
}

func (s *Session) sequenceKickLocked() {
	if !s.sequencingLocked() || !s.readyLocked() {
		return
	}
	q := &s.r.snap.Sequences[0]
	if q.Done() || (!q.Now && s.agentsHoldLocked()) {
		return
	}
	id, text, failed := q.ID, q.Prompts[q.Sent], "The prompt sequence paused: "
	if q.Compact {
		failed = "Auto-compaction stopped: "
		if q.Sent == 0 {
			s.cut, s.compactEased = false, false
		}
	}
	q.Now = false
	q.Sent++
	s.laterTurn = true
	s.background(func() {
		ctx, cancel := context.WithTimeout(context.Background(), contextTimeout)
		defer cancel()
		_, err := s.Prompt(ctx, text, nil)
		if err == nil {
			return
		}
		s.mu.Lock()
		s.laterTurn = false
		if i := slices.IndexFunc(s.r.snap.Sequences, func(q schedule.Sequence) bool { return q.ID == id }); i >= 0 {
			s.r.snap.Sequences[i].Sent--
			s.sequenceHoldLocked()
		}
		if !errors.Is(err, ErrNotRunning) {
			s.noticeLocked("warning", failed+err.Error())
		}
		s.taskChangedLocked()
	})
}

func (s *Session) sequenceTurnEndedLocked(clean bool) {
	s.r.snap.Sequences = slices.DeleteFunc(s.r.snap.Sequences, schedule.Sequence.Done)
	if !clean {
		s.sequenceHoldLocked()
	}
}

func (s *Session) sequenceHoldLocked() bool {
	s.cut = false
	total := len(s.r.snap.Sequences)
	s.r.snap.Sequences = slices.DeleteFunc(s.r.snap.Sequences, func(q schedule.Sequence) bool { return q.Compact && !q.Done() })
	dropped := len(s.r.snap.Sequences) < total
	i := slices.IndexFunc(s.r.snap.Sequences, func(q schedule.Sequence) bool { return !q.Done() })
	if i < 0 || s.r.snap.Sequences[i].Held {
		return dropped
	}
	s.r.snap.Sequences[i].Held = true
	return true
}

func (s *Session) holdSequence() {
	s.mu.Lock()
	if !s.sequenceHoldLocked() {
		s.mu.Unlock()
		return
	}
	s.taskChangedLocked()
}
