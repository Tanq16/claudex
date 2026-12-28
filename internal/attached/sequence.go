package attached

import (
	"context"
	"errors"
	"slices"
	"uuid"

	"github.com/tanq16/claudex/internal/schedule"
)

var ErrNoSequence = errors.New("no such playbook")

var cleanEndings = []string{"", "completed", "background_requested"}

func restoredSequences(list []schedule.Sequence) []schedule.Sequence {
	out := slices.DeleteFunc(slices.Clone(list), func(q schedule.Sequence) bool { return q.Compact || q.Task })
	if len(out) > 0 {
		q := &out[0]
		q.Unfinished = q.Unfinished || (!q.Held && q.Sent > 0)
		q.Held, q.Now = true, false
	}
	return out
}

func newSequence(title string, prompts []string) schedule.Sequence {
	return schedule.Sequence{ID: uuid.New().String(), Title: title, Prompts: prompts}
}

func (s *Session) AddSequence(title string, prompts []string, save Save) (schedule.Sequence, error) {
	q := newSequence(title, prompts)
	s.mu.Lock()
	next := append(slices.Clone(s.r.snap.Sequences), q)
	if err := save(s.r.snap.Schedule, s.r.snap.Later, next); err != nil {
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

func (s *Session) SkipSequence(id string, save Save) error {
	return s.sequenceEdit(id, save, func(list []schedule.Sequence, i int) []schedule.Sequence {
		if !list[i].Held {
			return list
		}
		list[i].Held, list[i].Unfinished, list[i].Request = false, false, nil
		if list[i].Done() {
			return slices.Delete(list, i, i+1)
		}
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

func (s *Session) kickLocked() {
	s.continueLocked()
	if s.compactingLocked() {
		s.sequenceKickLocked()
	}
	s.laterKickLocked()
	s.sequenceKickLocked()
	if t := s.r.snap.Schedule; t != nil && t.NextAt == 0 {
		s.taskFireLocked()
	}
}

func (s *Session) sequencingLocked() bool {
	return len(s.r.snap.Sequences) > 0 && !s.r.snap.Sequences[0].Held
}

func (s *Session) sendLocked(text string, asks bool, failed func(err error)) {
	s.sending = true
	s.background(func() {
		ctx, cancel := context.WithTimeout(context.Background(), contextTimeout)
		defer cancel()
		_, err := s.prompt(ctx, text, nil, asks)
		if err == nil {
			return
		}
		s.mu.Lock()
		s.sending = false
		failed(err)
		s.taskChangedLocked()
	})
}

func (s *Session) sendFailedLocked(what string, err error) {
	if !errors.Is(err, ErrNotRunning) {
		s.noticeLocked("warning", what+err.Error())
	}
}

func (s *Session) sequenceKickLocked() {
	if !s.sequencingLocked() || !s.readyLocked() || (s.unfinished && !s.compactingLocked()) {
		return
	}
	q := &s.r.snap.Sequences[0]
	if q.Done() || (!q.Now && s.r.agentsRunning()) {
		return
	}
	id, resumed, request := q.ID, q.Unfinished, q.Request
	var text string
	if resumed {
		if len(request) == 0 && q.Sent > 0 {
			request = q.Prompts[q.Sent-1 : q.Sent]
		}
		text = resumePrompt(request)
		s.asked, s.answered = slices.Clone(request), false
	} else {
		text = q.Prompts[q.Sent]
		q.Sent++
	}
	q.Now, q.Unfinished, q.Request = false, false, nil
	failed := "The playbook paused: "
	if q.Compact {
		failed = "Auto-compaction stopped: "
	}
	s.sendLocked(text, !resumed && !q.Compact, func(err error) {
		i := slices.IndexFunc(s.r.snap.Sequences, func(q schedule.Sequence) bool { return q.ID == id })
		if i < 0 {
			return
		}
		q := &s.r.snap.Sequences[i]
		if q.Task {
			s.taskEndLocked("warning", "Sending the prompt failed: "+err.Error())
			return
		}
		if resumed {
			q.Unfinished, q.Request = true, request
		} else {
			q.Sent--
		}
		s.holdLocked(false)
		s.sendFailedLocked(failed, err)
	})
}

func (s *Session) stepDoneLocked() (compacted bool) {
	list := s.r.snap.Sequences
	if len(list) == 0 || !list[0].Done() {
		return false
	}
	compacted = list[0].Compact
	s.r.snap.Sequences = slices.Delete(slices.Clone(list), 0, 1)
	return compacted
}

func (s *Session) holdLocked(stopped bool) bool {
	stopped = stopped && !s.compactingNowLocked()
	lost := s.unfinished
	s.cut, s.unfinished = cutState{}, false
	total := len(s.r.snap.Sequences)
	s.runFailed = s.runFailed || slices.ContainsFunc(s.r.snap.Sequences, func(q schedule.Sequence) bool { return q.Task })
	s.r.snap.Sequences = slices.DeleteFunc(s.r.snap.Sequences, func(q schedule.Sequence) bool { return q.Compact || q.Task })
	dropped := len(s.r.snap.Sequences) < total
	if len(s.r.snap.Sequences) == 0 || s.r.snap.Sequences[0].Held {
		if lost && !s.runOpen {
			s.noticeLocked("warning", "Auto-compaction did not finish, so the work it stopped has not continued. Send a message to continue it.")
		}
		return dropped || lost
	}
	q := &s.r.snap.Sequences[0]
	if !q.Unfinished && (lost || (stopped && q.Sent > 0)) {
		q.Unfinished = true
		if !s.answered {
			q.Request = slices.Clone(s.asked)
		}
	}
	q.Held, q.Now = true, false
	return true
}

func (s *Session) holdSequence() {
	s.mu.Lock()
	s.stopped = s.r.snap.Turn
	if !s.holdLocked(s.r.snap.Turn || s.ending > 0 || s.sending || s.r.agentsRunning()) {
		s.mu.Unlock()
		return
	}
	s.taskChangedLocked()
}
