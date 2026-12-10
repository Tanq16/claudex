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

func (s *Session) AddLater(text string, at time.Time) schedule.Later {
	m := schedule.Later{ID: uuid.New().String(), Text: text, At: at.UnixMilli()}
	s.mu.Lock()
	s.r.snap.Later = append(s.r.snap.Later, m)
	s.laterArmLocked()
	s.taskChangedLocked()
	return m
}

func (s *Session) RemoveLater(id string) error {
	return s.laterEdit(id, func(i int) {
		s.r.snap.Later = slices.Delete(s.r.snap.Later, i, i+1)
	})
}

func (s *Session) SendLaterNow(id string) error {
	return s.laterEdit(id, func(i int) {
		m := &s.r.snap.Later[i]
		m.At, m.Held = time.Now().UnixMilli(), false
		s.laterKickLocked()
	})
}

func (s *Session) laterEdit(id string, fn func(i int)) error {
	s.mu.Lock()
	i := slices.IndexFunc(s.r.snap.Later, func(m schedule.Later) bool { return m.ID == id })
	if i < 0 || id == s.laterSending {
		s.mu.Unlock()
		return ErrNoLater
	}
	fn(i)
	s.laterArmLocked()
	s.taskChangedLocked()
	return nil
}

func (s *Session) laterReadyLocked() bool {
	return s.running() && s.r.snap.State != StateStarting && !s.r.snap.Turn && !s.awaiting && !s.laterTurn && (s.acp == nil || !s.acp.prompting)
}

func (s *Session) laterKickLocked() {
	if s.laterSending != "" || !s.laterReadyLocked() {
		return
	}
	now := time.Now().UnixMilli()
	var due *schedule.Later
	for i, m := range s.r.snap.Later {
		if !m.Held && m.At <= now && (due == nil || m.At < due.At) {
			due = &s.r.snap.Later[i]
		}
	}
	if due == nil {
		return
	}
	id, text := due.ID, due.Text
	s.laterSending, s.laterTurn = id, true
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
			s.laterTurn = false
		default:
			s.laterTurn = false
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
		defer s.mu.Unlock()
		if gen == s.laterGen {
			s.laterKickLocked()
		}
	})
}

func (s *Session) stopLaterTimerLocked() {
	s.laterGen++
	if s.laterTimer != nil {
		s.laterTimer.Stop()
		s.laterTimer = nil
	}
}
