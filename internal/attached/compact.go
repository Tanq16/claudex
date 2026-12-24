package attached

import (
	"fmt"
	"slices"
	"uuid"

	"github.com/tanq16/claudex/internal/schedule"
)

type Compaction struct {
	Threshold int
	Prompts   func() []string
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

func (s *Session) overLimitLocked() bool {
	return s.compact != nil && s.r.snap.Context != nil && s.r.snap.Context.Percentage >= float64(s.compact.Threshold)
}

func (s *Session) compactLocked(clean, compacted bool) {
	switch {
	case !s.overLimitLocked():
		s.compactStuck = false
	case !clean || s.compactStuck:
	case compacted:
		s.compactStuck = true
		s.noticeLocked("warning", fmt.Sprintf("Auto-compaction left the context at %.0f%%, still at or above its %d%% limit. It runs again once the context has dropped below the limit and filled back up.", s.r.snap.Context.Percentage, s.compact.Threshold))
	case s.r.snap.Schedule != nil || len(s.r.pending) > 0 || slices.ContainsFunc(s.r.snap.Sequences, func(q schedule.Sequence) bool { return q.Compact }):
	default:
		q := schedule.Sequence{ID: uuid.New().String(), Title: "Auto-compaction", Prompts: s.compact.Prompts(), Compact: true}
		s.r.snap.Sequences = slices.Insert(slices.Clone(s.r.snap.Sequences), 0, q)
	}
}
