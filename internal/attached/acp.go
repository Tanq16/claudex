package attached

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"fmt"
	"io"
	"maps"
	"os"
	"os/exec"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/tanq16/claudex/internal/agy"
	"github.com/tanq16/claudex/internal/fsutil"
)

const (
	modeBypass     = "bypassPermissions"
	clearCommand   = "/clear"
	compactCommand = "/compact"
	proceedPrompt  = "Proceed with the plan."
	logTailBytes   = 64 << 10
	agyQuota       = "QUOTA_EXHAUSTED"
	agyOverflow    = "the input token count exceeds the maximum number of tokens allowed"
)

var (
	acpModes     = map[string]string{"default": "default", "acceptEdits": "accept-edits", "plan": "plan", "auto": "auto"}
	questionKey  = regexp.MustCompile(`^q(\d+)$`)
	cancelResult = map[string]map[string]any{
		"permission":  {"outcome": map[string]any{"outcome": "cancelled"}},
		"question":    {"action": "cancel"},
		"elicitation": {"action": "cancel"},
	}
)

type rpcError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

type rpcMessage struct {
	ID     jsontext.Value `json:"id"`
	Method string         `json:"method"`
	Params jsontext.Value `json:"params"`
	Result jsontext.Value `json:"result"`
	Error  *rpcError      `json:"error"`
}

type rpcReply struct {
	result jsontext.Value
	err    *rpcError
}

type acpChoice struct {
	Value string `json:"value"`
	Name  string `json:"name"`
}

type acpOption struct {
	ID           string      `json:"id"`
	CurrentValue string      `json:"currentValue"`
	Options      []acpChoice `json:"options"`
}

type slashCommand struct {
	Name        string `json:"name"`
	Description string `json:"description"`
}

type permOption struct {
	ID   string `json:"optionId"`
	Kind string `json:"kind"`
}

type acpQuestion struct {
	key    string
	other  string
	text   string
	multi  bool
	consts map[string]string
}

type acpRequest struct {
	rpcID     jsontext.Value
	kind      string
	options   []permOption
	questions []acpQuestion
}

type acpPlan struct {
	id      string
	content string
	path    string
}

type acpSession struct {
	cfg  Config
	ids  atomic.Uint64
	turn sync.Mutex

	waiting   map[string]chan rpcReply
	sessionID string
	closed    string
	bypass    bool
	mode      string
	planFrom  string
	failure   string
	options   []acpOption
	catalog   []agy.Model
	commands  []slashCommand
	requests  map[string]acpRequest
	tools     map[string]*acpTool
	text      strings.Builder
	thought   strings.Builder
	reply     string
	user      []any
	replaying bool
	prompting bool
	turnStart time.Time
	agents    []string
	plan      *acpPlan
}

func newACP(cfg Config) *acpSession {
	if cfg.MCP == nil {
		cfg.MCP = []any{}
	}
	return &acpSession{
		cfg:      cfg,
		waiting:  map[string]chan rpcReply{},
		bypass:   cfg.PermissionMode == modeBypass,
		mode:     "default",
		requests: map[string]acpRequest{},
		tools:    map[string]*acpTool{},
	}
}

func acpCommand(cfg Config) (*exec.Cmd, error) {
	bin, err := exec.LookPath(agy.Binary)
	if err != nil {
		return nil, err
	}
	args := []string{"acp", "--disable-telemetry"}
	if cfg.PermissionMode == modeBypass {
		args = append(args, "--dangerously-skip-permissions")
	}
	if cfg.LogFile != "" {
		args = append(args, "--log-file", cfg.LogFile)
	}
	cmd := exec.Command(bin, args...)
	cmd.Env = append(slices.Clone(cfg.Env), agy.NoAutoUpdate, "AGY_CLI_AUTO_COMPACT_OVERRIDE=100%")
	return cmd, nil
}

func (a *acpSession) claudexMode() string {
	if a.mode == "plan" {
		return "plan"
	}
	if a.bypass {
		return modeBypass
	}
	for k, v := range acpModes {
		if v == a.mode {
			return k
		}
	}
	return "default"
}

func idText(id jsontext.Value) string {
	var s string
	if id.Kind() == '"' && json.Unmarshal(id, &s) == nil {
		return s
	}
	return string(id)
}

func (s *Session) call(ctx context.Context, method string, params any) (jsontext.Value, error) {
	n := s.acp.ids.Add(1)
	key := strconv.FormatUint(n, 10)
	line, err := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": n, "method": method, "params": params})
	if err != nil {
		return nil, err
	}
	ch := make(chan rpcReply, 1)
	s.mu.Lock()
	s.acp.waiting[key] = ch
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		delete(s.acp.waiting, key)
		s.mu.Unlock()
	}()
	if err := s.enqueue(ctx, line); err != nil {
		return nil, err
	}
	select {
	case r := <-ch:
		if r.err != nil {
			return nil, &RefusedError{Subtype: method, Message: r.err.Message}
		}
		return r.result, nil
	case <-s.exited:
		return nil, ErrNotRunning
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

func (s *Session) rpcNotify(ctx context.Context, method string, params any) error {
	line, err := json.Marshal(map[string]any{"jsonrpc": "2.0", "method": method, "params": params})
	if err != nil {
		return err
	}
	return s.enqueue(ctx, line)
}

func (s *Session) rpcReply(ctx context.Context, id jsontext.Value, result any) error {
	line, err := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": id, "result": result})
	if err != nil {
		return err
	}
	return s.enqueue(ctx, line)
}

func (s *Session) rpcReject(id jsontext.Value, msg string) {
	line, err := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": id, "error": rpcError{Code: -32601, Message: msg}})
	if err == nil {
		s.enqueue(context.Background(), line)
	}
}

func (s *Session) acpReceive(line []byte) {
	var m rpcMessage
	if err := json.Unmarshal(line, &m, lenient); err != nil {
		s.report(LineUnreadable, err)
		return
	}
	switch {
	case m.Method == "" && len(m.ID) > 0:
		s.mu.Lock()
		ch, ok := s.acp.waiting[idText(m.ID)]
		s.mu.Unlock()
		if ok {
			ch <- rpcReply{result: m.Result, err: m.Error}
		}
	case m.Method == "session/update":
		s.acpUpdate(m.Params)
	case m.Method == "session/request_permission" && len(m.ID) > 0:
		s.acpPermission(m.ID, m.Params)
	case m.Method == "elicitation/create" && len(m.ID) > 0:
		s.acpElicitation(m.ID, m.Params)
	case len(m.ID) > 0:
		s.rpcReject(m.ID, "claudex does not handle "+m.Method)
	}
}

func (s *Session) acpStart() {
	ctx := context.Background()
	a := s.acp
	raw, err := s.call(ctx, "initialize", map[string]any{
		"protocolVersion": 1,
		"clientInfo":      map[string]any{"name": "claudex", "title": "claudex", "version": cmp.Or(a.cfg.ClientVersion, "dev")},
		"clientCapabilities": map[string]any{
			"fs":          map[string]any{"readTextFile": false, "writeTextFile": false},
			"terminal":    false,
			"elicitation": map[string]any{"form": map[string]any{}},
		},
	})
	if err != nil {
		s.acpFail(err)
		return
	}
	var init struct {
		AgentInfo struct {
			Version string `json:"version"`
		} `json:"agentInfo"`
	}
	json.Unmarshal(raw, &init, lenient)
	if !agy.Supported(init.AgentInfo.Version) {
		s.acpFail(fmt.Errorf("agy %s is older than %s; update agy and restart", cmp.Or(init.AgentInfo.Version, "of an unknown version"), agy.MinVersion))
		return
	}
	id := ""
	if a.cfg.Continue {
		if id, err = s.acpNewest(ctx); err != nil {
			s.acpFail(err)
			return
		}
	}
	if err := s.acpOpen(ctx, id, a.cfg.Model, a.cfg.Effort, a.cfg.PermissionMode); err != nil {
		s.acpFail(err)
		return
	}
	s.mu.Lock()
	if s.r.snap.State == StateStarting {
		s.r.snap.State = StateIdle
	}
	s.laterKickLocked()
	s.r.snap.Limits = s.host.cachedLimits()
	s.changedLocked()
	s.mu.Unlock()
	s.host.notify()
	s.host.persistLater()
	s.host.readUsage(true)
}

func (s *Session) acpNewest(ctx context.Context) (string, error) {
	raw, err := s.call(ctx, "session/list", map[string]any{})
	if err != nil {
		return "", err
	}
	var r struct {
		Sessions []struct {
			SessionID string `json:"sessionId"`
			Cwd       string `json:"cwd"`
			UpdatedAt string `json:"updatedAt"`
		} `json:"sessions"`
	}
	if err := json.Unmarshal(raw, &r, lenient); err != nil {
		return "", err
	}
	dir := s.acp.cfg.Dir
	id, newest := "", ""
	for _, c := range r.Sessions {
		if c.Cwd != dir && fsutil.Resolve(c.Cwd) != dir {
			continue
		}
		if id == "" || c.UpdatedAt > newest {
			id, newest = c.SessionID, c.UpdatedAt
		}
	}
	return id, nil
}

func (s *Session) acpOpen(ctx context.Context, id, model, effort, mode string) error {
	a := s.acp
	method, params := "session/new", map[string]any{"cwd": a.cfg.Dir, "mcpServers": a.cfg.MCP}
	if id != "" {
		method, params["sessionId"] = "session/load", id
	}
	s.mu.Lock()
	a.replaying = id != ""
	s.mu.Unlock()
	raw, err := s.call(ctx, method, params)
	s.mu.Lock()
	s.acpFlushLocked()
	if a.replaying {
		a.replaying = false
		s.log.renew(time.Now())
	}
	if err != nil {
		s.mu.Unlock()
		return err
	}
	var r struct {
		SessionID string `json:"sessionId"`
		Models    struct {
			Available []agy.Entry `json:"availableModels"`
		} `json:"models"`
		ConfigOptions []acpOption `json:"configOptions"`
		Modes         struct {
			Current string `json:"currentModeId"`
		} `json:"modes"`
	}
	json.Unmarshal(raw, &r, lenient)
	a.sessionID = cmp.Or(r.SessionID, id)
	s.r.snap.SessionID = a.sessionID
	if len(r.Models.Available) > 0 {
		a.catalog = agy.Group(r.Models.Available)
	}
	a.mode = cmp.Or(r.Modes.Current, "default")
	s.acpApplyOptionsLocked(r.ConfigOptions)
	known := s.acpHasModelLocked(model)
	s.mu.Unlock()

	if model != "" && known {
		if err := s.acpSetModel(ctx, model); err != nil {
			s.report(SettingsRefreshFailed, err)
		}
	}
	if effort != "" {
		s.mu.Lock()
		apply := effort != s.r.snap.Effort && s.acpOffersLocked(effort)
		s.mu.Unlock()
		if apply {
			if err := s.acpSetOption(ctx, "thought_level", effort); err != nil {
				s.report(SettingsRefreshFailed, err)
			}
		}
	}
	if target := acpModes[mode]; target != "" && target != "default" {
		if err := s.acpSwitchMode(ctx, target); err != nil {
			s.report(SettingsRefreshFailed, err)
		}
	}
	return nil
}

func (s *Session) acpHasModelLocked(model string) bool {
	for _, o := range s.acp.options {
		if o.ID == "model" {
			return slices.ContainsFunc(o.Options, func(v acpChoice) bool { return v.Value == model })
		}
	}
	return slices.ContainsFunc(s.acp.catalog, func(m agy.Model) bool { return m.Value == model })
}

func (s *Session) acpOffersLocked(effort string) bool {
	return slices.ContainsFunc(s.acp.options, func(o acpOption) bool {
		return o.ID == "thought_level" && slices.ContainsFunc(o.Options, func(v acpChoice) bool { return v.Value == effort })
	})
}

func (s *Session) acpApplyOptionsLocked(opts []acpOption) {
	if len(opts) == 0 {
		return
	}
	a := s.acp
	a.options = opts
	effort := ""
	for _, o := range opts {
		switch o.ID {
		case "model":
			s.r.snap.Model = o.CurrentValue
		case "thought_level":
			effort = o.CurrentValue
		case "mode":
			s.acpModeLocked(o.CurrentValue)
		}
	}
	s.r.snap.Effort, s.r.snap.AppliedEffort = effort, effort
	s.acpInitLocked()
	s.changedLocked()
}

func (s *Session) acpModeLocked(mode string) {
	a := s.acp
	if mode == "" {
		return
	}
	if mode == "plan" && a.mode != "plan" {
		a.planFrom = a.mode
	}
	a.mode = mode
	s.r.snap.PermissionMode = a.claudexMode()
	s.changedLocked()
}

func (s *Session) acpInitLocked() {
	a := s.acp
	efforts := map[string][]string{}
	labels := map[string]string{}
	var order []string
	for _, m := range a.catalog {
		efforts[m.Value], labels[m.Value] = m.Efforts, m.Label
		order = append(order, m.Value)
	}
	for _, o := range a.options {
		switch o.ID {
		case "model":
			order = order[:0]
			for _, v := range o.Options {
				order = append(order, v.Value)
				labels[v.Value] = cmp.Or(v.Name, labels[v.Value])
			}
		case "thought_level":
			levels := []string{}
			for _, v := range o.Options {
				levels = append(levels, v.Value)
			}
			efforts[s.r.snap.Model] = levels
		}
	}
	models := make([]map[string]any, 0, len(order))
	for _, v := range order {
		levels := efforts[v]
		if levels == nil {
			levels = []string{}
		}
		models = append(models, map[string]any{"value": v, "displayName": cmp.Or(labels[v], v), "description": "", "supportedEffortLevels": levels})
	}
	commands := append(slices.Clone(a.commands), slashCommand{Name: "clear", Description: "Start a new conversation"})
	if init, err := json.Marshal(map[string]any{"models": models, "commands": commands}); err == nil {
		s.r.init = init
	}
}

func (s *Session) acpFail(err error) {
	if errors.Is(err, ErrNotRunning) {
		return
	}
	msg := err.Error()
	if strings.Contains(msg, "Authentication required") {
		msg = "agy is not signed in. Sign in by running agy once in a terminal, then restart."
	}
	s.mu.Lock()
	s.acp.failure = msg
	s.mu.Unlock()
	syscall.Kill(-s.cmd.Process.Pid, syscall.SIGTERM)
}

func (s *Session) acpExit(exit *Exit) {
	s.mu.Lock()
	failure := s.acp.failure
	s.mu.Unlock()
	if failure != "" {
		exit.Error, exit.Stderr = failure, failure
		return
	}
	if exit.Stderr == "" {
		exit.Stderr = logErrors(s.acp.cfg.LogFile)
	}
}

func logErrors(path string) string {
	f, err := os.Open(path)
	if err != nil {
		return ""
	}
	defer f.Close()
	if info, err := f.Stat(); err == nil && info.Size() > logTailBytes {
		f.Seek(-logTailBytes, io.SeekEnd)
	}
	data, err := io.ReadAll(f)
	if err != nil {
		return ""
	}
	var kept []string
	for line := range strings.SplitSeq(string(data), "\n") {
		if len(line) > 1 && (line[0] == 'E' || line[0] == 'F') && line[1] >= '0' && line[1] <= '9' {
			kept = append(kept, line)
		}
	}
	out := strings.Join(kept, "\n")
	if len(out) > stderrTail {
		out = out[len(out)-stderrTail:]
	}
	return strings.ToValidUTF8(out, "�")
}

func (s *Session) acpPrompt(text string, blocks []any) {
	s.background(func() {
		s.acp.turn.Lock()
		defer s.acp.turn.Unlock()
		if strings.TrimSpace(text) == clearCommand && len(blocks) == 0 {
			s.acpClear()
			return
		}
		s.acpTurn(text, blocks)
	})
}

func acpBlocks(text string, blocks []any) []any {
	if len(blocks) == 0 {
		return []any{map[string]any{"type": "text", "text": text}}
	}
	out := []any{}
	for _, b := range blocks {
		m, _ := b.(map[string]any)
		switch m["type"] {
		case "image":
			src, _ := m["source"].(map[string]any)
			out = append(out, map[string]any{"type": "image", "mimeType": src["media_type"], "data": src["data"]})
		case "text":
			out = append(out, map[string]any{"type": "text", "text": m["text"]})
		}
	}
	return out
}

func (s *Session) acpTurn(text string, blocks []any) {
	a := s.acp
	s.mu.Lock()
	s.acpWithdrawPlanLocked()
	s.acpBeginLocked()
	compactFrom := int64(-1)
	if strings.TrimSpace(text) == compactCommand && s.r.snap.Context != nil {
		compactFrom = s.r.snap.Context.TotalTokens
	}
	sid := a.sessionID
	s.mu.Unlock()
	s.host.notify()

	raw, err := s.call(context.Background(), "session/prompt", map[string]any{"sessionId": sid, "prompt": acpBlocks(text, blocks)})
	if errors.Is(err, ErrNotRunning) {
		return
	}
	s.mu.Lock()
	s.acpEndLocked(raw, err, compactFrom)
	s.mu.Unlock()
	s.host.notify()
}

func (s *Session) acpBeginLocked() {
	a := s.acp
	a.prompting, a.turnStart, a.agents, a.reply = true, time.Now(), nil, ""
	s.acpEmitLocked("system/init", map[string]any{"type": "system", "subtype": "init", "session_id": a.sessionID, "model": s.r.snap.Model})
	s.acpSettleLocked()
}

func (s *Session) acpEndLocked(raw jsontext.Value, err error, compactFrom int64) {
	a := s.acp
	s.acpFlushLocked()
	for _, id := range a.agents {
		s.acpEmitLocked("system/task_notification", map[string]any{"type": "system", "subtype": "task_notification", "task_id": id, "tool_use_id": id, "status": "completed"})
	}
	a.agents = nil
	var r struct {
		StopReason string `json:"stopReason"`
		Usage      struct {
			InputTokens  int64 `json:"inputTokens"`
			OutputTokens int64 `json:"outputTokens"`
		} `json:"usage"`
	}
	json.Unmarshal(raw, &r, lenient)
	subtype, reply := "success", a.reply
	exhausted, reset := false, time.Time{}
	switch {
	case err != nil:
		s.acpWarnLocked(err.Error())
		subtype, reply = "error_during_execution", err.Error()
		if strings.Contains(err.Error(), agyQuota) {
			exhausted, reset = true, quotaReset(err.Error(), time.Now())
		}
	case r.StopReason == "cancelled":
		s.acpUserTextLocked("[Request interrupted by user]")
		subtype = "error_during_execution"
	case r.StopReason == "refusal":
		s.acpWarnLocked("The model refused the request, or the account is out of quota.")
		subtype = "error_during_execution"
		exhausted = true
	case r.StopReason == "max_tokens":
		s.acpWarnLocked("The reply stopped at the output token limit.")
		subtype = "error_during_execution"
	case r.StopReason == "max_turn_requests":
		subtype = "error_max_turns"
	case compactFrom >= 0 && s.r.snap.Context != nil:
		s.acpEmitLocked("system/compact_boundary", map[string]any{"type": "system", "subtype": "compact_boundary", "compact_metadata": map[string]any{"trigger": "manual", "pre_tokens": compactFrom, "post_tokens": s.r.snap.Context.TotalTokens}})
	}
	s.acpEmitLocked("result", map[string]any{
		"type":        "result",
		"subtype":     subtype,
		"is_error":    subtype != "success",
		"num_turns":   1,
		"duration_ms": time.Since(a.turnStart).Milliseconds(),
		"session_id":  a.sessionID,
		"result":      reply,
		"usage":       map[string]any{"input_tokens": r.Usage.InputTokens, "output_tokens": r.Usage.OutputTokens},
	})
	a.prompting = false
	if a.plan != nil && subtype == "success" {
		s.acpPlanCardLocked(a.plan)
	}
	a.plan = nil
	s.acpSettleLocked()
	if exhausted {
		s.background(func() { s.host.quotaExhausted(reset) })
		return
	}
	if subtype == "success" {
		s.background(s.host.quotaRecovered)
	}
	s.host.readUsage(false)
}

func (s *Session) acpWarnLocked(msg string) {
	s.acpEmitLocked("system/informational", map[string]any{"type": "system", "subtype": "informational", "level": "warning", "content": msg})
}

func (s *Session) acpClear() {
	a := s.acp
	ctx := context.Background()
	s.mu.Lock()
	s.acpWithdrawPlanLocked()
	s.acpBeginLocked()
	old := a.sessionID
	model, effort, mode := s.r.snap.Model, s.r.snap.Effort, a.claudexMode()
	s.mu.Unlock()
	s.host.notify()

	if _, err := s.call(ctx, "session/close", map[string]any{"sessionId": old}); errors.Is(err, ErrNotRunning) {
		return
	}
	s.mu.Lock()
	a.closed = old
	clear(a.tools)
	s.mu.Unlock()
	err := s.acpOpen(ctx, "", model, effort, mode)
	if errors.Is(err, ErrNotRunning) {
		return
	}
	s.mu.Lock()
	defer func() {
		s.mu.Unlock()
		s.host.notify()
		s.host.persistLater()
	}()
	subtype := "success"
	if err != nil {
		s.acpWarnLocked("Starting a new conversation failed: " + err.Error())
		subtype = "error_during_execution"
	} else {
		s.acpEmitLocked("conversation_reset", map[string]any{"type": "conversation_reset", "new_conversation_id": a.sessionID})
	}
	s.acpEmitLocked("result", map[string]any{"type": "result", "subtype": subtype, "is_error": err != nil, "num_turns": 0, "duration_ms": time.Since(a.turnStart).Milliseconds(), "session_id": a.sessionID})
	a.prompting = false
	s.acpSettleLocked()
}

func (s *Session) acpSettleLocked() {
	if !s.running() || s.r.snap.State == StateStarting {
		return
	}
	want := StateIdle
	if s.acp.prompting {
		want = StateRunning
	}
	if len(s.r.pending) > 0 {
		want = StateRequiresAction
	}
	if want != s.r.snap.State {
		s.acpEmitLocked("system/session_state_changed", map[string]any{"type": "system", "subtype": "session_state_changed", "state": want})
	}
}

func (s *Session) acpRequestLocked(rid, subtype, tool string, request map[string]any, req acpRequest) {
	line, err := json.Marshal(map[string]any{"type": "control_request", "request_id": rid, "request": request})
	if err != nil {
		return
	}
	s.acp.requests[rid] = req
	s.r.addPending(rid, subtype, tool, line)
	s.publishLocked(s.log.append("message", line, ""))
	s.changedLocked()
	s.acpSettleLocked()
}

func (s *Session) acpPermission(id, params jsontext.Value) {
	var p struct {
		ToolCall acpUpdate    `json:"toolCall"`
		Options  []permOption `json:"options"`
	}
	if err := json.Unmarshal(params, &p, lenient); err != nil {
		s.report(LineUnreadable, err)
		return
	}
	call := p.ToolCall
	s.mu.Lock()
	t := s.acp.tools[call.ToolCallID]
	if t == nil {
		s.acpToolLocked(call)
		t = s.acp.tools[call.ToolCallID]
	}
	name, input := call.Name, map[string]any{}
	if t != nil && t.name != "" {
		name, input = t.name, t.input
	}
	request := map[string]any{"subtype": "can_use_tool", "tool_name": name, "input": input, "tool_use_id": call.ToolCallID}
	if slices.ContainsFunc(p.Options, func(o permOption) bool { return o.Kind == "allow_always" }) {
		request["permission_suggestions"] = []any{map[string]any{"type": "addRules", "behavior": "allow", "destination": "session", "rules": []any{map[string]any{"toolName": name}}}}
	}
	if child, _, ok := strings.Cut(call.ToolCallID, ":"); ok {
		request["agent_id"] = child
	}
	s.acpRequestLocked("acp-"+idText(id), "can_use_tool", name, request, acpRequest{rpcID: id, kind: "permission", options: p.Options})
	s.mu.Unlock()
	s.host.notify()
}

type elicitChoice struct {
	Const string `json:"const"`
	Title string `json:"title"`
}

type elicitProp struct {
	Type  string         `json:"type"`
	Title string         `json:"title"`
	OneOf []elicitChoice `json:"oneOf"`
	Items struct {
		AnyOf []elicitChoice `json:"anyOf"`
		OneOf []elicitChoice `json:"oneOf"`
	} `json:"items"`
}

func (s *Session) acpElicitation(id, params jsontext.Value) {
	var p struct {
		ToolCallID string         `json:"toolCallId"`
		Mode       string         `json:"mode"`
		Message    string         `json:"message"`
		URL        string         `json:"url"`
		Schema     jsontext.Value `json:"requestedSchema"`
	}
	if err := json.Unmarshal(params, &p, lenient); err != nil {
		s.report(LineUnreadable, err)
		return
	}
	rid := "acp-" + idText(id)
	s.mu.Lock()
	defer func() {
		s.mu.Unlock()
		s.host.notify()
	}()
	if t := s.acp.tools[p.ToolCallID]; t != nil && t.question {
		var schema struct {
			Properties map[string]elicitProp `json:"properties"`
		}
		json.Unmarshal(p.Schema, &schema, lenient)
		questions, input := askQuestions(schema.Properties)
		s.acpRequestLocked(rid, "can_use_tool", "AskUserQuestion", map[string]any{"subtype": "can_use_tool", "tool_name": "AskUserQuestion", "input": map[string]any{"questions": input}, "tool_use_id": p.ToolCallID}, acpRequest{rpcID: id, kind: "question", questions: questions})
		return
	}
	request := map[string]any{"subtype": "elicitation", "mode": cmp.Or(p.Mode, "form"), "message": p.Message, "title": "Antigravity"}
	if len(p.Schema) > 0 {
		request["requested_schema"] = p.Schema
	}
	if p.URL != "" {
		request["url"] = p.URL
	}
	s.acpRequestLocked(rid, "elicitation", "", request, acpRequest{rpcID: id, kind: "elicitation"})
}

func askQuestions(props map[string]elicitProp) ([]acpQuestion, []any) {
	var questions []acpQuestion
	for key, prop := range props {
		m := questionKey.FindStringSubmatch(key)
		if m == nil {
			continue
		}
		choices := slices.Concat(prop.OneOf, prop.Items.AnyOf, prop.Items.OneOf)
		q := acpQuestion{key: key, text: prop.Title, multi: prop.Type == "array", consts: map[string]string{}}
		if _, ok := props[key+"_other"]; ok {
			q.other = key + "_other"
		}
		for _, c := range choices {
			q.consts[c.Title] = c.Const
		}
		questions = append(questions, q)
	}
	number := func(q acpQuestion) int {
		n, _ := strconv.Atoi(strings.TrimPrefix(q.key, "q"))
		return n
	}
	slices.SortFunc(questions, func(a, b acpQuestion) int { return cmp.Compare(number(a), number(b)) })
	input := make([]any, 0, len(questions))
	for _, q := range questions {
		prop := props[q.key]
		options := []any{}
		for _, c := range slices.Concat(prop.OneOf, prop.Items.AnyOf, prop.Items.OneOf) {
			options = append(options, map[string]any{"label": c.Title})
		}
		input = append(input, map[string]any{"question": q.text, "options": options, "multiSelect": q.multi})
	}
	return questions, input
}

func (s *Session) acpPlanCardLocked(p *acpPlan) {
	request := map[string]any{"subtype": "can_use_tool", "tool_name": "ExitPlanMode", "input": map[string]any{"plan": p.content, "planFilePath": p.path}, "tool_use_id": p.id}
	s.acpRequestLocked("plan-"+p.id, "can_use_tool", "ExitPlanMode", request, acpRequest{kind: "plan"})
}

func (s *Session) acpWithdrawPlanLocked() {
	for rid, req := range s.acp.requests {
		if req.kind != "plan" {
			continue
		}
		delete(s.acp.requests, rid)
		if _, ok := s.r.takePending(rid); ok {
			s.acpWithdrawnLocked(rid)
		}
	}
}

func (s *Session) acpWithdrawnLocked(rid string) {
	data, _ := json.Marshal(map[string]any{"request_id": rid, "cancelled": true})
	s.publishLocked(s.log.append("approval", data, ""))
	s.changedLocked()
}

func (s *Session) acpAnswer(ctx context.Context, id string, payload jsontext.Value) error {
	s.mu.Lock()
	req, ok := s.acp.requests[id]
	delete(s.acp.requests, id)
	s.mu.Unlock()
	if !ok {
		return ErrNoRequest
	}
	var a struct {
		Behavior     string `json:"behavior"`
		Message      string `json:"message"`
		Action       string `json:"action"`
		Content      any    `json:"content"`
		UpdatedInput struct {
			Answers map[string]string `json:"answers"`
		} `json:"updatedInput"`
		UpdatedPermissions []any `json:"updatedPermissions"`
	}
	if err := json.Unmarshal(payload, &a, lenient); err != nil {
		return fmt.Errorf("%w: %v", ErrBadAnswer, err)
	}
	switch req.kind {
	case "permission":
		kinds := []string{"reject_once", "reject_always"}
		if a.Behavior == "allow" {
			kinds = []string{"allow_once", "allow_always"}
			if len(a.UpdatedPermissions) > 0 {
				kinds = []string{"allow_always", "allow_once"}
			}
		}
		for _, k := range kinds {
			if i := slices.IndexFunc(req.options, func(o permOption) bool { return o.Kind == k }); i >= 0 {
				return s.rpcReply(ctx, req.rpcID, map[string]any{"outcome": map[string]any{"outcome": "selected", "optionId": req.options[i].ID}})
			}
		}
		return s.rpcReply(ctx, req.rpcID, cancelResult["permission"])
	case "question":
		if a.Behavior != "allow" {
			return s.rpcReply(ctx, req.rpcID, map[string]any{"action": "decline"})
		}
		return s.rpcReply(ctx, req.rpcID, map[string]any{"action": "accept", "content": answerContent(req.questions, a.UpdatedInput.Answers)})
	case "elicitation":
		result := map[string]any{"action": a.Action}
		if a.Action == "accept" && a.Content != nil {
			result["content"] = a.Content
		}
		return s.rpcReply(ctx, req.rpcID, result)
	case "plan":
		if a.Behavior == "allow" {
			s.background(s.acpPlanApproved)
		} else {
			s.background(func() { s.acpQueued(cmp.Or(a.Message, "Keep planning.")) })
		}
	}
	return nil
}

func answerContent(questions []acpQuestion, answers map[string]string) map[string]any {
	content := map[string]any{}
	for _, q := range questions {
		picked, rest := []string{}, []string{}
		parts := strings.Split(answers[q.text], ", ")
		for i := 0; i < len(parts); {
			j := len(parts)
			for ; j > i; j-- {
				if c, ok := q.consts[strings.Join(parts[i:j], ", ")]; ok {
					picked = append(picked, c)
					break
				}
			}
			if j > i {
				i = j
				continue
			}
			if part := strings.TrimSpace(parts[i]); part != "" {
				rest = append(rest, part)
			}
			i++
		}
		switch {
		case q.multi:
			content[q.key] = picked
		case len(picked) > 0:
			content[q.key] = picked[0]
		}
		if len(rest) > 0 && q.other != "" {
			content[q.other] = strings.Join(rest, ", ")
		}
	}
	return content
}

func (s *Session) acpQueued(text string) {
	s.acp.turn.Lock()
	defer s.acp.turn.Unlock()
	s.acpTurn(text, nil)
}

func (s *Session) acpPlanApproved() {
	s.mu.Lock()
	from := s.acp.planFrom
	s.mu.Unlock()
	if from == "" || from == "plan" {
		from = "default"
	}
	if err := s.acpSwitchMode(context.Background(), from); err != nil && !errors.Is(err, ErrNotRunning) {
		s.report(SettingsRefreshFailed, err)
	}
	s.acpQueued(proceedPrompt)
}

func (s *Session) acpInterrupt(ctx context.Context) (jsontext.Value, error) {
	type pendingReply struct {
		id     jsontext.Value
		result any
	}
	var replies []pendingReply
	s.mu.Lock()
	prompting, sid := s.acp.prompting, s.acp.sessionID
	for _, rid := range slices.Sorted(maps.Keys(s.acp.requests)) {
		req := s.acp.requests[rid]
		delete(s.acp.requests, rid)
		if _, ok := s.r.takePending(rid); !ok {
			continue
		}
		s.acpWithdrawnLocked(rid)
		if req.rpcID != nil {
			replies = append(replies, pendingReply{req.rpcID, cancelResult[req.kind]})
		}
	}
	s.acpSettleLocked()
	s.mu.Unlock()
	s.host.notify()
	for _, r := range replies {
		s.rpcReply(ctx, r.id, r.result)
	}
	if prompting {
		if err := s.rpcNotify(ctx, "session/cancel", map[string]any{"sessionId": sid}); err != nil {
			return nil, err
		}
	}
	return jsontext.Value("{}"), nil
}

func (s *Session) acpSetOption(ctx context.Context, id, value string) error {
	s.mu.Lock()
	sid := s.acp.sessionID
	s.mu.Unlock()
	raw, err := s.call(ctx, "session/set_config_option", map[string]any{"sessionId": sid, "configId": id, "value": value})
	if err != nil {
		return err
	}
	var r struct {
		ConfigOptions []acpOption `json:"configOptions"`
	}
	json.Unmarshal(raw, &r, lenient)
	s.mu.Lock()
	s.acpApplyOptionsLocked(r.ConfigOptions)
	s.mu.Unlock()
	s.host.notify()
	s.host.persistLater()
	return nil
}

func (s *Session) acpSetModel(ctx context.Context, model string) error {
	s.mu.Lock()
	effort := s.r.snap.Effort
	s.mu.Unlock()
	if err := s.acpSetOption(ctx, "model", model); err != nil {
		return err
	}
	s.mu.Lock()
	restore := effort != "" && effort != s.r.snap.Effort && s.acpOffersLocked(effort)
	s.mu.Unlock()
	if restore {
		return s.acpSetOption(ctx, "thought_level", effort)
	}
	return nil
}

func (s *Session) acpSetMode(ctx context.Context, mode string) error {
	target, known := acpModes[mode]
	if !known && mode != modeBypass {
		return fmt.Errorf("%w: %s is not a permission mode", ErrBadAnswer, mode)
	}
	s.mu.Lock()
	bypass := s.acp.bypass
	s.mu.Unlock()
	switch {
	case mode == "plan":
	case mode == modeBypass && bypass:
		target = "default"
	case (mode == modeBypass) != bypass:
		return ErrNeedsRestart
	}
	return s.acpSwitchMode(ctx, target)
}

func (s *Session) acpSwitchMode(ctx context.Context, target string) error {
	s.mu.Lock()
	sid, current := s.acp.sessionID, s.acp.mode
	s.mu.Unlock()
	if target != current {
		if _, err := s.call(ctx, "session/set_mode", map[string]any{"sessionId": sid, "modeId": target}); err != nil {
			return err
		}
	}
	s.mu.Lock()
	s.acpModeLocked(target)
	s.mu.Unlock()
	s.host.notify()
	s.host.persistLater()
	return nil
}

func (s *Session) acpEmitLocked(kind string, m map[string]any) {
	m["timestamp"] = time.Now().UTC().Format(time.RFC3339Nano)
	line, err := json.Marshal(m)
	if err != nil {
		return
	}
	if kind == "user" && bytes.Contains(line, []byte(`"base64"`)) {
		if rewritten, err := s.host.images.Rewrite(line); err != nil {
			s.report(ImageNotStored, err)
		} else {
			line = rewritten
		}
	}
	s.ingestLocked(kind, line)
	if kind == "result" {
		s.background(func() { s.turnEnded(line) })
	}
}
