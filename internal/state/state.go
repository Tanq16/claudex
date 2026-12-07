package state

import (
	"encoding/json/v2"
	"errors"
	"fmt"
	"os"

	"github.com/tanq16/claudex/internal/fsutil"
	"github.com/tanq16/claudex/internal/schedule"
)

const AgentAntigravity = "antigravity"

type Project struct {
	Account    string         `json:"account"`
	Connectors bool           `json:"connectors"`
	LastActive int64          `json:"lastActive,omitzero"`
	Agent      string         `json:"agent,omitzero"`
	Attached   *Attached      `json:"attached,omitzero"`
	Schedule   *schedule.Task `json:"schedule,omitzero"`
}

type Attached struct {
	Model          string `json:"model,omitzero"`
	Effort         string `json:"effort,omitzero"`
	PermissionMode string `json:"permissionMode,omitzero"`
	PID            int    `json:"pid,omitzero"`
	StartedAt      int64  `json:"startedAt,omitzero"`
}

func (p Project) Antigravity() bool {
	return p.Agent == AgentAntigravity
}

type RemotePreset struct {
	Repo      string `json:"repo"`
	Path      string `json:"path,omitzero"`
	UpdatedAt int64  `json:"updatedAt"`
}

type State struct {
	Projects      map[string]Project      `json:"projects"`
	RemotePresets map[string]RemotePreset `json:"remotePresets"`
}

func Load(path string) (*State, error) {
	s := &State{}
	data, err := os.ReadFile(path)
	switch {
	case errors.Is(err, os.ErrNotExist):
	case err != nil:
		return nil, err
	default:
		if err := json.Unmarshal(data, s); err != nil {
			return nil, fmt.Errorf("%s is not valid JSON: %w", path, err)
		}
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
