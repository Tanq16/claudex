package attached

import "strings"

const (
	compactedOpening = "I interrupted this task to compact the conversation, and that is now done."
	pausedOpening    = "This task was paused before it finished."
	stoppedAgents    = " I also stopped the subagents that were running, so launch again any whose result is still needed."
	untilDone        = " until everything I asked for is done, then stop. The permissions I gave still hold."
	alreadyDone      = " If it was all done already, say so in one line."
)

func (s *Session) askLocked(text string) {
	if s.answered {
		s.asked, s.answered = nil, false
	}
	if text = strings.TrimSpace(text); text != "" {
		s.asked = append(s.asked, text)
	}
}

func quoted(asked []string) string {
	switch len(asked) {
	case 0:
		return "\n\n"
	case 1:
		return " What I asked for:\n\n\"" + asked[0] + "\"\n\n"
	}
	return " What I asked for, oldest first, where a later message overrides an earlier one:\n\n\"" + strings.Join(asked, "\"\n\n\"") + "\"\n\n"
}

func continuePrompt(asked []string, agentsStopped bool) string {
	agents := ""
	if agentsStopped {
		agents = stoppedAgents
	}
	return compactedOpening + quoted(asked) + "The notes above say where it stopped and what was decided. Continue from there" + untilDone + agents + alreadyDone
}

func resumePrompt(asked []string) string {
	return pausedOpening + quoted(asked) + "Continue from where it stopped" + untilDone + alreadyDone
}
