package attached

import (
	"bufio"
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
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
	"uuid"

	"github.com/tanq16/claudex/internal/agy"
	"github.com/tanq16/claudex/internal/schedule"
)

const (
	stopGrace      = 5 * time.Second
	drainGrace     = 3 * time.Second
	stderrTail     = 8 << 10
	contextTimeout = 30 * time.Second
	thinkingEvery  = time.Second
	nativeCompact  = 90
)

var (
	ErrRunning      = errors.New("an attached session is already running")
	ErrNotRunning   = errors.New("no attached session is running")
	ErrNoRequest    = errors.New("no such pending request")
	ErrBadAnswer    = errors.New("invalid answer")
	ErrUnsupported  = errors.New("Antigravity sessions do not support this")
	ErrNeedsRestart = errors.New("the change needs a restart")
)

type RefusedError struct {
	Subtype string
	Message string
}

func (e *RefusedError) Error() string { return e.Subtype + ": " + e.Message }

var ignored = map[string]bool{
	"hook_started":             true,
	"hook_progress":            true,
	"hook_response":            true,
	"plugin_install":           true,
	"worker_shutting_down":     true,
	"mirror_error":             true,
	"control_request_progress": true,
	"files_persisted":          true,
}

var (
	stripped  = []string{"CLAUDECODE", "CLAUDE_CODE_CHILD_SESSION", "CLAUDE_CODE_ENTRYPOINT"}
	claudeEnv = []string{"CLAUDE_CODE_ENTRYPOINT=claudex", "CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS=1"}
	agyEnv    = []string{agy.NoAutoUpdate, "AGY_CLI_AUTO_COMPACT_OVERRIDE=" + strconv.Itoa(nativeCompact) + "%"}
)

type Config struct {
	Name           string
	Dir            string
	Env            []string
	Args           []string
	Continue       bool
	Model          string
	Effort         string
	PermissionMode string
	Antigravity    bool
	MCP            []any
	LogFile        string
	ClientVersion  string
	Schedule       *schedule.Task
	Later          []schedule.Later
	Sequences      []schedule.Sequence
	Compaction     *Compaction
	Unread         bool
	Failed         bool
}

type Settings struct {
	Model          string
	Effort         string
	PermissionMode string
	PID            int
	StartedAt      time.Time
	Schedule       *schedule.Task
	Later          []schedule.Later
	Sequences      []schedule.Sequence
	Unread         bool
	Failed         bool
}

type reply struct {
	payload jsontext.Value
	err     error
}

type Session struct {
	host      *Host
	name      string
	continued bool
	cmd       *exec.Cmd
	startedAt time.Time
	queue     chan []byte
	exited    chan struct{}
	drained   chan struct{}
	finished  chan struct{}
	requests  atomic.Uint64
	wmu       sync.Mutex
	stderr    tail
	acp       *acpSession

	mu       sync.Mutex
	log      eventLog
	r        reduced
	resetAt  uint64
	version  uint64
	subs     map[*Subscription]struct{}
	waiting  map[string]chan reply
	shutdown bool

	publicAt   uint64
	publicJSON []byte

	thinkingLine  []byte
	thinkingSent  time.Time
	thinkingTimer *time.Timer

	ending  int
	sending bool
	stopped bool
	unread  bool
	failed  bool
	turnAt  time.Time

	runOpen   bool
	runFailed bool

	laterTimer   *time.Timer
	laterGen     uint64
	laterSending string

	compact       *Compaction
	compactStuck  bool
	compactUnread bool
	cut           cutState
	unfinished    bool
	agentsStopped bool
	asked         []string
	answered      bool
	nativePercent int
}

func spawn(h *Host, cfg Config) (*Session, error) {
	cmd, err := command(cfg)
	if err != nil {
		return nil, err
	}
	cmd.Dir = cfg.Dir
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.WaitDelay = drainGrace

	s := &Session{
		host:      h,
		name:      cfg.Name,
		continued: cfg.Continue,
		cmd:       cmd,
		queue:     make(chan []byte, 256),
		exited:    make(chan struct{}),
		drained:   make(chan struct{}),
		finished:  make(chan struct{}),
		version:   1,
		subs:      map[*Subscription]struct{}{},
		waiting:   map[string]chan reply{},
		compact:   cfg.Compaction,
		unread:    cfg.Unread,
		failed:    cfg.Failed,
	}
	s.r = reduced{
		snap: Snapshot{
			State:          StateStarting,
			Model:          cfg.Model,
			Effort:         cfg.Effort,
			PermissionMode: cfg.PermissionMode,
			Tasks:          []Task{},
		},
		tools: map[string]struct{}{},
	}
	if cfg.Antigravity {
		s.r.snap.NativeCompact = nativeCompact
		s.acp = newACP(cfg)
		s.log.complete = true
	}
	if cfg.Schedule != nil {
		s.r.snap.Schedule = restored(cfg.Schedule)
	}
	s.r.snap.Later = restoredLater(cfg.Later, time.Now())
	s.r.snap.Sequences = restoredSequences(cfg.Sequences)
	cmd.Stderr = &s.stderr

	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	stdout, pw, err := os.Pipe()
	if err != nil {
		return nil, err
	}
	cmd.Stdout = pw
	if err := cmd.Start(); err != nil {
		stdout.Close()
		pw.Close()
		return nil, err
	}
	pw.Close()
	s.laterArmLocked()
	s.taskResumeLocked()
	s.startedAt = time.Now()
	s.log.renew(s.startedAt)

	s.background(func() { s.write(stdin) })
	s.background(func() { s.read(stdout) })
	s.background(func() { s.wait(stdout) })
	if s.acp != nil {
		s.acp.turn.Lock()
		s.background(s.acpStart)
	} else {
		s.background(s.initialize)
	}
	return s, nil
}

type Launch struct {
	Bin  string   `json:"bin"`
	Args []string `json:"args"`
	Env  []string `json:"env"`
}

func LaunchFor(cfg Config) Launch {
	if cfg.Antigravity {
		args := []string{"acp", "--disable-telemetry"}
		if cfg.PermissionMode == modeBypass {
			args = append(args, "--dangerously-skip-permissions")
		}
		if cfg.LogFile != "" {
			args = append(args, "--log-file", cfg.LogFile)
		}
		return Launch{Bin: agy.Binary, Args: args, Env: slices.Clone(agyEnv)}
	}
	args := StreamArgs("--permission-prompt-tool=stdio", "--thinking-display", "summarized", "--allow-dangerously-skip-permissions")
	if cfg.Continue {
		args = append(args, "--continue")
	}
	if cfg.Model != "" {
		args = append(args, "--model", cfg.Model)
	}
	if cfg.Effort != "" {
		args = append(args, "--effort", cfg.Effort)
	}
	if cfg.PermissionMode != "" && cfg.PermissionMode != "default" {
		args = append(args, "--permission-mode", cfg.PermissionMode)
	}
	return Launch{Bin: "claude", Args: append(args, cfg.Args...), Env: slices.Clone(claudeEnv)}
}

func command(cfg Config) (*exec.Cmd, error) {
	l := LaunchFor(cfg)
	bin, err := exec.LookPath(l.Bin)
	if err != nil {
		return nil, err
	}
	base := cfg.Env
	if !cfg.Antigravity {
		base = withoutNested(base)
	}
	cmd := exec.Command(bin, l.Args...)
	cmd.Env = append(slices.Clone(base), l.Env...)
	return cmd, nil
}

func StreamArgs(extra ...string) []string {
	return append([]string{"-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose"}, extra...)
}

func withoutNested(base []string) []string {
	return slices.DeleteFunc(slices.Clone(base), func(kv string) bool {
		name, _, _ := strings.Cut(kv, "=")
		return slices.Contains(stripped, name)
	})
}

func Environ(base []string) []string {
	return append(withoutNested(base), claudeEnv...)
}

func (s *Session) write(stdin io.WriteCloser) {
	defer stdin.Close()
	for {
		select {
		case line := <-s.queue:
			if _, err := stdin.Write(line); err != nil {
				s.report(WriteFailed, err)
				return
			}
		case <-s.exited:
			return
		}
	}
}

func (s *Session) read(stdout io.Reader) {
	defer close(s.drained)
	br := bufio.NewReaderSize(stdout, 64<<10)
	for {
		line, err := br.ReadBytes('\n')
		if line = bytes.TrimSpace(line); len(line) > 0 {
			if s.acp != nil {
				s.acpReceive(line)
			} else {
				s.handle(line)
			}
		}
		if err != nil {
			return
		}
	}
}

func (s *Session) wait(stdout *os.File) {
	err := s.cmd.Wait()
	close(s.exited)
	select {
	case <-s.drained:
	case <-time.After(drainGrace):
		stdout.Close()
		<-s.drained
	}
	stdout.Close()
	syscall.Kill(-s.cmd.Process.Pid, syscall.SIGKILL)

	exit := &Exit{Code: s.cmd.ProcessState.ExitCode(), Stderr: s.stderr.String()}
	if err != nil {
		exit.Error = err.Error()
	}
	if s.acp != nil {
		s.acpExit(exit)
	}
	s.mu.Lock()
	s.r.snap.State, s.r.snap.Turn, s.r.snap.Exit, s.r.pending = StateExited, false, exit, nil
	s.r.snap.Tasks = []Task{}
	s.stopLaterTimerLocked()
	s.changedLocked()
	s.mu.Unlock()
	s.host.report(Report{Session: s.name, Kind: Exited, Code: exit.Code})
	close(s.finished)
	s.host.notify()
	s.host.persistLater()
}

func (s *Session) initialize() {
	reply, err := s.request(context.Background(), "initialize", map[string]any{"perTaskStopAffordance": true})
	if err != nil {
		s.report(InitializeFailed, err)
		return
	}
	s.mu.Lock()
	s.r.applyInit(reply)
	if s.r.snap.State == StateStarting {
		s.r.snap.State = StateIdle
	}
	s.kickLocked()
	s.changedLocked()
	s.mu.Unlock()
	s.host.notify()
	s.refreshSettings()
	s.refreshContext()
}

func (s *Session) handle(line []byte) {
	var h struct {
		Type      string `json:"type"`
		Subtype   string `json:"subtype"`
		RequestID string `json:"request_id"`
	}
	if err := json.Unmarshal(line, &h, lenient); err != nil {
		s.report(LineUnreadable, err)
		return
	}
	kind := h.Type
	switch h.Type {
	case "control_response":
		s.deliver(line)
		return
	case "control_request":
		s.inbound(h.RequestID, line)
		return
	case "control_cancel_request":
		s.withdrawn(h.RequestID)
		return
	case "keep_alive":
		return
	case "system":
		if ignored[h.Subtype] {
			return
		}
		if h.Subtype == "thinking_tokens" {
			s.thinking(line)
			return
		}
		kind += "/" + h.Subtype
	case "user":
		rewritten, err := s.host.images.Rewrite(line)
		if err != nil {
			s.report(ImageNotStored, err)
		}
		line = rewritten
	}

	s.mu.Lock()
	c := s.ingestLocked(kind, line)
	s.mu.Unlock()
	if c.snapshot {
		s.host.notify()
	}
	if c.settings {
		s.host.persistLater()
	}
	switch kind {
	case "result":
		s.background(func() {
			s.refreshContext()
			s.turnEnded(line)
		})
		s.background(s.refreshSettings)
	case "system/compact_boundary":
		s.background(s.refreshContext)
	}
}

func (s *Session) ingestLocked(kind string, line []byte) change {
	s.thinkingLine = nil
	open, stopped := s.r.snap.Turn, s.stopped
	c := s.r.reduce(kind, line)
	if s.r.snap.Turn && !open {
		s.turnAt, s.failed = time.Now(), false
	}
	if !s.r.snap.Turn {
		s.stopped = false
	}
	switch {
	case kind == "result":
		s.ending++
		c.snapshot = c.snapshot || s.compact != nil
		if !s.cut.open {
			s.unread = s.unread || !s.compactingNowLocked()
			s.failed = !stopped && turnFailed(line)
			s.host.persistLater()
		}
	case c.tokens > 0 && s.r.snap.Context != nil && s.r.snap.Context.TotalTokens != c.tokens:
		next := *s.r.snap.Context
		next.TotalTokens, c.snapshot = c.tokens, true
		s.contextLocked(&next)
	case kind == "system/session_state_changed" && s.r.snap.State == StateIdle && s.acp == nil && s.ending == 0:
		s.idleLocked(open)
	}
	s.publishLocked(s.log.append("message", line, c.anchor))
	if c.toolsDone {
		s.stopOverLimitLocked()
		c.snapshot = c.snapshot || s.cut.open
	}
	if c.reset {
		s.resetAt = s.log.last
	}
	if s.resetAt > 0 && !s.r.tasksRunning() {
		s.log.restart(s.resetAt)
		s.resetAt = 0
	}
	if c.snapshot {
		s.changedLocked()
	}
	return c
}

func (s *Session) thinking(line []byte) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.thinkingLine = line
	if s.thinkingTimer != nil {
		return
	}
	if wait := thinkingEvery - time.Since(s.thinkingSent); wait > 0 {
		s.thinkingTimer = time.AfterFunc(wait, func() {
			defer s.host.recovered(s.name)
			s.mu.Lock()
			defer s.mu.Unlock()
			s.thinkingTimer = nil
			s.flushThinkingLocked()
		})
		return
	}
	s.flushThinkingLocked()
}

func (s *Session) flushThinkingLocked() {
	if s.thinkingLine == nil {
		return
	}
	s.publishLocked(Event{Name: "thinking", Data: s.thinkingLine})
	s.thinkingLine, s.thinkingSent = nil, time.Now()
}

func (s *Session) deliver(line []byte) {
	id, r, ok := controlResponse(line)
	if !ok {
		return
	}
	s.mu.Lock()
	ch, ok := s.waiting[id]
	s.mu.Unlock()
	if ok {
		ch <- r
	}
}

func controlResponse(line []byte) (string, reply, bool) {
	var m struct {
		Type     string `json:"type"`
		Response struct {
			Subtype   string         `json:"subtype"`
			RequestID string         `json:"request_id"`
			Response  jsontext.Value `json:"response"`
			Error     string         `json:"error"`
		} `json:"response"`
	}
	if json.Unmarshal(line, &m, lenient) != nil || m.Type != "control_response" {
		return "", reply{}, false
	}
	if m.Response.Subtype == "error" {
		return m.Response.RequestID, reply{err: &RefusedError{Message: m.Response.Error}}, true
	}
	return m.Response.RequestID, reply{payload: m.Response.Response}, true
}

func (r reply) unpack(subtype string) (jsontext.Value, error) {
	if refused, ok := errors.AsType[*RefusedError](r.err); ok {
		refused.Subtype = subtype
	}
	return r.payload, r.err
}

func (s *Session) inbound(id string, line []byte) {
	var m struct {
		Request toolRequest `json:"request"`
	}
	json.Unmarshal(line, &m, lenient)
	switch m.Request.Subtype {
	case "can_use_tool", "elicitation":
		s.mu.Lock()
		if s.r.snap.PermissionMode == modeBypass && m.Request.safetyCheck() {
			line = withDeadline(line, time.Now().Add(answerWithin))
			time.AfterFunc(answerWithin, func() {
				defer s.host.recovered(s.name)
				s.expire(id, m.Request.Reason)
			})
		}
		s.r.addPending(id, m.Request.Subtype, m.Request.ToolName, line)
		s.publishLocked(s.log.append("message", line, ""))
		s.changedLocked()
		s.mu.Unlock()
		s.host.notify()
	default:
		s.respond(context.Background(), id, nil, "ClaudeX does not handle "+m.Request.Subtype)
	}
}

func (s *Session) withdrawn(id string) {
	s.mu.Lock()
	_, ok := s.r.takePending(id)
	s.mu.Unlock()
	if ok {
		s.resolved(map[string]any{"request_id": id, "cancelled": true})
	}
}

func (s *Session) resolved(outcome map[string]any) error {
	data, err := json.Marshal(outcome, lenient)
	if err != nil {
		return err
	}
	s.mu.Lock()
	s.publishLocked(s.log.append("approval", data, ""))
	s.changedLocked()
	if s.acp != nil {
		s.acpSettleLocked()
	}
	s.mu.Unlock()
	s.host.notify()
	return nil
}

func (s *Session) respond(ctx context.Context, id string, payload jsontext.Value, refusal string) error {
	resp := map[string]any{"subtype": "success", "request_id": id, "response": payload}
	if refusal != "" {
		resp = map[string]any{"subtype": "error", "request_id": id, "error": refusal}
	}
	line, err := json.Marshal(map[string]any{"type": "control_response", "response": resp})
	if err != nil {
		return err
	}
	return s.enqueue(ctx, line)
}

func (s *Session) enqueue(ctx context.Context, line []byte) error {
	select {
	case s.queue <- append(line, '\n'):
		return nil
	case <-s.exited:
		return ErrNotRunning
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (s *Session) request(ctx context.Context, subtype string, fields map[string]any) (jsontext.Value, error) {
	id := "claudex-" + strconv.FormatUint(s.requests.Add(1), 10)
	line, err := controlRequest(id, subtype, fields)
	if err != nil {
		return nil, err
	}
	ch := make(chan reply, 1)
	s.mu.Lock()
	s.waiting[id] = ch
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		delete(s.waiting, id)
		s.mu.Unlock()
	}()
	if err := s.enqueue(ctx, line); err != nil {
		return nil, err
	}
	select {
	case r := <-ch:
		return r.unpack(subtype)
	case <-s.exited:
		return nil, ErrNotRunning
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

func controlRequest(id, subtype string, fields map[string]any) ([]byte, error) {
	req := map[string]any{"subtype": subtype}
	maps.Copy(req, fields)
	return json.Marshal(map[string]any{"type": "control_request", "request_id": id, "request": req})
}

func (s *Session) publishLocked(ev Event) {
	if s.acp != nil && s.acp.replaying {
		return
	}
	for sub := range s.subs {
		select {
		case sub.ch <- ev:
		default:
			close(sub.ch)
			delete(s.subs, sub)
		}
	}
}

func (s *Session) changedLocked() {
	s.r.snap.Settling = s.cut.open || s.unfinished || (s.compact != nil && s.ending > 0) || (s.sending && s.ending == 0 && !s.r.snap.Turn)
	s.version++
}

func (s *Session) running() bool {
	select {
	case <-s.exited:
		return false
	default:
		return true
	}
}

func (s *Session) kill() {
	if !s.running() {
		<-s.finished
		return
	}
	pid := s.cmd.Process.Pid
	syscall.Kill(-pid, syscall.SIGTERM)
	select {
	case <-s.finished:
		return
	case <-time.After(stopGrace):
	}
	syscall.Kill(-pid, syscall.SIGKILL)
	<-s.finished
}

func (s *Session) settings() (Settings, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.running() && !s.shutdown {
		return Settings{}, false
	}
	return Settings{
		Model:          s.r.snap.Model,
		Effort:         s.r.snap.Effort,
		PermissionMode: s.r.snap.PermissionMode,
		PID:            s.cmd.Process.Pid,
		StartedAt:      s.startedAt,
		Schedule:       cloneTask(s.r.snap.Schedule),
		Later:          slices.Clone(s.r.snap.Later),
		Sequences:      slices.Clone(s.r.snap.Sequences),
		Unread:         s.unread,
		Failed:         s.failed,
	}, true
}

func (s *Session) Opened() {
	s.mu.Lock()
	unread := s.unread
	s.unread = false
	s.mu.Unlock()
	if unread {
		s.host.notify()
		s.host.persistLater()
	}
}

func turnFailed(line []byte) bool {
	var m struct {
		Subtype string `json:"subtype"`
		IsError bool   `json:"is_error"`
	}
	json.Unmarshal(line, &m, lenient)
	return m.IsError || m.Subtype != "success"
}

func (s *Session) Prompt(ctx context.Context, text string, blocks []any) (string, error) {
	return s.prompt(ctx, text, blocks, true)
}

func (s *Session) prompt(ctx context.Context, text string, blocks []any, asks bool) (string, error) {
	if strings.TrimSpace(text) == "" && len(blocks) == 0 {
		return "", fmt.Errorf("%w: the prompt is empty", ErrBadAnswer)
	}
	var content, shown any = text, text
	if len(blocks) > 0 {
		if strings.TrimSpace(text) != "" {
			blocks = append(blocks, map[string]any{"type": "text", "text": text})
		}
		content, shown = blocks, blocks
		raw, err := json.Marshal(blocks)
		if err != nil {
			return "", err
		}
		if stored, err := s.host.images.Rewrite(raw); err != nil {
			s.report(ImageNotStored, err)
		} else {
			shown = jsontext.Value(stored)
		}
	}
	id := uuid.New().String()
	wire, err := json.Marshal(map[string]any{
		"type":               "user",
		"uuid":               id,
		"session_id":         "",
		"parent_tool_use_id": nil,
		"message":            map[string]any{"role": "user", "content": content},
	})
	if err != nil {
		return "", err
	}
	s.wmu.Lock()
	defer s.wmu.Unlock()
	if !s.running() {
		return "", ErrNotRunning
	}
	s.mu.Lock()
	if asks {
		s.askLocked(text)
	}
	if s.acp != nil && !s.acp.prompting {
		s.acpFlushLocked()
	}
	now := time.Now().UTC()
	event, err := json.Marshal(map[string]any{
		"type":               "user",
		"uuid":               id,
		"session_id":         s.r.snap.SessionID,
		"parent_tool_use_id": nil,
		"timestamp":          now.Format(time.RFC3339Nano),
		"message":            map[string]any{"role": "user", "content": shown},
	})
	if err == nil {
		e := entry{name: "message", data: event, anchor: id}
		if strings.HasPrefix(strings.TrimSpace(text), "/") {
			e.anchor, e.since = "", now.Truncate(time.Millisecond)
		}
		s.publishLocked(s.log.add(e))
	}
	s.mu.Unlock()
	if err != nil {
		return "", err
	}
	if s.acp != nil {
		s.acpPrompt(text, blocks)
		return id, nil
	}
	return id, s.enqueue(ctx, wire)
}

func (s *Session) Answer(ctx context.Context, id string, payload jsontext.Value) error {
	var answer struct {
		Behavior string `json:"behavior"`
		Message  string `json:"message"`
		Action   string `json:"action"`
	}
	if err := json.Unmarshal(payload, &answer, lenient); err != nil || payload.Kind() != '{' {
		return fmt.Errorf("%w: the answer must be a JSON object", ErrBadAnswer)
	}
	s.mu.Lock()
	i := slices.IndexFunc(s.r.pending, func(p pendingRequest) bool { return p.id == id })
	if i < 0 {
		s.mu.Unlock()
		return ErrNoRequest
	}
	subtype := s.r.pending[i].subtype
	s.mu.Unlock()

	switch {
	case subtype == "elicitation" && !slices.Contains([]string{"accept", "decline", "cancel"}, answer.Action):
		return fmt.Errorf("%w: action must be accept, decline, or cancel", ErrBadAnswer)
	case subtype == "can_use_tool" && answer.Behavior != "allow" && answer.Behavior != "deny":
		return fmt.Errorf("%w: behavior must be allow or deny", ErrBadAnswer)
	case subtype == "can_use_tool" && answer.Behavior == "deny" && answer.Message == "":
		var m map[string]any
		json.Unmarshal(payload, &m, lenient)
		m["message"] = "Denied in ClaudeX"
		payload, _ = json.Marshal(m, lenient)
	}

	s.mu.Lock()
	_, ok := s.r.takePending(id)
	s.mu.Unlock()
	if !ok {
		return ErrNoRequest
	}
	respond := func() error { return s.respond(ctx, id, payload, "") }
	if s.acp != nil {
		respond = func() error { return s.acpAnswer(ctx, id, payload) }
	}
	if err := respond(); err != nil {
		return err
	}
	return s.resolved(map[string]any{"request_id": id, "response": payload})
}

func (s *Session) Interrupt(ctx context.Context) (jsontext.Value, error) {
	s.holdSequence()
	return s.interrupt(ctx)
}

func (s *Session) interrupt(ctx context.Context) (jsontext.Value, error) {
	if s.acp != nil {
		return s.acpInterrupt(ctx)
	}
	return s.request(ctx, "interrupt", nil)
}

func (s *Session) StopTask(ctx context.Context, taskID string) (jsontext.Value, error) {
	if s.acp != nil {
		return nil, ErrUnsupported
	}
	return s.request(ctx, "stop_task", map[string]any{"task_id": taskID})
}

func (s *Session) TaskOutput(ctx context.Context, taskID string) (jsontext.Value, error) {
	if s.acp != nil {
		return nil, ErrUnsupported
	}
	return s.request(ctx, "get_task_output", map[string]any{"task_id": taskID})
}

func (s *Session) SetModel(ctx context.Context, model string) error {
	if s.acp != nil {
		return s.acpSetModel(ctx, model)
	}
	if _, err := s.request(ctx, "set_model", map[string]any{"model": model}); err != nil {
		return err
	}
	s.update(func(r *reduced) { r.snap.Model = model })
	s.background(s.refreshSettings)
	s.background(s.refreshContext)
	return nil
}

func (s *Session) SetEffort(ctx context.Context, effort string) error {
	if s.acp != nil {
		return s.acpSetOption(ctx, "thought_level", effort)
	}
	if _, err := s.request(ctx, "apply_flag_settings", map[string]any{"settings": map[string]any{"effortLevel": effort}}); err != nil {
		return err
	}
	s.update(func(r *reduced) { r.snap.Effort, r.snap.AppliedEffort = effort, effort })
	s.background(s.refreshSettings)
	return nil
}

func (s *Session) SetPermissionMode(ctx context.Context, mode string) error {
	if s.acp != nil {
		return s.acpSetMode(ctx, mode)
	}
	if _, err := s.request(ctx, "set_permission_mode", map[string]any{"mode": mode}); err != nil {
		return err
	}
	s.update(func(r *reduced) { r.snap.PermissionMode = mode })
	return nil
}

func (s *Session) refreshContext() {
	ctx, cancel := context.WithTimeout(context.Background(), contextTimeout)
	defer cancel()
	raw, err := s.request(ctx, "get_context_usage", map[string]any{"detail": "summary"})
	if err != nil {
		if !errors.Is(err, ErrNotRunning) {
			s.report(ContextRefreshFailed, err)
		}
		return
	}
	var usage struct {
		Context
		Native    bool  `json:"isAutoCompactEnabled"`
		Threshold int64 `json:"autoCompactThreshold"`
	}
	if err := json.Unmarshal(raw, &usage, lenient); err != nil {
		s.report(ContextRefreshFailed, err)
		return
	}
	native := 0
	s.mu.Lock()
	if usage.Native && usage.MaxTokens > 0 {
		native = cmp.Or(s.nativePercent, int(usage.Threshold*100/usage.MaxTokens))
	}
	s.r.snap.NativeCompact = native
	s.contextLocked(&usage.Context)
	s.mu.Unlock()
	s.host.notify()
}

func (s *Session) refreshSettings() {
	ctx, cancel := context.WithTimeout(context.Background(), contextTimeout)
	defer cancel()
	raw, err := s.request(ctx, "get_settings", nil)
	if err != nil {
		if !errors.Is(err, ErrNotRunning) {
			s.report(SettingsRefreshFailed, err)
		}
		return
	}
	var m struct {
		Applied struct {
			Effort string `json:"effort"`
		} `json:"applied"`
		Effective struct {
			Env struct {
				CompactPercent string `json:"CLAUDE_AUTOCOMPACT_PCT_OVERRIDE"`
			} `json:"env"`
		} `json:"effective"`
	}
	if err := json.Unmarshal(raw, &m, lenient); err != nil {
		s.report(SettingsRefreshFailed, err)
		return
	}
	percent, _ := strconv.Atoi(m.Effective.Env.CompactPercent)
	s.mu.Lock()
	s.r.snap.AppliedEffort, s.nativePercent = m.Applied.Effort, percent
	s.changedLocked()
	s.mu.Unlock()
	s.host.notify()
}

func (s *Session) report(kind ReportKind, err error) {
	s.host.report(Report{Session: s.name, Kind: kind, Err: err})
}

func (s *Session) background(fn func()) {
	go func() {
		defer s.host.recovered(s.name)
		fn()
	}()
}

func (s *Session) update(fn func(r *reduced)) {
	s.mu.Lock()
	fn(&s.r)
	s.changedLocked()
	s.mu.Unlock()
	s.host.notify()
	s.host.persistLater()
}

func (s *Session) busy() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.running() {
		return nil
	}
	var items []string
	switch s.r.snap.State {
	case StateRunning:
		items = append(items, "a turn is running")
	case StateRequiresAction:
		items = append(items, "a turn is waiting on input")
	}
	for _, p := range s.r.pending {
		if p.subtype == "can_use_tool" {
			items = append(items, "approval pending for "+p.tool)
		}
	}
	for _, t := range s.r.snap.Tasks {
		if !t.Ambient {
			items = append(items, fmt.Sprintf("%s task: %s", t.Type, t.Description))
		}
	}
	return items
}

type tail struct {
	mu  sync.Mutex
	buf []byte
}

func (t *tail) Write(p []byte) (int, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.buf = append(t.buf, p...)
	if over := len(t.buf) - stderrTail; over > 0 {
		t.buf = slices.Delete(t.buf, 0, over)
	}
	return len(p), nil
}

func (t *tail) String() string {
	t.mu.Lock()
	defer t.mu.Unlock()
	return strings.ToValidUTF8(string(t.buf), "�")
}
