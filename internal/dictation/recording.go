package dictation

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"os"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
	"uuid"

	"github.com/tanq16/claudex/internal/speech"
)

const (
	Loading   = "loading"
	Listening = "listening"
	Done      = "done"
	Failed    = "failed"

	MaxBytes   = 2 * 60 * 60 * speech.SampleRate * 2
	briefBytes = 15 * speech.SampleRate * 2
	batch      = 1000 * frameBytes
	reconnect  = time.Minute
	tries      = 2
)

var (
	ErrOff      = errors.New("dictation is off. Turn it on under Settings > Dictation")
	ErrNotReady = errors.New("download a speech model under Settings > Dictation first")

	sentence = regexp.MustCompile(`[^.!?]+[.!?]*\s*`)
)

type TakenError struct{ Project string }

func (e *TakenError) Error() string { return "a dictation is already running in " + e.Project }

type Request struct {
	ID      string
	Project string
	Agent   Agent
}

type Piece struct {
	Raw  string `json:"raw"`
	Text string `json:"text"`
	Note string `json:"note,omitempty"`
}

type Status struct {
	State  string
	Error  string
	Pieces []Piece
}

type Recording struct {
	ID       string
	Project  string
	manager  *Manager
	settings Settings
	model    string
	ctx      context.Context
	cancel   context.CancelFunc
	over     chan struct{}
	audio    chan struct{}

	mu       sync.Mutex
	queue    []byte
	received int64
	ended    bool
	status   Status
	watcher  chan struct{}
	expire   *time.Timer
}

func (m *Manager) Open(req Request) (*Recording, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.active != nil {
		if m.active.ID == req.ID {
			return m.active, nil
		}
		return nil, &TakenError{Project: m.active.Project}
	}
	if !m.settings.Enabled {
		return nil, ErrOff
	}
	if !m.downloaded(m.settings.Model) {
		return nil, ErrNotReady
	}
	ctx, cancel := context.WithCancel(m.ctx)
	r := &Recording{
		ID:       cmp.Or(req.ID, uuid.New().String()),
		Project:  req.Project,
		manager:  m,
		settings: m.settings,
		model:    m.settings.Model,
		ctx:      ctx,
		cancel:   cancel,
		over:     make(chan struct{}),
		audio:    make(chan struct{}, 1),
		status:   Status{State: Loading},
	}
	m.active = r
	go r.run(req)
	return r, nil
}

func (r *Recording) Attach() (int64, <-chan struct{}, func()) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.watcher != nil {
		close(r.watcher)
	}
	if r.expire != nil {
		r.expire.Stop()
	}
	mine := make(chan struct{}, 1)
	mine <- struct{}{}
	r.watcher = mine
	return r.received, mine, func() {
		r.mu.Lock()
		defer r.mu.Unlock()
		if r.watcher != mine {
			return
		}
		r.watcher = nil
		r.expire = time.AfterFunc(reconnect, r.Cancel)
	}
}

func (r *Recording) Status(seen int) Status {
	r.mu.Lock()
	defer r.mu.Unlock()
	s := r.status
	s.Pieces = slices.Clone(s.Pieces[min(seen, len(s.Pieces)):])
	return s
}

func (r *Recording) Write(audio []byte) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.ended || r.received+int64(len(audio)) > MaxBytes {
		return
	}
	r.queue = append(r.queue, audio...)
	r.received += int64(len(audio))
	r.poke()
}

func (r *Recording) Stop() {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.ended = true
	r.poke()
}

func (r *Recording) Cancel() {
	r.cancel()
	m := r.manager
	m.mu.Lock()
	mine := m.active == r
	if mine {
		m.active = nil
	}
	m.mu.Unlock()
	if mine {
		m.rest()
	}
}

func (r *Recording) poke() {
	select {
	case r.audio <- struct{}{}:
	default:
	}
}

func (r *Recording) update(change func(*Status)) {
	r.mu.Lock()
	defer r.mu.Unlock()
	change(&r.status)
	if r.watcher != nil {
		select {
		case r.watcher <- struct{}{}:
		default:
		}
	}
}

func (r *Recording) run(req Request) {
	defer close(r.over)
	defer logPanic()
	heard := make(chan string, 256)
	cleaned := make(chan struct{})
	closed := make(chan struct{})
	go func() {
		defer close(closed)
		defer logPanic()
		r.clean(req, heard, cleaned)
	}()
	err := r.listen(heard)
	close(heard)
	<-cleaned
	whole := err == nil && r.ctx.Err() == nil
	r.update(func(s *Status) {
		s.State = Done
		if err != nil {
			s.State, s.Error = Failed, err.Error()
		}
	})
	if whole {
		r.manager.remember(r)
	}
	<-closed
}

func (r *Recording) bytes() int64 {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.received
}

func (r *Recording) next() ([]byte, bool, error) {
	for {
		r.mu.Lock()
		ready := len(r.queue) / frameBytes * frameBytes
		if r.ended && ready < len(r.queue) && len(r.queue) < batch {
			r.queue = append(r.queue, make([]byte, ready+frameBytes-len(r.queue))...)
			ready = len(r.queue)
		}
		if ready > 0 || r.ended {
			n := min(ready, batch)
			audio := r.queue[:n:n]
			r.queue = r.queue[n:]
			last := r.ended && len(r.queue) == 0
			r.mu.Unlock()
			return audio, last, r.ctx.Err()
		}
		r.mu.Unlock()
		select {
		case <-r.audio:
		case <-r.ctx.Done():
			return nil, true, r.ctx.Err()
		}
	}
}

func (r *Recording) use(work func(*speech.Worker) error) error {
	var err error
	for range tries {
		if err := r.ctx.Err(); err != nil {
			return err
		}
		var w *speech.Worker
		if w, err = r.manager.speechWorker(r.ctx, r.model); err != nil {
			return err
		}
		if err = work(w); err == nil {
			return nil
		}
		if _, crashed := errors.AsType[*speech.CrashError](err); !crashed {
			return err
		}
		r.manager.unload()
	}
	return err
}

func (r *Recording) listen(heard chan<- string) error {
	words := make([]string, len(r.settings.Words))
	for i, w := range r.settings.Words {
		words[i] = w.Word
	}
	transcribe := func(audio []byte) error {
		var text string
		err := r.use(func(w *speech.Worker) (err error) {
			text, err = w.Transcribe(audio, words)
			return err
		})
		if err == nil && text != "" {
			heard <- text
		}
		return err
	}
	if err := r.use((*speech.Worker).Reset); err != nil {
		return err
	}
	r.update(func(s *Status) { s.State = Listening })
	var c cutter
	for {
		audio, last, err := r.next()
		if err != nil {
			return err
		}
		var probs []float32
		if len(audio) > 0 {
			if err := r.use(func(w *speech.Worker) (err error) {
				probs, err = w.Listen(audio)
				return err
			}); err != nil {
				return err
			}
		}
		pieces := c.add(audio, probs[:min(len(probs), len(audio)/frameBytes)])
		if last {
			if rest := c.flush(); rest != nil {
				pieces = append(pieces, rest)
			}
		}
		for _, piece := range pieces {
			if err := transcribe(piece); err != nil {
				return err
			}
		}
		if last {
			return nil
		}
	}
}

func (r *Recording) clean(req Request, heard <-chan string, cleaned chan<- struct{}) {
	dir := r.manager.cleanupDir()
	prompt := instructions(r.settings.Words)
	var model cleaner
	var forget func() bool
	stop := func() {
		if model != nil {
			forget()
			model.close()
			model = nil
		}
	}
	defer stop()
	defer close(cleaned)
	start := func() error {
		err := os.MkdirAll(dir, 0o700)
		if err == nil {
			model, err = newCleaner(r.ctx, dir, r.manager.cfg.Version, req.Agent, prompt)
		}
		if err == nil {
			forget = context.AfterFunc(r.ctx, model.kill)
		}
		return err
	}
	failure := start()
	failures := 0
	before := ""
	add := func(piece Piece) {
		if r.ctx.Err() == nil {
			r.update(func(s *Status) { s.Pieces = append(s.Pieces, piece) })
		}
	}
	for raw := range heard {
		piece := Piece{Raw: raw, Text: raw}
		if r.bytes() < briefBytes {
			add(piece)
			continue
		}
		if failures < tries {
			if model == nil {
				failure = start()
			}
			if failure == nil {
				var text string
				if text, failure = model.clean(message(before, raw)); failure != nil {
					stop()
				} else if odd := kept(raw, text); odd != nil {
					piece.Note = odd.Error()
				} else {
					piece.Text = text
				}
			}
		}
		if failure == nil {
			failures = 0
		} else {
			failures++
			piece.Note = failure.Error()
		}
		add(piece)
		before = ending(piece.Text)
	}
}

func spoken(text string) int {
	n := 0
	for word := range strings.FieldsSeq(text) {
		if len(word) > 1 {
			n++
		}
	}
	return n
}

func kept(raw, text string) error {
	was, now := spoken(raw), spoken(text)
	switch {
	case was >= 12 && now < was/2:
		return fmt.Errorf("the cleaned text had %d words instead of about %d", now, was)
	case now > was*3/2+15:
		return fmt.Errorf("the cleaned text grew from %d to %d words", was, now)
	}
	return nil
}

func ending(text string) string {
	all := sentence.FindAllString(text, -1)
	return strings.TrimSpace(strings.Join(all[max(0, len(all)-3):], ""))
}
