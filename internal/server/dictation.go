package server

import (
	"context"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"sync"
	"time"

	"github.com/gorilla/websocket"
	"github.com/tanq16/claudex/internal/accounts"
	"github.com/tanq16/claudex/internal/auth"
	"github.com/tanq16/claudex/internal/dictation"
	"github.com/tanq16/claudex/internal/paths"
)

const (
	dictationStale = 45 * time.Second
	dictationPing  = 15 * time.Second
	dictationFrame = 1 << 20
	dictationEvery = 500 * time.Millisecond
)

type dictationIn struct {
	T  string `json:"t"`
	ID string `json:"id"`
}

type dictationOut struct {
	T        string           `json:"t"`
	ID       string           `json:"id,omitempty"`
	Received int64            `json:"received,omitzero"`
	State    string           `json:"state,omitempty"`
	Msg      string           `json:"msg,omitempty"`
	Piece    *dictation.Piece `json:"piece,omitzero"`
}

func dictationError(err error) error {
	switch {
	case errors.Is(err, dictation.ErrNoModel):
		return fail(http.StatusNotFound, "%v", err)
	case errors.Is(err, dictation.ErrBusy), errors.Is(err, dictation.ErrRunning):
		return fail(http.StatusConflict, "%v", err)
	case errors.Is(err, dictation.ErrBadLink):
		return failField(http.StatusBadRequest, "url", "%v", err)
	case errors.Is(err, dictation.ErrNoWord):
		return failField(http.StatusBadRequest, "word", "%v", err)
	}
	return err
}

func (s *Server) dictationView() dictation.View {
	v := s.dictation.View()
	v.Wispr = dictation.HasWispr(s.cfg.Home)
	return v
}

func (s *Server) afterDictation(err error) (any, error) {
	if err != nil {
		return nil, dictationError(err)
	}
	return s.dictationView(), nil
}

func (s *Server) handleDictation(r *http.Request) (any, error) {
	return s.dictationView(), nil
}

func (s *Server) handleEnableDictation(r *http.Request) (any, error) {
	var req struct {
		Enabled bool `json:"enabled"`
	}
	if err := decode(r, &req); err != nil {
		return nil, err
	}
	return s.afterDictation(s.dictation.Enable(req.Enabled))
}

func (s *Server) handleAddSpeechModel(r *http.Request) (any, error) {
	var req struct {
		URL string `json:"url"`
	}
	if err := decode(r, &req); err != nil {
		return nil, err
	}
	return s.afterDictation(s.dictation.AddModel(req.URL))
}

func (s *Server) handleSpeechModel(change func(*dictation.Manager, string) error) func(r *http.Request) (any, error) {
	return func(r *http.Request) (any, error) {
		return s.afterDictation(change(s.dictation, r.PathValue("id")))
	}
}

func (s *Server) handleCancelSpeechModel(r *http.Request) (any, error) {
	s.dictation.CancelDownload(r.PathValue("id"))
	return s.dictationView(), nil
}

func (s *Server) handleSaveDictationWord(r *http.Request) (any, error) {
	var req struct {
		Was  string `json:"was"`
		Word string `json:"word"`
		Note string `json:"note"`
	}
	if err := decode(r, &req); err != nil {
		return nil, err
	}
	return s.afterDictation(s.dictation.SaveWord(req.Was, dictation.Word{Word: req.Word, Note: req.Note}))
}

func (s *Server) handleRemoveDictationWord(r *http.Request) (any, error) {
	return s.afterDictation(s.dictation.RemoveWord(r.URL.Query().Get("word")))
}

func (s *Server) handleImportDictationWords(r *http.Request) (any, error) {
	words, err := dictation.WisprWords(r.Context(), s.cfg.Home)
	if err != nil {
		slog.Warn("failed to read the Wispr Flow dictionary", "err", err)
		return nil, fail(http.StatusBadGateway, "the Wispr Flow dictionary could not be read")
	}
	added, err := s.dictation.ImportWords(words)
	if err != nil {
		return nil, err
	}
	return map[string]any{"added": added, "view": s.dictationView()}, nil
}

func (s *Server) handleDictationHistory(r *http.Request) (any, error) {
	entries, totals, older, err := s.dictation.History()
	if err != nil {
		return nil, err
	}
	view := map[string]any{"entries": entries, "totals": totals}
	if older {
		view["older"] = s.abbrev(paths.DictationHistoryDir(s.config))
	}
	return view, nil
}

func (s *Server) handleDictationEvents(w http.ResponseWriter, r *http.Request, a auth.Access) {
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	defer s.auth.Track(a, cancel)()
	wake, unwatch := s.dictation.Watch()
	defer unwatch()
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	rc := http.NewResponseController(w)
	sw := &sseWriter{w: w}
	beat := time.Tick(heartbeat)
	for {
		data, err := json.Marshal(s.dictationView(), jsontext.AllowInvalidUTF8(true))
		if err != nil {
			return
		}
		sw.event("", "dictation", data)
		if rc.Flush() != nil {
			return
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(dictationEvery):
		}
		for changed := false; !changed; {
			select {
			case <-ctx.Done():
				return
			case <-wake:
				changed = true
			case <-beat:
				sw.event("", "ping", []byte("{}"))
				if rc.Flush() != nil {
					return
				}
			}
		}
	}
}

type dictationSocket struct {
	conn *websocket.Conn
	mu   sync.Mutex
}

func (d *dictationSocket) send(out dictationOut) error {
	data, err := json.Marshal(out, jsontext.AllowInvalidUTF8(true))
	if err != nil {
		return err
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	d.conn.SetWriteDeadline(time.Now().Add(termWrite))
	return d.conn.WriteMessage(websocket.TextMessage, data)
}

func (d *dictationSocket) follow(rec *dictation.Recording, received int64, wake <-chan struct{}, done <-chan struct{}) {
	defer logPanic()
	defer d.conn.Close()
	if d.send(dictationOut{T: "ready", ID: rec.ID, Received: received}) != nil {
		return
	}
	ping := time.Tick(dictationPing)
	seen, state := 0, ""
	for {
		select {
		case <-done:
			return
		case <-ping:
			d.conn.WriteControl(websocket.PingMessage, nil, time.Now().Add(termWrite))
		case _, ok := <-wake:
			if !ok {
				return
			}
			status := rec.Status(seen)
			for _, piece := range status.Pieces {
				if d.send(dictationOut{T: "piece", Piece: &piece}) != nil {
					return
				}
			}
			seen += len(status.Pieces)
			if status.State != state {
				state = status.State
				if d.send(dictationOut{T: "state", State: state, Msg: status.Error}) != nil {
					return
				}
			}
		}
	}
}

func (s *Server) dictationRequest(id string, in dictationIn) (dictation.Request, error) {
	st, err := s.loadState()
	if err != nil {
		return dictation.Request{}, err
	}
	_, p, err := s.project(st, id)
	if err != nil {
		return dictation.Request{}, err
	}
	agent := dictation.Agent{Antigravity: p.Antigravity(), Env: os.Environ()}
	if !agent.Antigravity {
		agent.Env = accounts.Env(p.Account, s.defaultAccount)
	}
	return dictation.Request{ID: in.ID, Project: nameOf(id), Agent: agent}, nil
}

func (s *Server) handleDictate(w http.ResponseWriter, r *http.Request, a auth.Access) {
	conn, err := termUpgrader.Upgrade(w, r, nil)
	if err != nil {
		slog.Debug("dictation upgrade refused", "err", err)
		return
	}
	defer conn.Close()
	defer s.auth.Track(a, closeSocket(conn))()
	d := &dictationSocket{conn: conn}
	conn.SetReadLimit(dictationFrame)
	alive := func(string) error { return conn.SetReadDeadline(time.Now().Add(dictationStale)) }
	alive("")
	conn.SetPongHandler(alive)
	done := make(chan struct{})
	defer close(done)

	var rec *dictation.Recording
	for {
		kind, data, err := conn.ReadMessage()
		if err != nil {
			return
		}
		alive("")
		if kind == websocket.BinaryMessage {
			if rec != nil {
				rec.Write(data)
			}
			continue
		}
		s.auth.Touch(a)
		var in dictationIn
		if json.Unmarshal(data, &in, jsontext.AllowInvalidUTF8(true)) != nil {
			return
		}
		switch {
		case in.T == "start" && rec == nil:
			req, err := s.dictationRequest(r.PathValue("project"), in)
			if err == nil {
				rec, err = s.dictation.Open(req)
			}
			if err != nil {
				d.send(dictationOut{T: "refused", Msg: err.Error()})
				return
			}
			received, wake, detach := rec.Attach()
			defer detach()
			go d.follow(rec, received, wake, done)
		case in.T == "stop" && rec != nil:
			rec.Stop()
		case in.T == "close" && rec != nil:
			rec.Cancel()
			return
		}
	}
}
