package speech

import (
	"bufio"
	"cmp"
	"context"
	"encoding/binary"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const (
	WorkerArg   = "speech-worker"
	SampleRate  = 16000
	FrameSize   = 512
	startWait   = 3 * time.Minute
	closingWait = 5 * time.Second
)

type Info struct {
	Dictionary bool `json:"dictionary"`
}

type request struct {
	Op         string   `json:"op"`
	Bytes      int      `json:"bytes,omitzero"`
	Vocabulary []string `json:"vocabulary,omitempty"`
}

type response struct {
	Error string    `json:"error,omitempty"`
	Info  *Info     `json:"info,omitzero"`
	Text  string    `json:"text,omitempty"`
	Probs []float32 `json:"probs,omitempty"`
}

func RunWorker(engineDir, modelPath string) error {
	reply := func(r response) error {
		line, err := json.Marshal(r, jsontext.AllowInvalidUTF8(true))
		if err != nil {
			return err
		}
		_, err = os.Stdout.Write(append(line, '\n'))
		return err
	}
	w, err := openWorker(engineDir, modelPath)
	if err != nil {
		reply(response{Error: err.Error()})
		return err
	}
	if err := reply(response{Info: &w.info}); err != nil {
		return err
	}
	in := bufio.NewReaderSize(os.Stdin, 64<<10)
	for {
		line, err := in.ReadBytes('\n')
		if errors.Is(err, io.EOF) {
			return nil
		}
		if err != nil {
			return err
		}
		var req request
		if err := json.Unmarshal(line, &req); err != nil {
			return err
		}
		audio := make([]byte, req.Bytes)
		if _, err := io.ReadFull(in, audio); err != nil {
			return err
		}
		if err := reply(w.answer(req, samples(audio))); err != nil {
			return err
		}
	}
}

type worker struct {
	engine       *engine
	session, vad uintptr
	info         Info
}

func openWorker(engineDir, modelPath string) (*worker, error) {
	e, err := openEngine(engineDir)
	if err != nil {
		return nil, err
	}
	model, err := e.load(modelPath)
	if err != nil {
		return nil, err
	}
	if e.modelRoles(model)&roleASR == 0 {
		return nil, fmt.Errorf("%s cannot turn speech into text", filepath.Base(modelPath))
	}
	w := &worker{engine: e, info: Info{Dictionary: e.modelSupports(model, featureVocab)}}
	if err := e.check(e.sessionInit(model, 0, &w.session)); err != nil {
		return nil, err
	}
	vad, err := e.load(filepath.Join(engineDir, vadFile))
	if err != nil {
		return nil, err
	}
	if err := e.check(e.vadInit(vad, 0, &w.vad)); err != nil {
		return nil, err
	}
	return w, nil
}

func (w *worker) answer(req request, pcm []float32) response {
	var r response
	var err error
	switch req.Op {
	case "reset":
		w.engine.vadReset(w.vad)
	case "listen":
		r.Probs, err = w.engine.speech(w.vad, pcm)
	case "transcribe":
		if !w.info.Dictionary {
			req.Vocabulary = nil
		}
		r.Text, err = w.engine.transcribe(w.session, pcm, req.Vocabulary)
	default:
		err = fmt.Errorf("unknown request %q", req.Op)
	}
	if err != nil {
		r.Error = err.Error()
	}
	return r
}

func samples(audio []byte) []float32 {
	pcm := make([]float32, len(audio)/2)
	for i := range pcm {
		pcm[i] = float32(int16(binary.LittleEndian.Uint16(audio[2*i:]))) / 32768
	}
	return pcm
}

type Worker struct {
	Info Info
	mu   sync.Mutex
	cmd  *exec.Cmd
	in   io.WriteCloser
	out  *bufio.Reader
}

type Stderr struct {
	mu   sync.Mutex
	data []byte
}

func (s *Stderr) Write(p []byte) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.data = append(s.data, p[:min(len(p), 1024-len(s.data))]...)
	return len(p), nil
}

func (s *Stderr) Line(fallback string) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	first, _, _ := strings.Cut(strings.TrimSpace(string(s.data)), "\n")
	return cmp.Or(first, fallback)
}

type CrashError struct{ detail string }

func (e *CrashError) Error() string { return "the speech engine stopped: " + e.detail }

func Start(ctx context.Context, engineDir, modelPath string) (*Worker, error) {
	w, err := start(ctx, engineDir, modelPath)
	if _, crashed := errors.AsType[*CrashError](err); crashed {
		return start(ctx, engineDir, modelPath, "TRANSCRIBE_BACKENDS=cpu")
	}
	return w, err
}

func start(ctx context.Context, engineDir, modelPath string, env ...string) (*Worker, error) {
	exe, err := os.Executable()
	if err != nil {
		return nil, err
	}
	cmd := exec.Command(exe, WorkerArg, engineDir, modelPath)
	cmd.Env = append(os.Environ(), env...)
	logged := &Stderr{}
	cmd.Stderr = logged
	in, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	w := &Worker{cmd: cmd, in: in, out: bufio.NewReaderSize(out, 64<<10)}
	kill := func() { cmd.Process.Kill() }
	slow := time.AfterFunc(startWait, kill)
	stop := context.AfterFunc(ctx, kill)
	r, err := w.read()
	slow.Stop()
	if !stop() {
		w.Close()
		return nil, ctx.Err()
	}
	if err != nil {
		w.Close()
		return nil, &CrashError{detail: logged.Line(err.Error())}
	}
	if r.Error != "" {
		w.Close()
		return nil, errors.New(r.Error)
	}
	w.Info = *r.Info
	return w, nil
}

func (w *Worker) read() (response, error) {
	var r response
	line, err := w.out.ReadBytes('\n')
	if err != nil {
		return r, err
	}
	return r, json.Unmarshal(line, &r)
}

func (w *Worker) call(req request, audio []byte) (response, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	req.Bytes = len(audio)
	head, err := json.Marshal(req)
	if err != nil {
		return response{}, err
	}
	if _, err := w.in.Write(append(append(head, '\n'), audio...)); err != nil {
		return response{}, &CrashError{detail: err.Error()}
	}
	r, err := w.read()
	if err != nil {
		return response{}, &CrashError{detail: err.Error()}
	}
	if r.Error != "" {
		return r, errors.New(r.Error)
	}
	return r, nil
}

func (w *Worker) Reset() error {
	_, err := w.call(request{Op: "reset"}, nil)
	return err
}

func (w *Worker) Listen(audio []byte) ([]float32, error) {
	r, err := w.call(request{Op: "listen"}, audio)
	return r.Probs, err
}

func (w *Worker) Transcribe(audio []byte, vocabulary []string) (string, error) {
	r, err := w.call(request{Op: "transcribe", Vocabulary: vocabulary}, audio)
	return strings.TrimSpace(r.Text), err
}

func (w *Worker) Close() {
	w.in.Close()
	kill := time.AfterFunc(closingWait, func() { w.cmd.Process.Kill() })
	defer kill.Stop()
	w.cmd.Wait()
}
