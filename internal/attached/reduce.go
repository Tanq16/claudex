package attached

import (
	"cmp"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"slices"
	"strings"

	"github.com/tanq16/claudex/internal/schedule"
)

const (
	StateStarting       = "starting"
	StateIdle           = "idle"
	StateRunning        = "running"
	StateRequiresAction = "requires_action"
	StateExited         = "exited"
)

type Task struct {
	ID          string `json:"task_id"`
	Type        string `json:"task_type"`
	Description string `json:"description"`
	Ambient     bool   `json:"ambient,omitzero"`
}

type Context struct {
	TotalTokens int64          `json:"totalTokens"`
	MaxTokens   int64          `json:"maxTokens"`
	Percentage  float64        `json:"percentage"`
	Model       string         `json:"model,omitzero"`
	Categories  jsontext.Value `json:"categories,omitzero"`
}

type contentBlock struct {
	Type      string `json:"type"`
	ID        string `json:"id"`
	ToolUseID string `json:"tool_use_id"`
}

type Exit struct {
	Code   int    `json:"code"`
	Error  string `json:"error,omitzero"`
	Stderr string `json:"stderr,omitzero"`
}

type Snapshot struct {
	State          string              `json:"state"`
	Turn           bool                `json:"turn"`
	Settling       bool                `json:"settling,omitzero"`
	Status         string              `json:"status,omitzero"`
	SessionID      string              `json:"sessionId,omitzero"`
	Model          string              `json:"model,omitzero"`
	Effort         string              `json:"effort,omitzero"`
	AppliedEffort  string              `json:"appliedEffort,omitzero"`
	PermissionMode string              `json:"permissionMode,omitzero"`
	Context        *Context            `json:"context,omitzero"`
	NativeCompact  int                 `json:"nativeCompact,omitzero"`
	Limits         jsontext.Value      `json:"limits,omitzero"`
	Tasks          []Task              `json:"tasks"`
	Agents         int                 `json:"agents,omitzero"`
	Pending        []jsontext.Value    `json:"pending"`
	Exit           *Exit               `json:"exit,omitzero"`
	Schedule       *schedule.Task      `json:"schedule,omitzero"`
	Later          []schedule.Later    `json:"later,omitempty"`
	Sequences      []schedule.Sequence `json:"sequences,omitempty"`
}

type pendingRequest struct {
	id      string
	subtype string
	tool    string
	raw     jsontext.Value
}

type modelInfo struct {
	Value         string `json:"value"`
	ResolvedModel string `json:"resolvedModel"`
}

type reduced struct {
	snap    Snapshot
	init    jsontext.Value
	models  []modelInfo
	pending []pendingRequest
	tools   map[string]struct{}
}

type change struct {
	snapshot  bool
	settings  bool
	reset     bool
	toolsDone bool
	tokens    int64
	anchor    string
}

var agentTasks = []string{"local_agent", "local_workflow", "remote_agent", "in_process_teammate"}

var lenient = json.JoinOptions(jsontext.AllowInvalidUTF8(true), jsontext.AllowDuplicateNames(true))

func (r *reduced) reduce(kind string, line []byte) change {
	switch kind {
	case "system/session_state_changed":
		var m struct {
			State string `json:"state"`
		}
		if json.Unmarshal(line, &m, lenient) == nil && m.State != "" {
			r.snap.State = m.State
			if m.State == StateIdle {
				r.snap.Turn = false
			}
			return change{snapshot: true}
		}
	case "system/status":
		var m struct {
			Status         *string `json:"status"`
			PermissionMode string  `json:"permissionMode"`
		}
		if json.Unmarshal(line, &m, lenient) == nil {
			r.snap.Status = ""
			if m.Status != nil {
				r.snap.Status = *m.Status
			}
			return change{snapshot: true, settings: r.setPermissionMode(m.PermissionMode)}
		}
	case "system/init":
		var m struct {
			SessionID      string `json:"session_id"`
			Model          string `json:"model"`
			PermissionMode string `json:"permissionMode"`
		}
		if json.Unmarshal(line, &m, lenient) == nil {
			r.snap.Turn = true
			r.snap.SessionID = cmp.Or(m.SessionID, r.snap.SessionID)
			settings := r.resolveModel(m.Model)
			settings = r.setPermissionMode(m.PermissionMode) || settings
			return change{snapshot: true, settings: settings}
		}
	case "conversation_reset":
		var m struct {
			NewConversationID string `json:"new_conversation_id"`
		}
		if json.Unmarshal(line, &m, lenient) == nil {
			r.snap.SessionID = m.NewConversationID
			return change{snapshot: true, reset: true}
		}
	case "system/background_tasks_changed":
		var m struct {
			Tasks []Task `json:"tasks"`
		}
		if json.Unmarshal(line, &m, lenient) == nil {
			r.snap.Tasks = append([]Task{}, m.Tasks...)
			return change{snapshot: true}
		}
	case "result":
		clear(r.tools)
		if r.snap.Turn {
			r.snap.Turn = false
			return change{snapshot: true}
		}
	case "rate_limit_event":
		var m struct {
			Info jsontext.Value `json:"rate_limit_info"`
		}
		if json.Unmarshal(line, &m, lenient) == nil && len(m.Info) > 0 {
			r.snap.Limits = m.Info
			return change{snapshot: true}
		}
	case "assistant":
		return r.assistant(line)
	case "user":
		return change{toolsDone: r.toolResults(line)}
	}
	return change{}
}

func contentBlocks(raw jsontext.Value) []contentBlock {
	if raw.Kind() != '[' {
		return nil
	}
	var blocks []contentBlock
	json.Unmarshal(raw, &blocks, lenient)
	return blocks
}

func (r *reduced) toolResults(line []byte) bool {
	var m struct {
		ParentToolUseID *string `json:"parent_tool_use_id"`
		Message         struct {
			Content jsontext.Value `json:"content"`
		} `json:"message"`
	}
	if len(r.tools) == 0 || json.Unmarshal(line, &m, lenient) != nil || m.ParentToolUseID != nil {
		return false
	}
	for _, b := range contentBlocks(m.Message.Content) {
		delete(r.tools, b.ToolUseID)
	}
	return len(r.tools) == 0
}

func (r *reduced) assistant(line []byte) change {
	var m struct {
		UUID            string  `json:"uuid"`
		ParentToolUseID *string `json:"parent_tool_use_id"`
		Message         struct {
			Model   string         `json:"model"`
			Content jsontext.Value `json:"content"`
			Usage   struct {
				Input         int64 `json:"input_tokens"`
				CacheCreation int64 `json:"cache_creation_input_tokens"`
				CacheRead     int64 `json:"cache_read_input_tokens"`
				Output        int64 `json:"output_tokens"`
			} `json:"usage"`
		} `json:"message"`
	}
	if json.Unmarshal(line, &m, lenient) != nil || m.ParentToolUseID != nil || m.Message.Model == "<synthetic>" {
		return change{}
	}
	for _, b := range contentBlocks(m.Message.Content) {
		if b.Type == "tool_use" && !strings.Contains(b.ID, ":") {
			r.tools[b.ID] = struct{}{}
		}
	}
	u := m.Message.Usage
	return change{anchor: m.UUID, tokens: u.Input + u.CacheCreation + u.CacheRead + u.Output}
}

func (r *reduced) tasksRunning() bool {
	return slices.ContainsFunc(r.snap.Tasks, func(t Task) bool { return !t.Ambient })
}

func (r *reduced) onlyQuestions() bool {
	return len(r.pending) > 0 && !slices.ContainsFunc(r.pending, func(p pendingRequest) bool {
		return p.subtype != "elicitation" && p.tool != "AskUserQuestion"
	})
}

func (r *reduced) agentsRunning() bool {
	return len(r.agentIDs()) > 0
}

func (r *reduced) agentIDs() []string {
	var ids []string
	for _, t := range r.snap.Tasks {
		if !t.Ambient && slices.Contains(agentTasks, t.Type) {
			ids = append(ids, t.ID)
		}
	}
	return ids
}

func (r *reduced) setPermissionMode(mode string) bool {
	if mode == "" || mode == r.snap.PermissionMode {
		return false
	}
	r.snap.PermissionMode = mode
	return true
}

func (r *reduced) resolveModel(resolved string) bool {
	if resolved == "" {
		return false
	}
	alias := cmp.Or(r.snap.Model, "default")
	if alias == resolved || len(r.models) == 0 {
		return false
	}
	if slices.Contains(r.models, modelInfo{Value: alias, ResolvedModel: resolved}) {
		return false
	}
	for _, m := range r.models {
		if m.ResolvedModel == resolved && m.Value != "default" {
			r.snap.Model = m.Value
			return true
		}
	}
	return false
}

func (r *reduced) applyInit(reply jsontext.Value) {
	var m struct {
		Models         []modelInfo `json:"models"`
		PermissionMode string      `json:"current_permission_mode"`
	}
	if json.Unmarshal(reply, &m, lenient) != nil {
		return
	}
	r.init, r.models = reply, m.Models
	if r.snap.PermissionMode == "" {
		r.snap.PermissionMode = m.PermissionMode
	}
}

func (r *reduced) addPending(id, subtype, tool string, raw []byte) {
	r.pending = append(r.pending, pendingRequest{id: id, subtype: subtype, tool: tool, raw: jsontext.Value(raw)})
}

func (r *reduced) takePending(id string) (pendingRequest, bool) {
	i := slices.IndexFunc(r.pending, func(p pendingRequest) bool { return p.id == id })
	if i < 0 {
		return pendingRequest{}, false
	}
	p := r.pending[i]
	r.pending = slices.Delete(r.pending, i, i+1)
	return p, true
}

func (r *reduced) public() Snapshot {
	s := r.snap
	s.Tasks, s.Agents = slices.Clone(r.snap.Tasks), len(r.agentIDs())
	s.Schedule = cloneTask(r.snap.Schedule)
	s.Later = slices.Clone(r.snap.Later)
	s.Sequences = slices.Clone(r.snap.Sequences)
	s.Pending = make([]jsontext.Value, len(r.pending))
	for i, p := range r.pending {
		s.Pending[i] = p.raw
	}
	return s
}
