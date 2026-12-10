package attached

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"fmt"
	"io"
	"maps"
	"os/exec"
	"strings"
	"syscall"
	"time"
)

type PlanWindow struct {
	Utilization float64   `json:"utilization"`
	ResetsAt    time.Time `json:"resets_at"`
}

type PlanUsage struct {
	Available bool
	FiveHour  *PlanWindow
	Weekly    *PlanWindow
}

func ProbeUsage(ctx context.Context, env []string, dir string) (PlanUsage, error) {
	claude, err := exec.LookPath("claude")
	if err != nil {
		return PlanUsage{}, err
	}
	cmd := exec.CommandContext(ctx, claude, "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--no-session-persistence", "--safe-mode")
	cmd.Dir = dir
	cmd.Env = environ(env)
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error { return syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL) }
	cmd.WaitDelay = drainGrace
	var stderr tail
	cmd.Stderr = &stderr
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return PlanUsage{}, err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return PlanUsage{}, err
	}
	if err := cmd.Start(); err != nil {
		return PlanUsage{}, err
	}

	lines := bufio.NewReaderSize(stdout, 64<<10)
	payload, askErr := ask(stdin, lines, "initialize", nil)
	if askErr == nil {
		payload, askErr = ask(stdin, lines, "get_usage", map[string]any{"skip_behaviors": true})
	}
	stdin.Close()
	io.Copy(io.Discard, lines)
	cmd.Wait()
	if err := ctx.Err(); err != nil {
		return PlanUsage{}, err
	}
	if askErr != nil {
		if out := strings.TrimSpace(stderr.String()); out != "" {
			return PlanUsage{}, fmt.Errorf("%w: %s", askErr, out)
		}
		return PlanUsage{}, askErr
	}

	var r struct {
		Available bool `json:"rate_limits_available"`
		Limits    *struct {
			FiveHour *PlanWindow `json:"five_hour"`
			SevenDay *PlanWindow `json:"seven_day"`
		} `json:"rate_limits"`
	}
	if err := json.Unmarshal(payload, &r, lenient); err != nil {
		return PlanUsage{}, err
	}
	u := PlanUsage{Available: r.Available && r.Limits != nil}
	if u.Available {
		u.FiveHour, u.Weekly = r.Limits.FiveHour, r.Limits.SevenDay
	}
	return u, nil
}

func ask(stdin io.Writer, lines *bufio.Reader, subtype string, fields map[string]any) (jsontext.Value, error) {
	req := map[string]any{"subtype": subtype}
	maps.Copy(req, fields)
	line, err := json.Marshal(map[string]any{"type": "control_request", "request_id": subtype, "request": req})
	if err != nil {
		return nil, err
	}
	if _, err := stdin.Write(append(line, '\n')); err != nil {
		return nil, err
	}
	for {
		line, err := lines.ReadBytes('\n')
		if line = bytes.TrimSpace(line); len(line) > 0 {
			var m struct {
				Type     string `json:"type"`
				Response struct {
					Subtype   string         `json:"subtype"`
					RequestID string         `json:"request_id"`
					Response  jsontext.Value `json:"response"`
					Error     string         `json:"error"`
				} `json:"response"`
			}
			if json.Unmarshal(line, &m, lenient) == nil && m.Type == "control_response" && m.Response.RequestID == subtype {
				if m.Response.Subtype == "error" {
					return nil, &RefusedError{Subtype: subtype, Message: m.Response.Error}
				}
				return m.Response.Response, nil
			}
		}
		if errors.Is(err, io.EOF) {
			return nil, fmt.Errorf("claude exited before answering %s", subtype)
		}
		if err != nil {
			return nil, err
		}
	}
}
