package attached

import (
	"encoding/json/jsontext"
	"encoding/json/v2"
	"fmt"
	"maps"
	"slices"
	"strconv"
	"strings"
	"uuid"
)

const patchContext = 3

type acpUpdate struct {
	Kind          string         `json:"sessionUpdate"`
	Content       jsontext.Value `json:"content"`
	ToolCallID    string         `json:"toolCallId"`
	Name          string         `json:"name"`
	Status        string         `json:"status"`
	RawInput      jsontext.Value `json:"rawInput"`
	RawOutput     jsontext.Value `json:"rawOutput"`
	Used          int64          `json:"used"`
	Size          int64          `json:"size"`
	Commands      []slashCommand `json:"availableCommands"`
	ConfigOptions []acpOption    `json:"configOptions"`
	CurrentModeID string         `json:"currentModeId"`
}

type acpBlock struct {
	Type     string `json:"type"`
	Text     string `json:"text"`
	MimeType string `json:"mimeType"`
	Data     string `json:"data"`
}

type acpItem struct {
	Type    string   `json:"type"`
	Content acpBlock `json:"content"`
	OldText *string  `json:"oldText"`
	NewText string   `json:"newText"`
}

type acpTool struct {
	name     string
	input    map[string]any
	hidden   bool
	question bool
	agent    bool
	done     bool
}

func (s *Session) acpUpdate(params jsontext.Value) {
	var p struct {
		SessionID string    `json:"sessionId"`
		Update    acpUpdate `json:"update"`
	}
	if err := json.Unmarshal(params, &p, lenient); err != nil {
		s.report(LineUnreadable, err)
		return
	}
	s.mu.Lock()
	if p.SessionID != "" && p.SessionID == s.acp.closed {
		s.mu.Unlock()
		return
	}
	settings := s.acpUpdateLocked(p.Update)
	s.mu.Unlock()
	s.host.notify()
	if settings {
		s.host.persistLater()
	}
}

func (s *Session) acpUpdateLocked(u acpUpdate) bool {
	a := s.acp
	switch u.Kind {
	case "agent_message_chunk", "agent_thought_chunk", "user_message_chunk":
		var b acpBlock
		json.Unmarshal(u.Content, &b, lenient)
		s.acpChunkLocked(u.Kind, b)
	case "tool_call", "tool_call_update":
		s.acpToolLocked(u)
	case "usage_update":
		if !a.prompting {
			s.acpFlushLocked()
		}
		if u.Size > 0 {
			s.r.snap.Context = &Context{TotalTokens: u.Used, MaxTokens: u.Size, Percentage: float64(u.Used) / float64(u.Size) * 100}
			s.changedLocked()
		}
	case "available_commands_update":
		if slices.Equal(u.Commands, a.commands) {
			return false
		}
		a.commands = slices.Clone(u.Commands)
		s.acpInitLocked()
		var init struct {
			Commands jsontext.Value `json:"commands"`
		}
		json.Unmarshal(s.r.init, &init, lenient)
		s.acpEmitLocked("system/commands_changed", map[string]any{"type": "system", "subtype": "commands_changed", "commands": init.Commands})
		s.changedLocked()
	case "config_option_update":
		s.acpApplyOptionsLocked(u.ConfigOptions)
		return true
	case "current_mode_update":
		s.acpModeLocked(u.CurrentModeID)
		return true
	}
	return false
}

func (s *Session) acpChunkLocked(kind string, b acpBlock) {
	a := s.acp
	switch kind {
	case "agent_message_chunk":
		if a.thought.Len() > 0 || len(a.user) > 0 {
			s.acpFlushLocked()
		}
		a.text.WriteString(b.Text)
	case "agent_thought_chunk":
		if a.text.Len() > 0 || len(a.user) > 0 {
			s.acpFlushLocked()
		}
		a.thought.WriteString(b.Text)
	case "user_message_chunk":
		if a.text.Len() > 0 || a.thought.Len() > 0 {
			s.acpFlushLocked()
		}
		switch b.Type {
		case "image":
			a.user = append(a.user, map[string]any{"type": "image", "source": map[string]any{"type": "base64", "media_type": b.MimeType, "data": b.Data}})
		case "text":
			a.user = append(a.user, map[string]any{"type": "text", "text": b.Text})
		}
	}
}

func (s *Session) acpFlushLocked() {
	a := s.acp
	if len(a.user) > 0 {
		s.acpEmitLocked("user", map[string]any{"type": "user", "uuid": uuid.New().String(), "session_id": a.sessionID, "parent_tool_use_id": nil, "message": map[string]any{"role": "user", "content": a.user}})
		a.user = nil
	}
	if a.thought.Len() > 0 {
		s.acpAssistantLocked(map[string]any{"type": "thinking", "thinking": a.thought.String()})
		a.thought.Reset()
	}
	if a.text.Len() > 0 {
		a.reply = a.text.String()
		s.acpAssistantLocked(map[string]any{"type": "text", "text": a.reply})
		a.text.Reset()
	}
}

func (s *Session) acpAssistantLocked(block map[string]any) {
	id := uuid.New().String()
	s.acpEmitLocked("assistant", map[string]any{
		"type":               "assistant",
		"uuid":               id,
		"session_id":         s.acp.sessionID,
		"parent_tool_use_id": nil,
		"message":            map[string]any{"id": "msg_" + id, "type": "message", "role": "assistant", "model": s.r.snap.Model, "content": []any{block}},
	})
}

func (s *Session) acpUserTextLocked(text string) {
	s.acpEmitLocked("user", map[string]any{"type": "user", "uuid": uuid.New().String(), "session_id": s.acp.sessionID, "parent_tool_use_id": nil, "message": map[string]any{"role": "user", "content": []any{map[string]any{"type": "text", "text": text}}}})
}

func str(v any) string {
	s, _ := v.(string)
	return s
}

func (s *Session) acpToolLocked(u acpUpdate) {
	a := s.acp
	t, seen := a.tools[u.ToolCallID]
	if !seen {
		if u.Name == "" || u.ToolCallID == "" {
			return
		}
		s.acpFlushLocked()
		t = s.acpNewToolLocked(u)
		a.tools[u.ToolCallID] = t
	}
	if t.done || (u.Status != "completed" && u.Status != "failed") {
		return
	}
	t.done = true
	if t.hidden {
		return
	}
	s.acpFlushLocked()
	s.acpResultLocked(u, t)
	t.input = nil
	if t.agent && a.replaying {
		s.acpEmitLocked("system/task_notification", map[string]any{"type": "system", "subtype": "task_notification", "task_id": u.ToolCallID, "tool_use_id": u.ToolCallID, "status": "completed"})
	}
}

func (s *Session) acpNewToolLocked(u acpUpdate) *acpTool {
	a := s.acp
	in := map[string]any{}
	json.Unmarshal(u.RawInput, &in, lenient)
	t := &acpTool{}
	switch u.Name {
	case "read_file":
		t.name, t.input = "Read", map[string]any{"file_path": in["Path"]}
	case "edit_file":
		t.name, t.input = "Edit", map[string]any{"file_path": in["Path"], "old_string": in["Target"], "new_string": in["Replacement"]}
	case "write_file":
		meta, artifact := in["ArtifactMetadata"].(map[string]any)
		if !artifact {
			t.name, t.input = "Write", map[string]any{"file_path": in["Path"], "content": in["Content"]}
			break
		}
		t.hidden = true
		if meta["RequestFeedback"] == true && !a.replaying {
			a.plan = &acpPlan{id: u.ToolCallID, content: str(in["Content"]), path: str(in["Path"])}
		}
	case "run_command":
		t.name, t.input = "Bash", map[string]any{"command": in["CommandLine"], "description": in["toolSummary"]}
	case "ask_question":
		t.hidden, t.question = true, true
	case "update_steps":
		t.hidden = true
		var steps struct {
			Steps []struct {
				Title  string `json:"title"`
				Status string `json:"status"`
			} `json:"steps"`
		}
		json.Unmarshal(u.RawInput, &steps, lenient)
		todos := make([]Todo, 0, len(steps.Steps))
		for i, st := range steps.Steps {
			status := st.Status
			if status == "done" {
				status = "completed"
			}
			todos = append(todos, Todo{ID: strconv.Itoa(i + 1), Subject: st.Title, Status: status})
		}
		s.r.snap.Todos = todos
		s.changedLocked()
	case "invoke_subagent":
		t.name, t.agent = "Agent", true
		t.input = map[string]any{"description": in["Role"], "subagent_type": in["TypeName"], "prompt": in["Prompt"]}
		if !a.replaying {
			a.agents = append(a.agents, u.ToolCallID)
		}
	default:
		t.name, t.input = u.Name, maps.Clone(in)
		delete(t.input, "toolSummary")
	}
	if !t.hidden {
		s.acpAssistantLocked(map[string]any{"type": "tool_use", "id": u.ToolCallID, "name": t.name, "input": t.input})
	}
	return t
}

func (s *Session) acpResultLocked(u acpUpdate, t *acpTool) {
	var items []acpItem
	json.Unmarshal(u.Content, &items, lenient)
	failed := u.Status == "failed"
	text := acpText(items, u.RawOutput)
	var result any
	switch t.name {
	case "Read":
		if n := shownLines(text); n > 0 {
			result = map[string]any{"file": map[string]any{"numLines": n}}
		}
	case "Edit", "Write":
		if i := slices.IndexFunc(items, func(it acpItem) bool { return it.Type == "diff" }); i >= 0 && !failed {
			result = map[string]any{"structuredPatch": structuredPatch(derefOr(items[i].OldText), items[i].NewText)}
			text = "Updated " + str(t.input["file_path"])
		}
	case "Bash":
		var out struct {
			Output   string `json:"output"`
			ExitCode *int   `json:"exit_code"`
		}
		json.Unmarshal(u.RawOutput, &out, lenient)
		stdout := out.Output
		if _, after, ok := strings.Cut(stdout, "Command output:\n"); ok {
			stdout = after
		}
		stdout = strings.TrimRight(strings.ReplaceAll(stdout, "\r\n", "\n"), "\n")
		result, text = map[string]any{"stdout": stdout}, stdout
		failed = failed || (out.ExitCode != nil && *out.ExitCode != 0)
	}
	if failed && text == "" {
		text = "The tool call failed."
	}
	m := map[string]any{
		"type":               "user",
		"uuid":               uuid.New().String(),
		"session_id":         s.acp.sessionID,
		"parent_tool_use_id": nil,
		"message":            map[string]any{"role": "user", "content": []any{map[string]any{"type": "tool_result", "tool_use_id": u.ToolCallID, "content": text, "is_error": failed}}},
	}
	if result != nil {
		m["tool_use_result"] = result
	}
	s.acpEmitLocked("user", m)
}

func derefOr(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}

func acpText(items []acpItem, raw jsontext.Value) string {
	var parts []string
	for _, it := range items {
		if it.Type == "content" && it.Content.Type == "text" && it.Content.Text != "" {
			parts = append(parts, it.Content.Text)
		}
	}
	if len(parts) > 0 {
		return strings.Join(parts, "\n")
	}
	var text string
	if raw.Kind() == '"' && json.Unmarshal(raw, &text) == nil {
		return text
	}
	return ""
}

func shownLines(text string) int {
	var from, to, total int
	first, _, _ := strings.Cut(text, "\n")
	if _, err := fmt.Sscanf(first, "Showing lines %d-%d of %d", &from, &to, &total); err != nil || to < from {
		return 0
	}
	return to - from + 1
}

func splitLines(text string) []string {
	if text == "" {
		return nil
	}
	return strings.Split(strings.TrimSuffix(text, "\n"), "\n")
}

func structuredPatch(before, after string) []any {
	a, b := splitLines(before), splitLines(after)
	head := 0
	for head < len(a) && head < len(b) && a[head] == b[head] {
		head++
	}
	tail := 0
	for tail < len(a)-head && tail < len(b)-head && a[len(a)-1-tail] == b[len(b)-1-tail] {
		tail++
	}
	if head == len(a) && head == len(b) {
		return []any{}
	}
	start := max(head-patchContext, 0)
	endA, endB := min(len(a)-tail+patchContext, len(a)), min(len(b)-tail+patchContext, len(b))
	lines := make([]string, 0, endA-start+len(b)-head)
	for _, l := range a[start:head] {
		lines = append(lines, " "+l)
	}
	for _, l := range a[head : len(a)-tail] {
		lines = append(lines, "-"+l)
	}
	for _, l := range b[head : len(b)-tail] {
		lines = append(lines, "+"+l)
	}
	for _, l := range a[len(a)-tail : endA] {
		lines = append(lines, " "+l)
	}
	return []any{map[string]any{"oldStart": start + 1, "oldLines": endA - start, "newStart": start + 1, "newLines": endB - start, "lines": lines}}
}
