package server

import (
	"cmp"
	"context"
	"embed"
	"encoding/json/v2"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"maps"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"runtime/debug"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/tanq16/claudex/internal/agy"
	"github.com/tanq16/claudex/internal/attached"
	"github.com/tanq16/claudex/internal/images"
	"github.com/tanq16/claudex/internal/paths"
	"github.com/tanq16/claudex/internal/state"
	"github.com/tanq16/claudex/internal/update"
	"github.com/tanq16/claudex/internal/workspace"
)

//go:embed static
var staticFiles embed.FS

const (
	maxJSONBody   = 32 << 20
	maxPromptBody = 32 << 20
	maxUploadBody = 1 << 30
	gzipMin       = 1 << 10
)

type Config struct {
	Listen      string
	ConfigDir   string
	Root        string
	Home        string
	Version     string
	Shell       string
	Interactive bool
}

type Server struct {
	cfg            Config
	ctx            context.Context
	cancel         context.CancelFunc
	ln             net.Listener
	lock           *os.File
	config         string
	root           string
	defaultAccount string
	host           *attached.Host
	images         *images.Store
	assets         map[string]func() (*asset, error)
	mu             sync.Mutex
	mux            *http.ServeMux
	schemaTried    atomic.Bool
	agyMu          sync.Mutex
	agyModels      []agy.Model
	agyFetched     time.Time
	usageMu        sync.Mutex
	usage          *usageView
	updater        *update.Client
	updating       atomic.Bool
	restart        chan string
}

func New(cfg Config) *Server {
	ctx, cancel := context.WithCancel(context.Background())
	return &Server{cfg: cfg, ctx: ctx, cancel: cancel, mux: http.NewServeMux(), updater: update.New(cfg.Version), restart: make(chan string, 1)}
}

func (s *Server) Setup() (err error) {
	staticFS, err := fs.Sub(staticFiles, "static")
	if err != nil {
		return err
	}
	if s.assets, err = loadAssets(staticFS); err != nil {
		return fmt.Errorf("indexing the static assets: %w", err)
	}
	if s.ln, err = net.Listen("tcp", s.cfg.Listen); err != nil {
		return err
	}
	defer func() {
		if err != nil {
			s.ln.Close()
		}
	}()

	if s.config, err = filepath.Abs(cmp.Or(s.cfg.ConfigDir, paths.ConfigDir(s.cfg.Home))); err != nil {
		return fmt.Errorf("resolving the config directory %s: %w", s.cfg.ConfigDir, err)
	}

	if s.cfg.Root == "" {
		s.cfg.Root = paths.ProjectsDir(s.config)
		if err := os.MkdirAll(s.cfg.Root, 0o700); err != nil {
			return fmt.Errorf("creating the projects directory: %w", err)
		}
	}
	root, err := filepath.Abs(s.cfg.Root)
	if err == nil {
		root, err = filepath.EvalSymlinks(root)
	}
	if err != nil {
		return fmt.Errorf("resolving the root %s: %w", s.cfg.Root, err)
	}
	if info, err := os.Stat(root); err != nil || !info.IsDir() {
		return fmt.Errorf("root %s is not a directory", root)
	}
	s.root = root

	if err := workspace.EnsureRemotePresets(paths.RemotePresetsDir(s.config)); err != nil {
		return fmt.Errorf("creating the remote presets directory: %w", err)
	}
	if err := s.lockConfig(); err != nil {
		return err
	}
	if _, err := state.Load(paths.StateFile(s.config)); err != nil {
		return err
	}

	s.defaultAccount = paths.DefaultAccount(s.cfg.Home)

	if s.images, err = images.New(paths.ImagesDir(s.config), "/api/images/"); err != nil {
		return fmt.Errorf("creating the image store: %w", err)
	}
	s.host = attached.NewHost(s.images, logAttached)
	if err := s.resumeAttached(); err != nil {
		return err
	}
	go func() {
		prune := time.Tick(24 * time.Hour)
		for {
			select {
			case <-s.ctx.Done():
				return
			case <-prune:
				if err := s.images.Prune(); err != nil {
					slog.Warn("could not prune the image store", "err", err)
				}
			case <-s.host.Changed():
				s.syncAttached()
			}
		}
	}()

	s.mux.HandleFunc("GET /static/", s.handleStatic)
	s.mux.HandleFunc("GET /sw.js", s.handleServiceWorker)

	s.mux.HandleFunc("GET /api/state", s.api(s.handleState))
	s.mux.HandleFunc("GET /api/repos", s.api(s.handleRepos))

	s.mux.HandleFunc("POST /api/sessions", s.api(s.handleStart))
	s.mux.HandleFunc("POST /api/projects/{name}/stop", s.api(s.handleStop))
	s.mux.HandleFunc("POST /api/projects/{name}/restart", s.api(s.handleRestart))
	s.mux.HandleFunc("PUT /api/projects/{name}/connectors", s.api(s.handleSetConnectors))

	s.mux.HandleFunc("POST /api/projects/{name}/clean", s.api(s.handleClean))
	s.mux.HandleFunc("GET /api/projects/{name}/presets", s.api(s.handlePresetStatus))
	s.mux.HandleFunc("PUT /api/projects/{name}/presets", s.api(s.handleApplyPresets))

	s.mux.HandleFunc("GET /api/events", s.handleEvents)
	s.mux.HandleFunc("GET /api/images/{file}", s.handleImage)
	s.mux.HandleFunc("GET /api/projects/{name}/history", s.api(s.handleHistory))
	s.mux.HandleFunc("POST /api/projects/{name}/shell", s.api(s.handleShell))
	s.mux.HandleFunc("POST /api/projects/{name}/prompt", s.api(s.handlePrompt))
	s.mux.HandleFunc("POST /api/projects/{name}/approvals/{id}", s.api(s.handleAnswer))
	s.mux.HandleFunc("POST /api/projects/{name}/interrupt", s.api(s.handleInterrupt))
	s.mux.HandleFunc("POST /api/projects/{name}/tasks/{task}/stop", s.api(s.handleStopTask))
	s.mux.HandleFunc("GET /api/projects/{name}/tasks/{task}/output", s.api(s.handleTaskOutput))
	s.mux.HandleFunc("PUT /api/projects/{name}/model", s.api(s.handleSetting((*attached.Session).SetModel, "model")))
	s.mux.HandleFunc("PUT /api/projects/{name}/effort", s.api(s.handleSetting((*attached.Session).SetEffort, "effort")))
	s.mux.HandleFunc("PUT /api/projects/{name}/permission-mode", s.api(s.handlePermissionMode))
	s.mux.HandleFunc("PUT /api/projects/{name}/schedule", s.api(s.handleSetSchedule))
	s.mux.HandleFunc("POST /api/projects/{name}/schedule/pause", s.api(s.handleSchedule((*attached.Session).PauseSchedule)))
	s.mux.HandleFunc("POST /api/projects/{name}/schedule/resume", s.api(s.handleSchedule((*attached.Session).ResumeSchedule)))
	s.mux.HandleFunc("DELETE /api/projects/{name}/schedule", s.api(s.handleSchedule((*attached.Session).StopSchedule)))
	s.mux.HandleFunc("POST /api/projects/{name}/later", s.api(s.handleAddLater))
	s.mux.HandleFunc("POST /api/projects/{name}/later/{id}/send", s.api(s.handleLater((*attached.Session).SendLaterNow)))
	s.mux.HandleFunc("DELETE /api/projects/{name}/later/{id}", s.api(s.handleLater((*attached.Session).RemoveLater)))

	s.mux.HandleFunc("GET /api/projects/{name}/tree", s.api(s.handleTree))
	s.mux.HandleFunc("GET /api/projects/{name}/git", s.api(s.handleGit))
	s.mux.HandleFunc("GET /api/projects/{name}/file", s.api(s.handleFile))
	s.mux.HandleFunc("GET /api/projects/{name}/raw", s.handleRaw)
	s.mux.HandleFunc("POST /api/projects/{name}/files", s.api(s.handleCreateFile))
	s.mux.HandleFunc("POST /api/projects/{name}/upload", s.api(s.handleUpload))

	s.mux.HandleFunc("GET /api/terminal", s.handleTerminal)
	s.mux.HandleFunc("GET /api/machine", s.api(s.handleMachine))
	s.mux.HandleFunc("GET /api/version", s.api(s.handleVersion))
	s.mux.HandleFunc("GET /api/update", s.api(s.handleCheckUpdate))
	s.mux.HandleFunc("POST /api/update", s.handleUpdate)
	s.mux.HandleFunc("GET /api/agy/models", s.api(s.handleAgyModels))
	s.mux.HandleFunc("POST /api/agy/apply-defaults", s.api(s.handleAgyApplyDefaults))
	s.mux.HandleFunc("GET /api/settings", s.api(s.handleSettings))
	s.mux.HandleFunc("GET /api/usage", s.api(s.handleUsage))
	s.mux.HandleFunc("POST /api/accounts/apply-defaults", s.api(s.handleApplyDefaults))
	s.mux.HandleFunc("POST /api/accounts/adopt", s.api(s.handleAdoptKey))
	s.mux.HandleFunc("POST /api/accounts/remove-key", s.api(s.handleRemoveKey))
	s.mux.HandleFunc("POST /api/accounts/clear-globals", s.api(s.handleClearGlobals))
	s.mux.HandleFunc("POST /api/agy/clear-globals", s.api(s.handleAgyClearGlobals))
	s.mux.HandleFunc("GET /api/defaults", s.api(s.handleDefaults))
	s.mux.HandleFunc("PUT /api/defaults", s.api(s.handleSetDefault))
	s.mux.HandleFunc("PUT /api/defaults/document", s.api(s.handleReplaceDefaults))
	s.mux.HandleFunc("DELETE /api/defaults", s.api(s.handleResetDefault))
	s.mux.HandleFunc("POST /api/defaults/refresh", s.api(s.handleRefreshSchema))
	s.mux.HandleFunc("POST /api/presets/remote", s.api(s.handleAddRemotePreset))
	s.mux.HandleFunc("POST /api/presets/remote/update", s.api(s.handleUpdateRemotePreset))
	s.mux.HandleFunc("POST /api/presets/remote/remove", s.api(s.handleRemoveRemotePreset))
	s.mux.HandleFunc("PUT /api/variables", s.api(s.handleSaveVariable))
	s.mux.HandleFunc("DELETE /api/variables/{name}", s.api(s.handleDeleteVariable))

	s.mux.HandleFunc("/api/", func(w http.ResponseWriter, r *http.Request) {
		writeError(w, http.StatusNotFound, "no such API route: "+r.Method+" "+r.URL.Path)
	})
	s.mux.HandleFunc("/", s.handleIndex)
	return nil
}

func (s *Server) lockConfig() error {
	f, err := os.OpenFile(paths.LockFile(s.config), os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return fmt.Errorf("opening the lock file: %w", err)
	}
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		f.Close()
		if errors.Is(err, syscall.EWOULDBLOCK) {
			return fmt.Errorf("another claudex is running with the config directory %s", s.config)
		}
		return fmt.Errorf("locking the config directory %s: %w", s.config, err)
	}
	s.lock = f
	return nil
}

func (s *Server) Run() (string, error) {
	slog.Info("listening", "addr", s.ln.Addr().String(), "root", s.root)
	srv := &http.Server{
		Handler:           http.NewCrossOriginProtection().Handler(s.mux),
		BaseContext:       func(net.Listener) context.Context { return s.ctx },
		ReadHeaderTimeout: 10 * time.Second,
	}
	errc := make(chan error, 1)
	go func() { errc <- srv.Serve(s.ln) }()

	signals := make(chan os.Signal, 1)
	signal.Notify(signals, os.Interrupt, syscall.SIGTERM)
	defer signal.Stop(signals)
	warned := false
	for {
		select {
		case err := <-errc:
			s.shutdown()
			return "", err
		case exe := <-s.restart:
			s.shutdown()
			return exe, nil
		case sig := <-signals:
			busy := s.host.Busy()
			if sig == syscall.SIGTERM || !s.cfg.Interactive || len(busy) == 0 || warned {
				s.shutdown()
				return "", nil
			}
			for _, name := range slices.Sorted(maps.Keys(busy)) {
				slog.Warn("attached session is busy", "session", name, "busy", busy[name])
			}
			slog.Warn("press Ctrl+C again to stop these sessions and exit")
			warned = true
		}
	}
}

func (s *Server) handleIndex(w http.ResponseWriter, r *http.Request) {
	data, err := staticFiles.ReadFile("static/index.html")
	if err != nil {
		http.Error(w, "Not found", http.StatusNotFound)
		return
	}
	w.Header().Set("Content-Type", "text/html")
	w.Write(data)
}

func (s *Server) handleServiceWorker(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "text/javascript")
	http.ServeFileFS(w, r, staticFiles, "static/sw.js")
}

type apiError struct {
	status int
	msg    string
}

func (e *apiError) Error() string { return e.msg }

func fail(status int, format string, args ...any) error {
	return &apiError{status: status, msg: fmt.Sprintf(format, args...)}
}

func statusOf(err error) int {
	if e, ok := errors.AsType[*apiError](err); ok {
		return e.status
	}
	if _, ok := errors.AsType[*attached.RefusedError](err); ok {
		return http.StatusBadGateway
	}
	if _, ok := errors.AsType[*workspace.StopError](err); ok {
		return http.StatusConflict
	}
	for _, target := range []error{attached.ErrRunning, attached.ErrNotRunning, attached.ErrClosing, attached.ErrScheduleRunning} {
		if errors.Is(err, target) {
			return http.StatusConflict
		}
	}
	switch {
	case errors.Is(err, attached.ErrNoRequest), errors.Is(err, attached.ErrNoSchedule), errors.Is(err, attached.ErrNoLater):
		return http.StatusNotFound
	case errors.Is(err, attached.ErrBadAnswer), errors.Is(err, attached.ErrUnsupported):
		return http.StatusBadRequest
	case errors.Is(err, context.DeadlineExceeded):
		return http.StatusGatewayTimeout
	}
	return http.StatusInternalServerError
}

func (s *Server) api(fn func(r *http.Request) (any, error)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		v, err := fn(r)
		if err != nil {
			status := statusOf(err)
			if status >= http.StatusInternalServerError {
				slog.Error("request failed", "method", r.Method, "path", r.URL.Path, "err", err)
			}
			writeError(w, status, err.Error())
			return
		}
		data, err := json.Marshal(v, json.Deterministic(true))
		if err != nil {
			slog.Error("failed to encode a response", "method", r.Method, "path", r.URL.Path, "err", err)
			writeError(w, http.StatusInternalServerError, "the response could not be encoded")
			return
		}
		jsonHeaders(w.Header())
		if len(data) >= gzipMin && acceptsGzip(r) {
			w.Header().Set("Content-Encoding", "gzip")
			data = gzipped(data)
		}
		w.Write(data)
	}
}

func jsonHeaders(h http.Header) {
	h.Set("Content-Type", "application/json")
	h.Add("Vary", "Accept-Encoding")
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	jsonHeaders(w.Header())
	w.WriteHeader(status)
	if err := json.MarshalWrite(w, v, json.Deterministic(true)); err != nil {
		slog.Error("failed to encode a response", "err", err)
	}
}

func logPanic() {
	if p := recover(); p != nil {
		slog.Error("recovered from a panic", "panic", p, "stack", string(debug.Stack()))
	}
}

func writeError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}

func decode(r *http.Request, v any) error {
	if err := json.UnmarshalRead(http.MaxBytesReader(nil, r.Body, maxJSONBody), v); err != nil {
		return fail(http.StatusBadRequest, "the request body is not valid JSON: %v", err)
	}
	return nil
}

func parseForm(r *http.Request, limit int64, what string) error {
	r.Body = http.MaxBytesReader(nil, r.Body, limit)
	err := r.ParseMultipartForm(maxUploadMem)
	if _, ok := errors.AsType[*http.MaxBytesError](err); ok {
		return fail(http.StatusRequestEntityTooLarge, "the %s is over %d MiB", what, limit>>20)
	}
	if err != nil {
		return fail(http.StatusBadRequest, "the %s is not a multipart form: %v", what, err)
	}
	return nil
}

func (s *Server) abbrev(path string) string {
	return paths.Abbreviate(s.cfg.Home, path)
}

func (s *Server) loadState() (*state.State, error) {
	return state.Load(paths.StateFile(s.config))
}

func (s *Server) saveState(st *state.State) error {
	return st.Save(paths.StateFile(s.config))
}

func (s *Server) dirOf(name string) (string, error) {
	if name == "" || name != filepath.Base(name) || strings.HasPrefix(name, ".") {
		return "", fail(http.StatusBadRequest, "%q is not a project name", name)
	}
	return filepath.Join(s.root, name), nil
}

func (s *Server) projectDir(name string) (string, error) {
	dir, err := s.dirOf(name)
	if err != nil {
		return "", err
	}
	if err := s.requireDir(name, dir); err != nil {
		return "", err
	}
	return dir, nil
}

func (s *Server) project(st *state.State, name string) (string, state.Project, error) {
	dir, err := s.projectDir(name)
	if err != nil {
		return "", state.Project{}, err
	}
	return dir, s.entry(st, dir), nil
}

func (s *Server) entry(st *state.State, dir string) state.Project {
	p, ok := st.Projects[dir]
	if !ok {
		p.Account = s.defaultAccount
	}
	return p
}

func (s *Server) resolveAccount(v string) (string, error) {
	discovered := paths.DiscoverAccounts(s.cfg.Home)
	if v == "" {
		if def := paths.DefaultAccount(s.cfg.Home); slices.Contains(discovered, def) {
			return def, nil
		}
		return discovered[0], nil
	}
	dir := filepath.Clean(paths.Expand(s.cfg.Home, v))
	if !slices.Contains(discovered, dir) {
		return "", fail(http.StatusBadRequest, "%s is not a discovered account", v)
	}
	return dir, nil
}
