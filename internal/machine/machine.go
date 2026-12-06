package machine

import (
	"cmp"
	"context"
	"encoding/json/v2"
	"errors"
	"os/exec"
	"slices"
	"strconv"
	"strings"
	"time"
)

type Port struct {
	Port      int      `json:"port"`
	Addresses []string `json:"addresses"`
	PID       int      `json:"pid"`
	Command   string   `json:"command"`
}

type Login struct {
	LoggedIn  bool      `json:"loggedIn"`
	ExpiresAt time.Time `json:"loginExpiresAt,omitzero"`
}

func Ports(ctx context.Context) ([]Port, error) {
	out, err := exec.CommandContext(ctx, "lsof", "-nP", "+c", "0", "-iTCP", "-sTCP:LISTEN", "-F", "pcn").Output()
	if err != nil {
		if e, ok := errors.AsType[*exec.ExitError](err); !ok || e.ExitCode() != 1 || len(out) > 0 {
			return nil, err
		}
	}
	type key struct{ pid, port int }
	found := map[key]*Port{}
	var pid int
	var command string
	for line := range strings.SplitSeq(string(out), "\n") {
		if line == "" {
			continue
		}
		v := line[1:]
		switch line[0] {
		case 'p':
			pid, _ = strconv.Atoi(v)
		case 'c':
			command = v
		case 'n':
			host, portText, ok := strings.CutLast(v, ":")
			port, err := strconv.Atoi(portText)
			if !ok || err != nil {
				continue
			}
			p := found[key{pid, port}]
			if p == nil {
				p = &Port{Port: port, PID: pid, Command: command}
				found[key{pid, port}] = p
			}
			if !slices.Contains(p.Addresses, host) {
				p.Addresses = append(p.Addresses, host)
			}
		}
	}
	ports := make([]Port, 0, len(found))
	for _, p := range found {
		ports = append(ports, *p)
	}
	slices.SortFunc(ports, func(a, b Port) int { return cmp.Or(cmp.Compare(a.Port, b.Port), cmp.Compare(a.PID, b.PID)) })
	return ports, nil
}

func Version(ctx context.Context, bin string) (string, error) {
	out, err := exec.CommandContext(ctx, bin, "--version").Output()
	if err != nil {
		return "", err
	}
	v, _, _ := strings.Cut(strings.TrimSpace(string(out)), " ")
	if v == "" {
		return "", errors.New("--version printed nothing")
	}
	return v, nil
}

func ClaudeLogin(ctx context.Context, env []string) (Login, error) {
	cmd := exec.CommandContext(ctx, "claude", "auth", "status", "--json")
	cmd.Env = env
	out, runErr := cmd.Output()
	var l Login
	if err := json.Unmarshal(out, &l); err != nil {
		return Login{}, cmp.Or(runErr, err)
	}
	return l, nil
}
