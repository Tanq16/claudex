package auth

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"log/slog"
	"maps"
	"net/http"
	"runtime/debug"
	"sync"
	"time"

	"github.com/tanq16/claudex/internal/respond"
)

const (
	sessionSuffix   = "_session"
	loginSuffix     = "_login"
	sessionIdle     = 24 * time.Hour
	sessionAbsolute = 7 * 24 * time.Hour
	loginTTL        = 5 * time.Minute
)

func (a *Auth) cookie(w http.ResponseWriter, suffix, value string, maxAge time.Duration) {
	http.SetCookie(w, &http.Cookie{
		Name:     a.cfg.App + suffix,
		Value:    value,
		Path:     "/",
		MaxAge:   int(maxAge / time.Second),
		Secure:   true,
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
	})
}

func secret() string {
	b := make([]byte, 32)
	rand.Read(b)
	return base64.RawURLEncoding.EncodeToString(b)
}

func (a *Auth) session(value string) (Access, bool) {
	hash := digest(value)
	now := time.Now()
	a.mu.Lock()
	defer a.mu.Unlock()
	s := a.sessions[hash]
	if s == nil {
		return Access{}, false
	}
	if a.expired(s, now) {
		a.endSession(hash)
		a.dirty = true
		return Access{}, false
	}
	s.LastSeen = now
	a.dirty = true
	return Access{User: *a.users[s.UserID], Session: hash}, true
}

func (a *Auth) newSession(userID string) (string, error) {
	value := secret()
	now := time.Now()
	next := maps.Clone(a.sessions)
	next[digest(value)] = &Session{UserID: userID, Created: now, LastSeen: now}
	if err := a.write(sessionsFile, next); err != nil {
		return "", err
	}
	a.sessions = next
	return value, nil
}

func (a *Auth) endSession(hash string) {
	delete(a.sessions, hash)
	a.closers.close(hash)
}

func (a *Auth) endSessions(drop func(hash string, s *Session) bool) error {
	next := maps.Clone(a.sessions)
	maps.DeleteFunc(next, drop)
	if err := a.write(sessionsFile, next); err != nil {
		return err
	}
	for hash := range a.sessions {
		if _, kept := next[hash]; !kept {
			a.closers.close(hash)
		}
	}
	a.sessions = next
	return nil
}

func (a *Auth) Touch(acc Access) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if s := a.sessions[acc.Session]; s != nil {
		s.LastSeen = time.Now()
		a.dirty = true
	}
}

func (a *Auth) Sweep(ctx context.Context) {
	tick := time.Tick(time.Minute)
	for {
		select {
		case <-ctx.Done():
			return
		case now := <-tick:
			a.sweep(now)
		}
	}
}

func (a *Auth) expired(s *Session, now time.Time) bool {
	return a.users[s.UserID] == nil || now.Sub(s.LastSeen) > sessionIdle || now.Sub(s.Created) > sessionAbsolute
}

func (a *Auth) sweep(now time.Time) {
	a.mu.Lock()
	defer a.mu.Unlock()
	for hash, s := range a.sessions {
		if a.expired(s, now) {
			a.endSession(hash)
			a.dirty = true
		}
	}
	for hash, p := range a.logins {
		if now.After(p.expires) {
			delete(a.logins, hash)
		}
	}
	if a.dirty {
		a.dirty = false
		a.saveLogged(sessionsFile)
	}
}

func (a *Auth) HandleLogout(w http.ResponseWriter, r *http.Request, acc Access) {
	a.mu.Lock()
	err := a.endSessions(func(hash string, _ *Session) bool { return hash == acc.Session })
	a.mu.Unlock()
	if err != nil {
		slog.Error("failed to save a sign-out", "err", err)
		respond.Error(w, r, http.StatusInternalServerError, "You could not be signed out")
		return
	}
	a.cookie(w, sessionSuffix, "", -time.Second)
	w.WriteHeader(http.StatusNoContent)
}

func (a *Auth) Track(acc Access, close func()) (untrack func()) {
	return a.closers.add(acc.Session, close)
}

type closers struct {
	mu sync.Mutex
	m  map[string]map[*func()]struct{}
}

func (c *closers) add(key string, fn func()) func() {
	p := &fn
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.m == nil {
		c.m = map[string]map[*func()]struct{}{}
	}
	if c.m[key] == nil {
		c.m[key] = map[*func()]struct{}{}
	}
	c.m[key][p] = struct{}{}
	return func() {
		c.mu.Lock()
		defer c.mu.Unlock()
		delete(c.m[key], p)
		if len(c.m[key]) == 0 {
			delete(c.m, key)
		}
	}
}

func (c *closers) close(key string) {
	c.mu.Lock()
	fns := c.m[key]
	delete(c.m, key)
	c.mu.Unlock()
	for p := range fns {
		go func() {
			defer logPanic()
			(*p)()
		}()
	}
}

func logPanic() {
	if p := recover(); p != nil {
		slog.Error("recovered from a panic", "panic", p, "stack", string(debug.Stack()))
	}
}
