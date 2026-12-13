package auth

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json/v2"
	"log/slog"
	"net/http"
	"net/netip"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/tanq16/claudex/internal/fsutil"
)

const (
	usersFile    = "users.json"
	sessionsFile = "sessions.json"
	bodyLimit    = 4 << 10
)

type Config struct {
	App            string
	Name           string
	Dir            string
	TrustedProxies []netip.Prefix
}

type User struct {
	ID           string `json:"id"`
	Username     string `json:"username"`
	PasswordHash string `json:"password_hash"`
	TOTPSecret   string `json:"totp_secret,omitempty"`
	TOTPLastStep int64  `json:"totp_last_step,omitzero"`
}

type Session struct {
	UserID   string    `json:"user_id"`
	Created  time.Time `json:"created"`
	LastSeen time.Time `json:"last_seen"`
}

type Auth struct {
	cfg        Config
	mu         sync.Mutex
	users      map[string]*User
	sessions   map[string]*Session
	logins     map[string]*pendingLogin
	setupToken string
	dirty      bool
	hashes     chan struct{}
	closers    closers
	evMu       sync.Mutex
	events     []Event
}

func New(cfg Config) (*Auth, error) {
	if err := os.MkdirAll(cfg.Dir, 0o700); err != nil {
		return nil, err
	}
	a := &Auth{
		cfg:      cfg,
		users:    map[string]*User{},
		sessions: map[string]*Session{},
		logins:   map[string]*pendingLogin{},
		hashes:   make(chan struct{}, 2),
	}
	if err := fsutil.ReadJSON(a.path(usersFile), &a.users); err != nil {
		return nil, err
	}
	if err := fsutil.ReadJSON(a.path(sessionsFile), &a.sessions); err != nil {
		return nil, err
	}
	if a.users == nil {
		a.users = map[string]*User{}
	}
	if a.sessions == nil {
		a.sessions = map[string]*Session{}
	}
	a.openSetup()
	return a, nil
}

func (a *Auth) path(name string) string {
	return filepath.Join(a.cfg.Dir, name)
}

func (a *Auth) write(name string, v any) error {
	return fsutil.WriteJSON(a.path(name), v)
}

func (a *Auth) saveLogged(name string) {
	var v any = a.users
	if name == sessionsFile {
		v = a.sessions
	}
	if err := a.write(name, v); err != nil {
		slog.Error("failed to save auth state", "file", name, "err", err)
	}
}

func (a *Auth) openSetup() {
	if len(a.users) > 0 {
		a.setupToken = ""
		return
	}
	if a.setupToken == "" {
		a.setupToken = rand.Text()
		slog.Info("no account exists yet; open the app and enter this setup token", "setup_token", a.setupToken)
	}
}

func digest(value string) string {
	sum := sha256.Sum256([]byte(value))
	return hex.EncodeToString(sum[:])
}

func decode(w http.ResponseWriter, r *http.Request, v any) bool {
	if err := json.UnmarshalRead(http.MaxBytesReader(w, r.Body, bodyLimit), v); err != nil {
		fail(w, http.StatusBadRequest, "the request body is not valid JSON")
		return false
	}
	return true
}

func reply(w http.ResponseWriter, status int, v any) {
	if v == nil {
		w.WriteHeader(status)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	if err := json.MarshalWrite(w, v); err != nil {
		slog.Error("failed to encode an auth response", "err", err)
	}
}

func fail(w http.ResponseWriter, status int, msg string) {
	reply(w, status, map[string]string{"error": msg})
}

func failField(w http.ResponseWriter, status int, field, msg string) {
	reply(w, status, map[string]string{"error": msg, "field": field})
}
