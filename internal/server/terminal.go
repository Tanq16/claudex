package server

import (
	"bytes"
	"cmp"
	"encoding/json/v2"
	"log/slog"
	"net/http"
	"os"
	"os/exec"
	"sync"
	"syscall"
	"time"

	"github.com/creack/pty"
	"github.com/gorilla/websocket"
	"github.com/tanq16/claudex/internal/auth"
)

const (
	termStale = 90 * time.Second
	termPing  = 25 * time.Second
	termWrite = 10 * time.Second
	termFlush = 4 * time.Millisecond
	termChunk = 1 << 10
	termBatch = 64 << 10
)

var termUpgrader = websocket.Upgrader{}

type termIn struct {
	T    string `json:"t"`
	E    int    `json:"e"`
	Data string `json:"data"`
	Cols int    `json:"cols"`
	Rows int    `json:"rows"`
}

type termOut struct {
	T     string `json:"t"`
	Epoch int    `json:"epoch"`
	Cols  int    `json:"cols,omitzero"`
	Rows  int    `json:"rows,omitzero"`
	Code  *int   `json:"code,omitzero"`
	Msg   string `json:"msg,omitzero"`
}

type termSession struct {
	conn  *websocket.Conn
	shell string
	home  string
	wmu   sync.Mutex
	mu    sync.Mutex
	epoch int
	cmd   *exec.Cmd
	tty   *os.File
	gate  chan struct{}
}

func (s *Server) handleTerminal(w http.ResponseWriter, r *http.Request, a auth.Access) {
	conn, err := termUpgrader.Upgrade(w, r, nil)
	if err != nil {
		slog.Debug("terminal upgrade refused", "err", err)
		return
	}
	t := &termSession{conn: conn, shell: cmp.Or(s.cfg.Shell, "/bin/sh"), home: s.cfg.Home}
	defer t.close()
	defer s.auth.Track(a, closeSocket(conn))()

	conn.SetReadLimit(1 << 20)
	alive := func(string) error { return conn.SetReadDeadline(time.Now().Add(termStale)) }
	alive("")
	conn.SetPongHandler(alive)
	done := make(chan struct{})
	defer close(done)
	go func() {
		defer logPanic()
		tick := time.Tick(termPing)
		for {
			select {
			case <-done:
				return
			case <-tick:
				conn.WriteControl(websocket.PingMessage, nil, time.Now().Add(termWrite))
			}
		}
	}()

	for {
		kind, data, err := conn.ReadMessage()
		if err != nil {
			return
		}
		alive("")
		var msg termIn
		if kind != websocket.TextMessage || json.Unmarshal(data, &msg) != nil {
			t.send(termOut{T: "error", Msg: "bad message"})
			continue
		}
		if msg.T != "hb" && msg.T != "pause" && msg.T != "resume" {
			s.auth.Touch(a)
		}
		switch msg.T {
		case "start":
			t.start(msg.Cols, msg.Rows)
		case "stop":
			t.stop()
		case "input":
			if tty := t.current(msg.E); tty != nil {
				tty.WriteString(msg.Data)
			}
		case "resize":
			if tty := t.current(msg.E); tty != nil {
				pty.Setsize(tty, termSize(msg.Cols, msg.Rows))
			}
		case "pause", "resume":
			t.hold(msg.E, msg.T == "pause")
		case "hb":
		default:
			t.send(termOut{T: "error", Msg: "bad message"})
		}
	}
}

func closeSocket(conn *websocket.Conn) func() {
	return func() {
		conn.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(4401, "session ended"), time.Now().Add(time.Second))
		time.AfterFunc(2*time.Second, func() { conn.Close() })
	}
}

func termSize(cols, rows int) *pty.Winsize {
	return &pty.Winsize{
		Cols: uint16(min(500, max(20, cmp.Or(cols, 80)))),
		Rows: uint16(min(200, max(5, cmp.Or(rows, 24)))),
	}
}

func (t *termSession) start(cols, rows int) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if cmd, tty := t.detach(); cmd != nil {
		hangup(cmd, tty)
	}
	cmd := exec.Command(t.shell, "-l")
	cmd.Dir = t.home
	cmd.Env = append(os.Environ(), "TERM=xterm-256color")
	size := termSize(cols, rows)
	tty, err := pty.StartWithSize(cmd, size)
	if err != nil {
		slog.Error("failed to start a shell", "shell", t.shell, "err", err)
		t.send(termOut{T: "error", Epoch: t.epoch, Msg: "the shell could not start"})
		return
	}
	t.epoch++
	t.cmd, t.tty = cmd, tty
	t.send(termOut{T: "started", Epoch: t.epoch, Cols: int(size.Cols), Rows: int(size.Rows)})
	go func() {
		defer logPanic()
		t.run(cmd, tty)
	}()
}

func (t *termSession) stop() {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.cmd != nil {
		t.release()
		hangup(t.cmd, t.tty)
	}
}

func (t *termSession) run(cmd *exec.Cmd, tty *os.File) {
	out := make(chan []byte, 16)
	sent := make(chan struct{})
	go func() {
		defer close(sent)
		defer logPanic()
		t.forward(tty, out)
	}()
	buf := make([]byte, 32<<10)
	for {
		if gate := t.held(tty); gate != nil {
			<-gate
		}
		n, err := tty.Read(buf)
		if n > 0 {
			select {
			case out <- bytes.Clone(buf[:n]):
			case <-sent:
			}
		}
		if err != nil {
			break
		}
	}
	close(out)
	<-sent
	tty.Close()
	cmd.Wait()
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.cmd != cmd {
		return
	}
	t.detach()
	t.epoch++
	t.send(termOut{T: "exited", Epoch: t.epoch, Code: new(cmd.ProcessState.ExitCode())})
}

func (t *termSession) forward(tty *os.File, out <-chan []byte) {
	var batch []byte
	var window <-chan time.Time
	var cooling bool
	flush := func() {
		if len(batch) > 0 && t.owns(tty) && t.write(websocket.BinaryMessage, batch) != nil {
			t.conn.Close()
		}
		batch = batch[:0]
		window = time.After(termFlush)
		cooling = true
	}
	for {
		select {
		case chunk, ok := <-out:
			if !ok {
				if len(batch) > 0 {
					flush()
				}
				return
			}
			batch = append(batch, chunk...)
			if len(batch) >= termBatch || (!cooling && len(chunk) < termChunk) {
				flush()
			} else if window == nil {
				window = time.After(termFlush)
			}
		case <-window:
			if len(batch) == 0 {
				window, cooling = nil, false
				continue
			}
			flush()
		}
	}
}

func (t *termSession) current(epoch int) *os.File {
	t.mu.Lock()
	defer t.mu.Unlock()
	if epoch != t.epoch {
		return nil
	}
	return t.tty
}

func (t *termSession) owns(tty *os.File) bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.tty == tty
}

func (t *termSession) hold(epoch int, on bool) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if epoch != t.epoch || t.tty == nil {
		return
	}
	if !on {
		t.release()
	} else if t.gate == nil {
		t.gate = make(chan struct{})
	}
}

func (t *termSession) held(tty *os.File) chan struct{} {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.tty != tty {
		return nil
	}
	return t.gate
}

func (t *termSession) release() {
	if t.gate != nil {
		close(t.gate)
		t.gate = nil
	}
}

func (t *termSession) detach() (*exec.Cmd, *os.File) {
	t.release()
	cmd, tty := t.cmd, t.tty
	t.cmd, t.tty = nil, nil
	return cmd, tty
}

func hangup(cmd *exec.Cmd, tty *os.File) {
	cmd.Process.Signal(syscall.SIGHUP)
	tty.Close()
}

func (t *termSession) write(kind int, data []byte) error {
	t.wmu.Lock()
	defer t.wmu.Unlock()
	t.conn.SetWriteDeadline(time.Now().Add(termWrite))
	return t.conn.WriteMessage(kind, data)
}

func (t *termSession) send(out termOut) {
	data, _ := json.Marshal(out)
	t.write(websocket.TextMessage, data)
}

func (t *termSession) close() {
	t.mu.Lock()
	cmd, tty := t.detach()
	t.mu.Unlock()
	if cmd != nil {
		hangup(cmd, tty)
	}
	t.conn.Close()
}
