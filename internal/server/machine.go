package server

import (
	"cmp"
	"context"
	"errors"
	"log/slog"
	"net/http"
	"os/exec"
	"sync"
	"time"

	"github.com/tanq16/claudex/internal/accounts"
	"github.com/tanq16/claudex/internal/agy"
	"github.com/tanq16/claudex/internal/machine"
	"github.com/tanq16/claudex/internal/paths"
)

type agentStatus struct {
	Version string         `json:"version,omitzero"`
	Missing bool           `json:"missing,omitzero"`
	Error   string         `json:"error,omitzero"`
	Logins  []accountLogin `json:"logins,omitzero"`
}

type accountLogin struct {
	machine.Login
	Dir   string `json:"dir"`
	Label string `json:"label"`
	Error string `json:"error,omitzero"`
}

type machineView struct {
	Ports      []machine.Port `json:"ports"`
	PortsError string         `json:"portsError,omitzero"`
	Claude     agentStatus    `json:"claude"`
	Agy        agentStatus    `json:"agy"`
}

func (s *Server) handleMachine(r *http.Request) (any, error) {
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	var v machineView
	var wg sync.WaitGroup
	wg.Go(func() {
		defer logPanic()
		ports, err := machine.Ports(ctx)
		if err != nil {
			slog.Warn("failed to list listening ports", "err", err)
			v.PortsError = "lsof could not list the listening ports"
		}
		v.Ports = ports
	})
	wg.Go(func() {
		defer logPanic()
		v.Claude = agentVersion(ctx, "claude")
	})
	wg.Go(func() {
		defer logPanic()
		v.Agy = agentVersion(ctx, agy.Binary)
	})
	dirs := paths.DiscoverAccounts(s.cfg.Home)
	logins := make([]accountLogin, len(dirs))
	for i, dir := range dirs {
		logins[i] = accountLogin{Dir: s.abbrev(dir), Label: cmp.Or(accounts.Email(dir, s.defaultAccount), s.abbrev(dir))}
		wg.Go(func() {
			defer logPanic()
			login, err := machine.ClaudeLogin(ctx, accounts.Env(dir, s.defaultAccount))
			if err != nil {
				slog.Warn("failed to read the claude login state", "account", dir, "err", err)
				logins[i].Error = "claude auth status failed"
				return
			}
			logins[i].Login = login
		})
	}
	wg.Wait()
	if v.Claude.Version != "" {
		v.Claude.Logins = logins
	}
	return v, nil
}

func agentVersion(ctx context.Context, bin string) agentStatus {
	version, err := machine.Version(ctx, bin)
	if errors.Is(err, exec.ErrNotFound) {
		return agentStatus{Missing: true}
	}
	if err != nil {
		slog.Warn("failed to read an agent version", "bin", bin, "err", err)
		return agentStatus{Error: bin + " --version failed"}
	}
	return agentStatus{Version: version}
}
