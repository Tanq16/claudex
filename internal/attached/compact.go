package attached

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"time"
	"uuid"

	"github.com/tanq16/claudex/internal/schedule"
)

const (
	statusCompacting = "compacting"
	toolCallGrace    = time.Second
	continuePrompt   = "The task in progress was interrupted so that this conversation could be compacted, and it may not be finished. Any subagents that were running were stopped too. The summary or notes above say where it stopped. Continue that task from there, launch again any subagent whose result is still needed, and stop once the task is finished. Do not start any later step. If it was already finished, say so in one line."
)

type Compaction struct {
	Threshold int
	StopAt    int
	Prompts   func() []string
}

type cutState struct {
	open   bool
	asked  bool
	agents bool
}

func (s *Session) SetCompaction(c *Compaction) {
	s.mu.Lock()
	s.compact, s.compactStuck = c, false
	if c == nil {
		s.dropQueuedCompactLocked()
		s.kickLocked()
	}
	s.taskChangedLocked()
}

func (s *Session) dropQueuedCompactLocked() {
	s.r.snap.Sequences = slices.DeleteFunc(s.r.snap.Sequences, func(q schedule.Sequence) bool { return q.Compact && q.Sent == 0 })
}

func (s *Session) contextLocked(c *Context) {
	if c.MaxTokens > 0 {
		c.Percentage = float64(c.TotalTokens) / float64(c.MaxTokens) * 100
	}
	s.r.snap.Context = c
	s.compactResultLocked()
	if !s.overLimitLocked() {
		s.compactStuck = false
	}
	s.changedLocked()
	if s.acp != nil && len(s.acp.agents) > 0 && s.overStopLocked() {
		time.AfterFunc(toolCallGrace, func() {
			defer s.host.recovered(s.name)
			s.mu.Lock()
			if !s.r.snap.Turn || len(s.r.tools) > 0 {
				s.mu.Unlock()
				return
			}
			s.stopOverLimitLocked()
			s.taskChangedLocked()
		})
	}
}

func (s *Session) overLimitLocked() bool {
	return s.compact != nil && s.r.snap.Context != nil && s.r.snap.Context.Percentage >= float64(s.compact.Threshold)
}

func (s *Session) overStopLocked() bool {
	return s.compact != nil && s.r.snap.Context != nil && s.r.snap.Context.Percentage >= float64(s.compact.StopAt)
}

func (s *Session) compactingLocked() bool {
	return s.sequencingLocked() && s.r.snap.Sequences[0].Compact
}

func (s *Session) compactingNowLocked() bool {
	return s.compactingLocked() && s.r.snap.Sequences[0].Sent > 0
}

func (s *Session) stopOverLimitLocked() {
	if (!s.r.snap.Turn && !s.r.agentsRunning()) || s.stopped || s.cut.asked || s.ending > 0 || len(s.r.pending) > 0 || s.r.snap.Status == statusCompacting {
		return
	}
	if !s.cut.open {
		if s.compactStuck || !s.overStopLocked() || s.compactingNowLocked() {
			return
		}
		s.cut.open, s.unfinished = true, true
		s.noticeLocked("info", fmt.Sprintf("Stopping here to compact. The context reached %.0f%%, and the upper limit is %d%%. The work continues afterwards.", s.r.snap.Context.Percentage, s.compact.StopAt))
	}
	turn, agents := s.r.snap.Turn, s.r.agentIDs()
	s.cut.asked, s.cut.agents = true, s.cut.agents || len(agents) > 0
	s.background(func() {
		ctx, cancel := context.WithTimeout(context.Background(), contextTimeout)
		defer cancel()
		for _, id := range agents {
			s.StopTask(ctx, id)
		}
		if !turn {
			return
		}
		_, err := s.interrupt(ctx)
		if err == nil || errors.Is(err, ErrNotRunning) {
			return
		}
		s.mu.Lock()
		s.cut, s.unfinished = cutState{}, false
		s.noticeLocked("warning", "Auto-compaction could not stop the turn: "+err.Error())
		s.taskChangedLocked()
	})
}

func (s *Session) cutTurnEndedLocked(clean bool) {
	s.cut.asked = false
	if clean && !s.cut.agents {
		s.unfinished = false
		s.stepDoneLocked()
	}
	switch {
	case s.r.agentsRunning():
		s.stopOverLimitLocked()
	case !s.r.snap.Turn && s.ending == 0 && s.r.snap.State == StateIdle:
		s.cut = cutState{}
		s.queueCompactLocked()
	}
}

func (s *Session) compactResultLocked() {
	if !s.compactUnread || s.r.snap.Context == nil {
		return
	}
	s.compactUnread = false
	if s.overLimitLocked() {
		s.compactStuck = true
		s.noticeLocked("warning", fmt.Sprintf("Compacting left the context at %.0f%%, still at or above the %d%% limit. claudex compacts again once the context has dropped below the limit and filled back up.", s.r.snap.Context.Percentage, s.compact.Threshold))
	}
}

func (s *Session) compactTurnEndedLocked(compacted bool) {
	if compacted {
		s.compactUnread = true
		s.compactResultLocked()
	}
	switch {
	case !s.overLimitLocked():
		s.dropQueuedCompactLocked()
	case len(s.r.pending) > 0 || s.compactStuck:
	case s.r.agentsRunning() && s.overStopLocked():
		s.stopOverLimitLocked()
	default:
		s.queueCompactLocked()
	}
}

func (s *Session) queueCompactLocked() {
	if s.compact == nil || s.compactStuck || s.compactingLocked() {
		return
	}
	q := schedule.Sequence{ID: uuid.New().String(), Title: "Auto-compaction", Prompts: s.compact.Prompts(), Compact: true}
	s.r.snap.Sequences = slices.Insert(slices.Clone(s.r.snap.Sequences), 0, q)
}

func (s *Session) continueLocked() {
	if !s.unfinished || s.compactingLocked() || !s.readyLocked() {
		return
	}
	s.unfinished = false
	s.sendLocked(continuePrompt, func(err error) {
		s.unfinished = true
		s.holdLocked(false)
		s.sendFailedLocked("The stopped work was not continued: ", err)
	})
}
