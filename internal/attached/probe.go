package attached

import (
	"bufio"
	"context"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"fmt"
	"io"
	"os/exec"
	"strings"
	"syscall"
	"time"
)

type planWindow struct {
	Utilization float64   `json:"utilization"`
	ResetsAt    time.Time `json:"resets_at"`
}

func (w *planWindow) window() *LimitWindow {
	if w == nil {
		return nil
	}
	return &LimitWindow{Utilization: w.Utilization / 100, ResetsAt: unixOrZero(w.ResetsAt)}
}

type PlanUsage struct {
	Available bool
	FiveHour  *LimitWindow
	Weekly    *LimitWindow
}

func ProbeUsage(ctx context.Context, env []string, dir string) (PlanUsage, error) {
	claude, err := exec.LookPath("claude")
	if err != nil {
		return PlanUsage{}, err
	}
	cmd := exec.CommandContext(ctx, claude, streamArgs("--no-session-persistence", "--safe-mode")...)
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
			FiveHour *planWindow `json:"five_hour"`
			SevenDay *planWindow `json:"seven_day"`
		} `json:"rate_limits"`
	}
	if err := json.Unmarshal(payload, &r, lenient); err != nil {
		return PlanUsage{}, err
	}
	u := PlanUsage{Available: r.Available && r.Limits != nil}
	if u.Available {
		u.FiveHour, u.Weekly = r.Limits.FiveHour.window(), r.Limits.SevenDay.window()
	}
	return u, nil
}

func ask(stdin io.Writer, lines *bufio.Reader, subtype string, fields map[string]any) (jsontext.Value, error) {
	line, err := controlRequest(subtype, subtype, fields)
	if err != nil {
		return nil, err
	}
	if _, err := stdin.Write(append(line, '\n')); err != nil {
		return nil, err
	}
	for {
		line, err := lines.ReadBytes('\n')
		if id, r, ok := controlResponse(line); ok && id == subtype {
			return r.unpack(subtype)
		}
		if errors.Is(err, io.EOF) {
			return nil, fmt.Errorf("claude exited before answering %s", subtype)
		}
		if err != nil {
			return nil, err
		}
	}
}
