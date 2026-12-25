package attached

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"uuid"

	"github.com/tanq16/claudex/internal/schedule"
)

const statusCompacting = "compacting"

type Compaction struct {
	Threshold int
	StopAt    int
	Prompts   func(stopped bool) []string
}

func (s *Session) SetCompaction(c *Compaction) {
	s.mu.Lock()
	s.compact, s.compactStuck = c, false
	if c == nil {
		s.r.snap.Settling = false
	}
	s.changedLocked()
	s.mu.Unlock()
	s.host.notify()
}

func (s *Session) contextLocked(c *Context) {
	s.r.snap.Context = c
	if !s.overLimitLocked() {
		s.compactStuck, s.compactEased = false, true
	}
	s.stopOverLimitLocked()
	s.changedLocked()
}

func (s *Session) overLimitLocked() bool {
	return s.compact != nil && s.r.snap.Context != nil && s.r.snap.Context.Percentage >= float64(s.compact.Threshold)
}

func (s *Session) stopOverLimitLocked() {
	if !s.overLimitLocked() || s.r.snap.Context.Percentage < float64(s.compact.StopAt) || s.cut || s.compactStuck || s.ending > 0 || len(s.r.pending) > 0 || s.r.snap.Status == statusCompacting {
		return
	}
	i := slices.IndexFunc(s.r.snap.Sequences, func(q schedule.Sequence) bool { return q.Compact })
	if i >= 0 && s.r.snap.Sequences[i].Sent > 0 && (!s.r.snap.Sequences[i].Done() || !s.compactEased) {
		return
	}
	if !s.r.snap.Turn {
		if i >= 0 && s.readyLocked() {
			s.cut = true
			s.kickLocked()
		}
		return
	}
	s.cut = true
	s.noticeLocked("info", fmt.Sprintf("Stopping this turn to compact. The context reached %.0f%%, past the %d%% limit and its buffer.", s.r.snap.Context.Percentage, s.compact.Threshold))
	s.background(func() {
		ctx, cancel := context.WithTimeout(context.Background(), contextTimeout)
		defer cancel()
		_, err := s.interrupt(ctx)
		if err == nil || errors.Is(err, ErrNotRunning) {
			return
		}
		s.mu.Lock()
		s.cut = false
		s.noticeLocked("warning", "Auto-compaction could not stop the turn: "+err.Error())
		s.taskChangedLocked()
	})
}

func (s *Session) compactLocked(clean, compacted bool) {
	stopped := s.cut
	s.cut = false
	switch {
	case !s.overLimitLocked() && !stopped:
		s.compactStuck = false
	case !clean || s.compactStuck || s.compact == nil || len(s.r.pending) > 0:
	case compacted && !s.compactEased:
		s.compactStuck = true
		s.noticeLocked("warning", fmt.Sprintf("Auto-compaction left the context at %.0f%%, still at or above its %d%% limit. It runs again once the context has dropped below the limit and filled back up.", s.r.snap.Context.Percentage, s.compact.Threshold))
	default:
		list := slices.Clone(s.r.snap.Sequences)
		if len(list) > 0 && list[0].Compact {
			if !stopped || list[0].Sent > 0 {
				return
			}
			list = list[1:]
		}
		s.cut = stopped
		q := schedule.Sequence{ID: uuid.New().String(), Title: "Auto-compaction", Prompts: s.compact.Prompts(stopped), Compact: true}
		s.r.snap.Sequences = slices.Insert(list, 0, q)
	}
}
