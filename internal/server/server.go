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
	"github.com/tanq16/claudex/internal/auth"
	"github.com/tanq16/claudex/internal/dictation"
	"github.com/tanq16/claudex/internal/images"
	"github.com/tanq16/claudex/internal/mcp"
	"github.com/tanq16/claudex/internal/paths"
	"github.com/tanq16/claudex/internal/respond"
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
	csp           = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
)

type Config struct {
	Listen      string
	ConfigDir   string
	Home        string
	Version     string
	Shell       string
	Interactive bool
}

type Server struct {
	cfg            Config
	auth           *auth.Auth
	ctx            context.Context
	cancel         context.CancelFunc
	lock           *os.File
	ln             net.Listener
	config         string
	defaultRoot    string
	roots          atomic.Pointer[[]string]
	defaultAccount string
	host           *attached.Host
	images         *images.Store
	mcp            *mcp.Gateway
	dictation      *dictation.Manager
	assets         map[string]func() (*asset, error)
	mu             sync.Mutex
	mux            *http.ServeMux
	schemaTried    atomic.Bool
	agySchemaTried atomic.Bool
	agyMu          sync.Mutex
	agyModels      []agy.Model
	agyFetched     time.Time
	usageMu        sync.Mutex
	usage          *usageView
	prMu           sync.Mutex
	prs            map[string]cachedPR
	updater        *update.Client
	updating       atomic.Bool
	restart        chan string
}

func New(cfg Config, a *auth.Auth) *Server {
	ctx, cancel := context.WithCancel(context.Background())
	return &Server{cfg: cfg, auth: a, ctx: ctx, cancel: cancel, mux: http.NewServeMux(), prs: map[string]cachedPR{}, updater: update.New(cfg.Version), restart: make(chan string, 1)}
}

func (s *Server) Setup() error {
	staticFS, err := fs.Sub(staticFiles, "static")
	if err != nil {
		return err
	}
	if s.assets, err = loadAssets(staticFS); err != nil {
		return fmt.Errorf("indexing the static assets: %w", err)
	}

	if s.config, err = filepath.Abs(cmp.Or(s.cfg.ConfigDir, paths.ConfigDir(s.cfg.Home))); err != nil {
		return fmt.Errorf("resolving the config directory %s: %w", s.cfg.ConfigDir, err)
	}

	if err := os.MkdirAll(paths.ProjectsDir(s.config), 0o700); err != nil {
		return fmt.Errorf("creating the projects directory: %w", err)
	}
	if s.defaultRoot, err = filepath.EvalSymlinks(paths.ProjectsDir(s.config)); err != nil {
		return fmt.Errorf("resolving the projects directory: %w", err)
	}

	if err := workspace.EnsureRemotePresets(paths.RemotePresetsDir(s.config)); err != nil {
		return fmt.Errorf("creating the remote presets directory: %w", err)
	}
	if err := s.lockConfig(); err != nil {
		return err
	}
	st, err := s.loadState()
	if err != nil {
		return err
	}
	s.useRoots(st)

	s.defaultAccount = paths.DefaultAccount(s.cfg.Home)

	if s.images, err = images.New(paths.ImagesDir(s.config), "/api/images/"); err != nil {
		return fmt.Errorf("creating the image store: %w", err)
	}
	if s.mcp, err = mcp.NewGateway(paths.MCPServersFile(s.config), s.cfg.Version); err != nil {
		return err
	}
	if s.dictation, err = dictation.New(s.ctx, dictation.Config{File: paths.DictationFile(s.config), Dir: paths.SpeechDir(s.config), HistoryDir: paths.DictationHistoryDir(s.config), Version: s.cfg.Version}); err != nil {
		return err
	}
	if s.ln, err = net.Listen("tcp", s.cfg.Listen); err != nil {
		return err
	}
	s.host = attached.NewHost(s.ctx, s.images, logAttached)
	s.resumeAttached(st, *s.roots.Load()...)
	go s.auth.Sweep(s.ctx)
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

	s.route("GET /static/", auth.Public, s.handleStatic)
	s.route("GET /sw.js", auth.Public, s.handleServiceWorker)

	s.route("GET /api/auth/setup", auth.Public, s.auth.HandleSetupStatus)
	s.route("POST /api/auth/setup", auth.Public, s.auth.HandleSetup)
	s.route("POST /api/auth/login", auth.Public, s.auth.HandleLogin)
	s.route("POST /api/auth/login/code", auth.Public, s.auth.HandleLoginCode)
	s.route("GET /api/auth/me", auth.Account, s.auth.HandleMe)
	s.route("POST /api/auth/logout", auth.Account, s.auth.HandleLogout)
	s.route("POST /api/auth/password", auth.Account, s.auth.HandlePassword)
	s.route("POST /api/auth/mfa", auth.Account, s.auth.HandleMFABegin)
	s.route("PUT /api/auth/mfa", auth.Account, s.auth.HandleMFAEnable)
	s.route("DELETE /api/auth/mfa", auth.Account, s.auth.HandleMFARemove)
	s.route("GET /api/auth/log", auth.Account, s.auth.HandleLog)

	s.route("GET /api/state", auth.Account, s.api(s.handleState))
	s.route("GET /api/repos", auth.Account, s.api(s.handleRepos))

	s.route("POST /api/roots", auth.Account, s.api(s.handleAddRoot))
	s.route("POST /api/roots/look", auth.Account, s.api(s.handleLookRoot))
	s.route("DELETE /api/roots/{id}", auth.Account, s.api(s.handleRemoveRoot))

	s.route("POST /api/sessions", auth.Account, s.api(s.handleStart))
	s.route("POST /api/sessions/command", auth.Account, s.api(s.handleCommand))
	s.route("POST /api/projects/{project}/stop", auth.Account, s.api(s.handleStop))
	s.route("POST /api/projects/{project}/opened", auth.Account, s.api(s.handleOpened))
	s.route("POST /api/projects/{project}/restart", auth.Account, s.api(s.handleRestart))
	s.route("PUT /api/projects/{project}/connectors", auth.Account, s.api(s.handleSetConnectors))

	s.route("POST /api/projects/{project}/clean", auth.Account, s.api(s.handleClean))
	s.route("GET /api/projects/{project}/presets", auth.Account, s.api(s.handlePresetStatus))
	s.route("PUT /api/projects/{project}/presets", auth.Account, s.api(s.handleApplyPresets))

	s.route("GET /api/events", auth.Account, s.handleEvents)
	s.route("GET /api/images/{file}", auth.Account, s.handleImage)
	s.route("GET /api/projects/{project}/history", auth.Account, s.api(s.handleHistory))
	s.route("POST /api/projects/{project}/shell", auth.Account, s.api(s.handleShell))
	s.route("POST /api/projects/{project}/prompt", auth.Account, s.api(s.handlePrompt))
	s.route("POST /api/projects/{project}/approvals/{id}", auth.Account, s.api(s.handleAnswer))
	s.route("POST /api/projects/{project}/interrupt", auth.Account, s.api(s.handleInterrupt))
	s.route("POST /api/projects/{project}/tasks/{task}/stop", auth.Account, s.api(s.handleStopTask))
	s.route("GET /api/projects/{project}/tasks/{task}/output", auth.Account, s.api(s.handleTaskOutput))
	s.route("PUT /api/projects/{project}/model", auth.Account, s.api(s.handleSetting((*attached.Session).SetModel, "model")))
	s.route("PUT /api/projects/{project}/effort", auth.Account, s.api(s.handleSetting((*attached.Session).SetEffort, "effort")))
	s.route("PUT /api/projects/{project}/permission-mode", auth.Account, s.api(s.handlePermissionMode))
	s.route("PUT /api/projects/{project}/schedule", auth.Account, s.api(s.handleSetSchedule))
	s.route("DELETE /api/projects/{project}/schedule", auth.Account, s.api(s.handleStopSchedule))
	s.route("PUT /api/projects/{project}/compaction", auth.Account, s.api(s.handleSetCompact))
	s.route("DELETE /api/projects/{project}/compaction", auth.Account, s.api(s.handleStopCompact))
	s.route("POST /api/projects/{project}/later", auth.Account, s.api(s.handleAddLater))
	s.route("POST /api/projects/{project}/later/{id}/send", auth.Account, s.api(s.handleWaiting((*attached.Session).SendLaterNow)))
	s.route("DELETE /api/projects/{project}/later/{id}", auth.Account, s.api(s.handleWaiting((*attached.Session).RemoveLater)))
	s.route("POST /api/projects/{project}/sequences", auth.Account, s.api(s.handleAddSequence))
	s.route("POST /api/projects/{project}/sequences/{id}/resume", auth.Account, s.api(s.handleWaiting((*attached.Session).ResumeSequence)))
	s.route("POST /api/projects/{project}/sequences/{id}/skip", auth.Account, s.api(s.handleWaiting((*attached.Session).SkipSequence)))
	s.route("DELETE /api/projects/{project}/sequences/{id}", auth.Account, s.api(s.handleWaiting((*attached.Session).RemoveSequence)))

	s.route("GET /api/projects/{project}/tree", auth.Account, s.api(s.handleTree))
	s.route("GET /api/projects/{project}/git", auth.Account, s.api(s.handleGit))
	s.route("GET /api/projects/{project}/file", auth.Account, s.handleFile)
	s.route("GET /api/projects/{project}/raw", auth.Account, s.handleRaw)
	s.route("GET /api/projects/{project}/page", auth.Account, s.handlePage)
	s.route("POST /api/projects/{project}/files", auth.Account, s.api(s.handleCreateFile))
	s.route("POST /api/projects/{project}/upload", auth.Account, s.api(s.handleUpload))

	s.route("GET /api/projects/{project}/dictate", auth.Account, s.handleDictate)
	s.route("GET /api/dictation", auth.Account, s.api(s.handleDictation))
	s.route("GET /api/dictation/events", auth.Account, s.handleDictationEvents)
	s.route("PUT /api/dictation/enabled", auth.Account, s.api(s.handleEnableDictation))
	s.route("POST /api/dictation/models", auth.Account, s.api(s.handleAddSpeechModel))
	s.route("POST /api/dictation/models/{id}/download", auth.Account, s.api(s.handleSpeechModel((*dictation.Manager).DownloadModel)))
	s.route("DELETE /api/dictation/models/{id}/download", auth.Account, s.api(s.handleCancelSpeechModel))
	s.route("POST /api/dictation/models/{id}/use", auth.Account, s.api(s.handleSpeechModel((*dictation.Manager).SelectModel)))
	s.route("DELETE /api/dictation/models/{id}", auth.Account, s.api(s.handleSpeechModel((*dictation.Manager).RemoveModel)))
	s.route("POST /api/dictation/words", auth.Account, s.api(s.handleSaveDictationWord))
	s.route("DELETE /api/dictation/words", auth.Account, s.api(s.handleRemoveDictationWord))
	s.route("POST /api/dictation/words/import", auth.Account, s.api(s.handleImportDictationWords))
	s.route("GET /api/dictation/history", auth.Account, s.api(s.handleDictationHistory))

	s.route("GET /api/terminal", auth.Account, s.handleTerminal)
	s.route("GET /api/machine", auth.Account, s.api(s.handleMachine))
	s.route("GET /api/version", auth.Account, s.api(s.handleVersion))
	s.route("GET /api/update", auth.Account, s.api(s.handleCheckUpdate))
	s.route("POST /api/update", auth.Account, s.handleUpdate)
	s.route("GET /api/agy/models", auth.Account, s.api(s.handleAgyModels))
	s.route("POST /api/agy/apply-defaults", auth.Account, s.api(s.handleAgyApplyDefaults))
	s.route("GET /api/settings", auth.Account, s.api(s.handleSettings))
	s.route("GET /api/usage", auth.Account, s.api(s.handleUsage))
	s.route("POST /api/accounts/apply-defaults", auth.Account, s.api(s.handleApplyDefaults))
	s.route("POST /api/accounts/adopt", auth.Account, s.api(s.handleAdoptKey))
	s.route("POST /api/accounts/remove-key", auth.Account, s.api(s.handleRemoveKey))
	s.route("POST /api/accounts/clear-globals", auth.Account, s.api(s.handleClearGlobals))
	s.route("POST /api/agy/clear-globals", auth.Account, s.api(s.handleAgyClearGlobals))
	s.route("GET /api/defaults", auth.Account, s.api(s.handleDefaults))
	s.route("PUT /api/defaults", auth.Account, s.api(s.handleSetDefault))
	s.route("DELETE /api/defaults", auth.Account, s.api(s.handleResetDefault))
	s.route("POST /api/defaults/restore", auth.Account, s.api(s.handleRestoreDefaults))
	s.route("POST /api/defaults/refresh", auth.Account, s.api(s.handleRefreshSchema))
	s.route("POST /api/presets/remote", auth.Account, s.api(s.handleAddRemotePreset))
	s.route("POST /api/presets/remote/look", auth.Account, s.api(s.handleLookRemotePreset))
	s.route("POST /api/presets/remote/pin", auth.Account, s.api(s.handlePinRemotePreset))
	s.route("POST /api/presets/remote/update", auth.Account, s.api(s.handleUpdateRemotePreset))
	s.route("POST /api/presets/remote/remove", auth.Account, s.api(s.handleRemoveRemotePreset))
	s.route("/mcp/{name}", auth.Public, s.handleMCPRelay)
	s.route("GET /api/mcp/servers", auth.Account, s.api(s.handleMCPServers))
	s.route("POST /api/mcp/servers", auth.Account, s.api(s.handleAddMCPServer))
	s.route("PUT /api/mcp/servers/{name}", auth.Account, s.api(s.handleUpdateMCPServer))
	s.route("DELETE /api/mcp/servers/{name}", auth.Account, s.api(s.handleRemoveMCPServer))
	s.route("POST /api/mcp/servers/{name}/sign-in", auth.Account, s.api(s.handleStartMCPSignIn))
	s.route("POST /api/mcp/servers/{name}/sign-out", auth.Account, s.api(s.handleMCPSignOut))
	s.route("POST /api/mcp/sign-in", auth.Account, s.api(s.handleFinishMCPSignIn))
	s.route("GET /api/snippets", auth.Account, s.api(s.handleSnippets))
	s.route("POST /api/snippets", auth.Account, s.api(s.handleAddSnippet))
	s.route("PUT /api/snippets/{id}", auth.Account, s.api(s.handleUpdateSnippet))
	s.route("DELETE /api/snippets/{id}", auth.Account, s.api(s.handleDeleteSnippet))
	s.route("POST /api/snippets/{id}/use", auth.Account, s.api(s.handleUseSnippet))

	s.route("/api/", auth.Account, func(w http.ResponseWriter, r *http.Request, _ auth.Access) {
		respond.Error(w, r, http.StatusNotFound, "no such API route: "+r.Method+" "+r.URL.Path)
	})
	s.route("/", auth.Public, s.handleIndex)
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
			return fmt.Errorf("another ClaudeX is running with the config directory %s", s.config)
		}
		return fmt.Errorf("locking the config directory %s: %w", s.config, err)
	}
	s.lock = f
	return nil
}

func (s *Server) Run() (string, error) {
	slog.Info("listening", "addr", s.ln.Addr().String(), "roots", *s.roots.Load())
	srv := &http.Server{
		Handler:           withHeaders(http.NewCrossOriginProtection().Handler(s.mux)),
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
			for _, id := range slices.Sorted(maps.Keys(busy)) {
				slog.Warn("attached session is busy", "session", id, "busy", busy[id])
			}
			slog.Warn("press Ctrl+C again to stop these sessions and exit")
			warned = true
		}
	}
}

func (s *Server) route(pattern string, lvl auth.Level, h auth.Handler) {
	s.mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
		acc, status := s.auth.Check(r, lvl)
		if status != 0 {
			respond.Error(w, r, status, http.StatusText(status))
			return
		}
		h(w, r, acc)
	})
}

func withHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("Content-Security-Policy", csp)
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Referrer-Policy", "same-origin")
		next.ServeHTTP(w, r)
	})
}

func (s *Server) handleIndex(w http.ResponseWriter, r *http.Request, _ auth.Access) {
	data, err := staticFiles.ReadFile("static/index.html")
	if err != nil {
		http.Error(w, "Not found", http.StatusNotFound)
		return
	}
	w.Header().Set("Content-Type", "text/html")
	w.Write(data)
}

func (s *Server) handleServiceWorker(w http.ResponseWriter, r *http.Request, _ auth.Access) {
	w.Header().Set("Content-Type", "text/javascript")
	http.ServeFileFS(w, r, staticFiles, "static/sw.js")
}

type apiError struct {
	status int
	msg    string
	field  string
}

func (e *apiError) Error() string { return e.msg }

func fail(status int, format string, args ...any) error {
	return &apiError{status: status, msg: fmt.Sprintf(format, args...)}
}

func failField(status int, field, format string, args ...any) error {
	return &apiError{status: status, msg: fmt.Sprintf(format, args...), field: field}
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
	case errors.Is(err, attached.ErrNoRequest), errors.Is(err, attached.ErrNoSchedule), errors.Is(err, attached.ErrNoLater), errors.Is(err, attached.ErrNoSequence):
		return http.StatusNotFound
	case errors.Is(err, attached.ErrBadAnswer), errors.Is(err, attached.ErrUnsupported):
		return http.StatusBadRequest
	case errors.Is(err, context.DeadlineExceeded):
		return http.StatusGatewayTimeout
	}
	return http.StatusInternalServerError
}

func (s *Server) api(fn func(r *http.Request) (any, error)) auth.Handler {
	return func(w http.ResponseWriter, r *http.Request, _ auth.Access) {
		v, err := fn(r)
		reply(w, r, v, err)
	}
}

func reply(w http.ResponseWriter, r *http.Request, v any, err error) {
	if err != nil {
		status := statusOf(err)
		if status >= http.StatusInternalServerError {
			slog.Error("request failed", "method", r.Method, "path", r.URL.Path, "err", err)
		}
		if e, ok := errors.AsType[*apiError](err); ok && e.field != "" {
			respond.JSON(w, r, status, map[string]string{"error": e.msg, "field": e.field})
			return
		}
		respond.Error(w, r, status, err.Error())
		return
	}
	respond.JSON(w, r, http.StatusOK, v)
}

func logPanic() {
	if p := recover(); p != nil {
		slog.Error("recovered from a panic", "panic", p, "stack", string(debug.Stack()))
	}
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

func (s *Server) dirOf(id string) (string, error) {
	in, name, _ := strings.Cut(id, idSep)
	if name == "" || name != filepath.Base(name) || strings.HasPrefix(name, ".") {
		return "", fail(http.StatusBadRequest, "%q is not a project", id)
	}
	roots := *s.roots.Load()
	i := slices.IndexFunc(roots, func(root string) bool { return rootID(root) == in })
	if i < 0 {
		return "", fail(http.StatusNotFound, "%s is not in a project root", name)
	}
	return filepath.Join(roots[i], name), nil
}

func (s *Server) projectDir(id string) (string, error) {
	dir, err := s.dirOf(id)
	if err != nil {
		return "", err
	}
	if err := s.requireDir(dir); err != nil {
		return "", err
	}
	return dir, nil
}

func (s *Server) project(st *state.State, id string) (string, state.Project, error) {
	dir, err := s.projectDir(id)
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
