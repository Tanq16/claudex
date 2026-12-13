package auth

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"net/http"
	"sync"
	"time"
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
	u := a.users[s.UserID]
	if u == nil || now.Sub(s.LastSeen) > sessionIdle || now.Sub(s.Created) > sessionAbsolute {
		a.endSession(hash)
		a.dirty = true
		return Access{}, false
	}
	s.LastSeen = now
	a.dirty = true
	return Access{User: *u, Session: hash}, true
}

func (a *Auth) newSession(userID string) string {
	value := secret()
	now := time.Now()
	a.sessions[digest(value)] = &Session{UserID: userID, Created: now, LastSeen: now}
	a.saveLogged(sessionsFile)
	return value
}

func (a *Auth) endSession(hash string) {
	delete(a.sessions, hash)
	a.closers.close(hash)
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

func (a *Auth) sweep(now time.Time) {
	a.mu.Lock()
	defer a.mu.Unlock()
	for hash, s := range a.sessions {
		if a.users[s.UserID] == nil || now.Sub(s.LastSeen) > sessionIdle || now.Sub(s.Created) > sessionAbsolute {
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
	a.endSession(acc.Session)
	a.saveLogged(sessionsFile)
	a.mu.Unlock()
	a.cookie(w, sessionSuffix, "", -time.Second)
	reply(w, http.StatusNoContent, nil)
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
		go (*p)()
	}
}
