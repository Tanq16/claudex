package attached

import (
	"context"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"fmt"
	"strconv"
	"time"
)

const answerWithin = 5 * time.Minute

type toolRequest struct {
	Subtype    string         `json:"subtype"`
	ToolName   string         `json:"tool_name"`
	Reason     string         `json:"decision_reason"`
	ReasonType string         `json:"decision_reason_type"`
	Approvable *bool          `json:"classifier_approvable"`
	AskRule    jsontext.Value `json:"matched_ask_rule"`
}

func (r toolRequest) safetyCheck() bool {
	return r.Subtype == "can_use_tool" && (r.ToolName == "Bash" || r.ToolName == "Monitor") &&
		r.AskRule == nil && r.ReasonType != "rule" && r.ReasonType != "hook" &&
		(r.ReasonType == "safetyCheck" || r.Approvable != nil)
}

func withDeadline(line []byte, at time.Time) []byte {
	var frame, request map[string]jsontext.Value
	if json.Unmarshal(line, &frame, lenient) != nil || json.Unmarshal(frame["request"], &request, lenient) != nil {
		return line
	}
	request["expires_at"] = jsontext.Value(strconv.FormatInt(at.UnixMilli(), 10))
	raw, err := json.Marshal(request, lenient)
	if err != nil {
		return line
	}
	frame["request"] = raw
	out, err := json.Marshal(frame, lenient)
	if err != nil {
		return line
	}
	return out
}

func (s *Session) expire(id, reason string) {
	s.mu.Lock()
	_, ok := s.r.takePending(id)
	s.mu.Unlock()
	if !ok {
		return
	}
	payload, err := json.Marshal(map[string]any{"behavior": "deny", "message": fmt.Sprintf("The user is away and did not answer within %d minutes, so ClaudeX denied this command. It did not run, and the user did not reject it. "+
		"If it deletes nothing, send it again in plain syntax that bash and zsh both read. "+
		"If it deletes something, use the safe rewrite when the warning below gives one. Otherwise skip the deletion, do not attempt it another way, continue the rest of the task, and tell the user what is left to delete. "+
		"Warning: %s", int(answerWithin.Minutes()), reason)}, lenient)
	if err != nil {
		return
	}
	if s.respond(context.Background(), id, payload, "") != nil {
		return
	}
	s.resolved(map[string]any{"request_id": id, "response": jsontext.Value(payload), "expired": true})
}
