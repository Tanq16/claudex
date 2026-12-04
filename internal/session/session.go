package session

import (
	"encoding/json/v2"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"time"
)

func connectorsSettings() string {
	data, _ := json.Marshal(map[string]any{
		"env": map[string]string{"ENABLE_CLAUDEAI_MCP_SERVERS": "true"},
	})
	return string(data)
}

func SharedArgs(connectors bool, pluginDir string) []string {
	var args []string
	if connectors {
		args = append(args, "--settings", connectorsSettings())
	}
	if pluginDir != "" {
		args = append(args, "--plugin-dir", pluginDir)
	}
	return args
}

func StartTimes(pids []int) map[int]time.Time {
	times := map[int]time.Time{}
	if len(pids) == 0 {
		return times
	}
	list := make([]string, len(pids))
	for i, pid := range pids {
		list[i] = strconv.Itoa(pid)
	}
	cmd := exec.Command("ps", "-o", "pid=,lstart=", "-p", strings.Join(list, ","))
	cmd.Env = append(os.Environ(), "LC_ALL=C")
	out, _ := cmd.Output()
	for line := range strings.Lines(string(out)) {
		fields := strings.Fields(line)
		if len(fields) < 6 {
			continue
		}
		pid, err := strconv.Atoi(fields[0])
		if err != nil {
			continue
		}
		t, err := time.ParseInLocation("Mon Jan _2 15:04:05 2006", strings.Join(fields[1:], " "), time.Local)
		if err == nil {
			times[pid] = t
		}
	}
	return times
}
