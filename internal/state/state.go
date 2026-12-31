package state

import (
	"github.com/tanq16/claudex/internal/fsutil"
	"github.com/tanq16/claudex/internal/schedule"
)

const AgentAntigravity = "antigravity"

type Project struct {
	Account    string              `json:"account"`
	Connectors bool                `json:"connectors"`
	MCP        []string            `json:"mcp,omitempty"`
	LastActive int64               `json:"lastActive,omitzero"`
	Agent      string              `json:"agent,omitzero"`
	Attached   *Attached           `json:"attached,omitzero"`
	Schedule   *schedule.Task      `json:"schedule,omitzero"`
	Later      []schedule.Later    `json:"later,omitempty"`
	Sequences  []schedule.Sequence `json:"sequences,omitempty"`
	Compact    *schedule.Compact   `json:"compact,omitzero"`
}

type Attached struct {
	Model          string `json:"model,omitzero"`
	Effort         string `json:"effort,omitzero"`
	PermissionMode string `json:"permissionMode,omitzero"`
	PID            int    `json:"pid,omitzero"`
	StartedAt      int64  `json:"startedAt,omitzero"`
	Unread         bool   `json:"unread,omitzero"`
	Failed         bool   `json:"failed,omitzero"`
}

func (p Project) Antigravity() bool {
	return p.Agent == AgentAntigravity
}

type RemotePreset struct {
	Repo      string `json:"repo"`
	Path      string `json:"path,omitzero"`
	Branch    string `json:"branch,omitempty"`
	Pinned    bool   `json:"pinned,omitzero"`
	UpdatedAt int64  `json:"updatedAt"`
}

type State struct {
	Roots         []string                `json:"roots,omitempty"`
	Projects      map[string]Project      `json:"projects"`
	RemotePresets map[string]RemotePreset `json:"remotePresets"`
}

func Load(path string) (*State, error) {
	s := &State{}
	if err := fsutil.ReadJSON(path, s); err != nil {
		return nil, err
	}
	if s.Projects == nil {
		s.Projects = map[string]Project{}
	}
	if s.RemotePresets == nil {
		s.RemotePresets = map[string]RemotePreset{}
	}
	return s, nil
}

func (s *State) Save(path string) error {
	return fsutil.WriteJSON(path, s)
}
