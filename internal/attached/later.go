package attached

import (
	"context"
	"errors"
	"slices"
	"time"
	"uuid"

	"github.com/tanq16/claudex/internal/schedule"
)

var ErrNoLater = errors.New("no such timed message")

func restoredLater(list []schedule.Later, now time.Time) []schedule.Later {
	out := slices.Clone(list)
	for i := range out {
		if out[i].At <= now.UnixMilli() {
			out[i].Held = true
		}
	}
	return out
}

func (s *Session) AddLater(m schedule.Later, save Save) (schedule.Later, error) {
	m.ID = uuid.New().String()
	s.mu.Lock()
	next := append(slices.Clone(s.r.snap.Later), m)
	if err := save(s.r.snap.Schedule, next, s.r.snap.Sequences); err != nil {
		s.mu.Unlock()
		return schedule.Later{}, err
	}
	s.r.snap.Later = next
	s.laterArmLocked()
	s.taskChangedLocked()
	return m, nil
}

func (s *Session) RemoveLater(id string, save Save) error {
	return s.laterEdit(id, save, func(list []schedule.Later, i int) []schedule.Later {
		return slices.Delete(list, i, i+1)
	}, false)
}

func (s *Session) SendLaterNow(id string, save Save) error {
	return s.laterEdit(id, save, func(list []schedule.Later, i int) []schedule.Later {
		list[i].At, list[i].Held, list[i].Now = time.Now().UnixMilli(), false, true
		return list
	}, true)
}

func (s *Session) laterEdit(id string, save Save, stage func(list []schedule.Later, i int) []schedule.Later, kick bool) error {
	s.mu.Lock()
	i := slices.IndexFunc(s.r.snap.Later, func(m schedule.Later) bool { return m.ID == id })
	if i < 0 || id == s.laterSending {
		s.mu.Unlock()
		return ErrNoLater
	}
	next := stage(slices.Clone(s.r.snap.Later), i)
	if err := save(s.r.snap.Schedule, next, s.r.snap.Sequences); err != nil {
		s.mu.Unlock()
		return err
	}
	s.r.snap.Later = next
	if kick {
		s.laterKickLocked()
	}
	s.laterArmLocked()
	s.taskChangedLocked()
	return nil
}

func (s *Session) readyLocked() bool {
	return s.running() && s.r.snap.State != StateStarting && !s.r.snap.Turn && s.ending == 0 && !s.sending && !s.cut.open && (s.acp == nil || !s.acp.prompting)
}

func (s *Session) laterKickLocked() {
	if s.laterSending != "" || s.unfinished || !s.readyLocked() {
		return
	}
	now, agents := time.Now().UnixMilli(), s.r.agentsRunning()
	var due *schedule.Later
	for i, m := range s.r.snap.Later {
		if !m.Held && m.At <= now && (m.Now || !agents) && (due == nil || m.At < due.At) {
			due = &s.r.snap.Later[i]
		}
	}
	if due == nil {
		return
	}
	id, text := due.ID, due.Text
	if len(due.Prompts) > 0 {
		q := newSequence(due.Title, due.Prompts)
		q.Now = due.Now
		s.r.snap.Later = slices.DeleteFunc(slices.Clone(s.r.snap.Later), func(m schedule.Later) bool { return m.ID == id })
		at := slices.IndexFunc(s.r.snap.Sequences, func(q schedule.Sequence) bool { return q.Held })
		if at < 0 {
			at = len(s.r.snap.Sequences)
		}
		s.r.snap.Sequences = slices.Insert(slices.Clone(s.r.snap.Sequences), at, q)
		s.laterArmLocked()
		s.sequenceKickLocked()
		return
	}
	s.laterSending, s.sending = id, true
	s.background(func() {
		ctx, cancel := context.WithTimeout(context.Background(), contextTimeout)
		defer cancel()
		_, err := s.Prompt(ctx, text, nil)
		s.mu.Lock()
		s.laterSending = ""
		i := slices.IndexFunc(s.r.snap.Later, func(m schedule.Later) bool { return m.ID == id })
		switch {
		case err == nil:
			if i >= 0 {
				s.r.snap.Later = slices.Delete(s.r.snap.Later, i, i+1)
			}
		case errors.Is(err, ErrNotRunning):
			s.sending = false
		default:
			s.sending = false
			if i >= 0 {
				s.r.snap.Later[i].Held = true
			}
			s.noticeLocked("warning", "A timed message was not sent: "+err.Error())
		}
		s.laterArmLocked()
		s.taskChangedLocked()
	})
}

func (s *Session) laterArmLocked() {
	s.stopLaterTimerLocked()
	var next int64
	for _, m := range s.r.snap.Later {
		if !m.Held && (next == 0 || m.At < next) {
			next = m.At
		}
	}
	if next == 0 {
		return
	}
	gen := s.laterGen
	s.laterTimer = time.AfterFunc(time.Until(time.UnixMilli(next)), func() {
		defer s.host.recovered(s.name)
		s.mu.Lock()
		if gen != s.laterGen {
			s.mu.Unlock()
			return
		}
		s.laterKickLocked()
		s.taskChangedLocked()
	})
}

func (s *Session) stopLaterTimerLocked() {
	s.laterGen++
	if s.laterTimer != nil {
		s.laterTimer.Stop()
		s.laterTimer = nil
	}
}
