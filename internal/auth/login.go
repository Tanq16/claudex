package auth

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"fmt"
	"log/slog"
	"maps"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/tanq16/claudex/internal/respond"
	"golang.org/x/crypto/argon2"
)

const (
	argonTime    = 3
	argonMemory  = 64 * 1024
	argonThreads = 4
	argonKeyLen  = 32
	minPassword  = 12
	codeTries    = 3
)

var (
	b64        = base64.RawStdEncoding
	validName  = regexp.MustCompile(`^[a-z0-9._-]{1,32}$`)
	reserved   = []string{"root", "admin", "administrator", "user", "guest", "test"}
	dummyHash  = sync.OnceValue(func() string { return hashPassword(rand.Text()) })
	shortError = fmt.Sprintf("Use at least %d characters", minPassword)
)

type pendingLogin struct {
	userID  string
	expires time.Time
	tries   int
}

func hashPassword(pw string) string {
	salt := make([]byte, 16)
	rand.Read(salt)
	key := argon2.IDKey([]byte(pw), salt, argonTime, argonMemory, argonThreads, argonKeyLen)
	return fmt.Sprintf("$argon2id$v=%d$m=%d,t=%d,p=%d$%s$%s", argon2.Version, argonMemory, argonTime, argonThreads, b64.EncodeToString(salt), b64.EncodeToString(key))
}

func checkPassword(phc, pw string) (ok, stale bool) {
	parts := strings.Split(phc, "$")
	if len(parts) != 6 || parts[1] != "argon2id" || parts[2] != fmt.Sprintf("v=%d", argon2.Version) {
		return false, false
	}
	var m, t uint32
	var p uint8
	if _, err := fmt.Sscanf(parts[3], "m=%d,t=%d,p=%d", &m, &t, &p); err != nil {
		return false, false
	}
	salt, err := b64.DecodeString(parts[4])
	if err != nil {
		return false, false
	}
	want, err := b64.DecodeString(parts[5])
	if err != nil {
		return false, false
	}
	got := argon2.IDKey([]byte(pw), salt, t, m, p, uint32(len(want)))
	ok = subtle.ConstantTimeCompare(got, want) == 1
	return ok, m != argonMemory || t != argonTime || p != argonThreads || len(want) != argonKeyLen
}

func (a *Auth) hashed(ctx context.Context, fn func()) error {
	select {
	case a.hashes <- struct{}{}:
	case <-ctx.Done():
		return ctx.Err()
	}
	defer func() { <-a.hashes }()
	fn()
	return nil
}

func (a *Auth) verify(ctx context.Context, phc, pw string) (ok, stale bool, err error) {
	err = a.hashed(ctx, func() {
		if phc == "" {
			phc = dummyHash()
		}
		ok, stale = checkPassword(phc, pw)
	})
	return ok, stale, err
}

func (a *Auth) hash(ctx context.Context, pw string) (phc string, err error) {
	err = a.hashed(ctx, func() { phc = hashPassword(pw) })
	return phc, err
}

func (a *Auth) checkUsername(name string) string {
	if !validName.MatchString(name) {
		return "Use 1 to 32 lowercase letters, digits, dots, dashes, or underscores"
	}
	if slices.Contains(reserved, name) || name == a.cfg.App {
		return "Pick a less guessable username"
	}
	return ""
}

func normalize(name string) string {
	return strings.ToLower(strings.TrimSpace(name))
}

func (a *Auth) setupMatches(token string) bool {
	return a.setupToken != "" && subtle.ConstantTimeCompare([]byte(a.setupToken), []byte(strings.TrimSpace(token))) == 1
}

func (a *Auth) HandleSetupStatus(w http.ResponseWriter, r *http.Request, _ Access) {
	a.mu.Lock()
	pending := a.setupToken != ""
	a.mu.Unlock()
	respond.JSON(w, r, http.StatusOK, map[string]bool{"pending": pending})
}

func (a *Auth) HandleSetup(w http.ResponseWriter, r *http.Request, _ Access) {
	var in struct {
		Token    string `json:"token"`
		Username string `json:"username"`
		Password string `json:"password"`
	}
	if !decode(w, r, &in) {
		return
	}
	a.mu.Lock()
	open := a.setupMatches(in.Token)
	a.mu.Unlock()
	if !open {
		failField(w, r, http.StatusForbidden, "token", "That setup token is not valid")
		return
	}
	name := normalize(in.Username)
	if msg := a.checkUsername(name); msg != "" {
		failField(w, r, http.StatusBadRequest, "username", msg)
		return
	}
	if utf8.RuneCountInString(in.Password) < minPassword {
		failField(w, r, http.StatusBadRequest, "password", shortError)
		return
	}
	phc, err := a.hash(r.Context(), in.Password)
	if err != nil {
		return
	}
	a.mu.Lock()
	if !a.setupMatches(in.Token) {
		a.mu.Unlock()
		failField(w, r, http.StatusForbidden, "token", "That setup token is not valid")
		return
	}
	if a.userNamed(name) != nil {
		a.mu.Unlock()
		failField(w, r, http.StatusConflict, "username", "That username is taken")
		return
	}
	u := &User{ID: rand.Text(), Username: name, PasswordHash: phc}
	next := maps.Clone(a.users)
	next[u.ID] = u
	if err := a.write(usersFile, next); err != nil {
		a.mu.Unlock()
		slog.Error("failed to save the first account", "err", err)
		respond.Error(w, r, http.StatusInternalServerError, "The account could not be saved")
		return
	}
	a.users = next
	a.setupToken = ""
	value, err := a.newSession(u.ID)
	a.mu.Unlock()
	a.event(r, "setup.completed", name, "")
	if err != nil {
		slog.Error("failed to save a new session", "err", err)
		respond.Error(w, r, http.StatusInternalServerError, "The account was created, but the sign-in could not be saved. Sign in again.")
		return
	}
	a.cookie(w, sessionSuffix, value, sessionAbsolute)
	respond.JSON(w, r, http.StatusOK, map[string]string{"next": "done"})
}

func (a *Auth) userNamed(name string) *User {
	for _, u := range a.users {
		if u.Username == name {
			return u
		}
	}
	return nil
}

func (a *Auth) HandleLogin(w http.ResponseWriter, r *http.Request, _ Access) {
	var in struct {
		Username string `json:"username"`
		Password string `json:"password"`
	}
	if !decode(w, r, &in) {
		return
	}
	name := normalize(in.Username)
	a.mu.Lock()
	var u User
	found := a.userNamed(name)
	if found != nil {
		u = *found
	}
	a.mu.Unlock()
	ok, stale, err := a.verify(r.Context(), u.PasswordHash, in.Password)
	if err != nil {
		return
	}
	if found == nil || !ok {
		detail := "wrong password"
		if found == nil {
			detail = "unknown username"
		}
		a.event(r, "login.failure", name, detail)
		respond.Error(w, r, http.StatusUnauthorized, "Wrong username or password")
		return
	}
	if stale {
		if fresh, err := a.hash(r.Context(), in.Password); err == nil {
			err := a.updateUser(u.ID, func(c *User) error {
				if c.PasswordHash == u.PasswordHash {
					c.PasswordHash = fresh
				}
				return nil
			})
			if err != nil {
				slog.Error("failed to save a rehashed password", "err", err)
			}
		}
	}
	if u.TOTPSecret != "" {
		value := secret()
		a.mu.Lock()
		a.logins[digest(value)] = &pendingLogin{userID: u.ID, expires: time.Now().Add(loginTTL)}
		a.mu.Unlock()
		a.cookie(w, loginSuffix, value, loginTTL)
		respond.JSON(w, r, http.StatusOK, map[string]string{"next": "code"})
		return
	}
	a.finish(w, r, u)
}

func (a *Auth) HandleLoginCode(w http.ResponseWriter, r *http.Request, _ Access) {
	var in struct {
		Code string `json:"code"`
	}
	if !decode(w, r, &in) {
		return
	}
	again := map[string]any{"error": "Sign in again", "restart": true}
	c, err := r.Cookie(a.cfg.App + loginSuffix)
	if err != nil {
		respond.JSON(w, r, http.StatusUnauthorized, again)
		return
	}
	hash := digest(c.Value)
	now := time.Now()
	a.mu.Lock()
	p := a.logins[hash]
	var u *User
	if p != nil {
		u = a.users[p.userID]
	}
	if p == nil || u == nil || now.After(p.expires) {
		delete(a.logins, hash)
		a.mu.Unlock()
		respond.JSON(w, r, http.StatusUnauthorized, again)
		return
	}
	step, ok := acceptCode(u, strings.TrimSpace(in.Code), now)
	if !ok {
		p.tries++
		restart := p.tries >= codeTries
		if restart {
			delete(a.logins, hash)
		}
		name := u.Username
		a.mu.Unlock()
		a.event(r, "login.failure", name, "wrong code")
		respond.JSON(w, r, http.StatusUnauthorized, map[string]any{"error": "That code didn't work", "restart": restart})
		return
	}
	if err := a.updateUserLocked(u.ID, func(c *User) error {
		c.TOTPLastStep = step
		return nil
	}); err != nil {
		a.mu.Unlock()
		slog.Error("failed to save the accepted code step", "err", err)
		respond.Error(w, r, http.StatusInternalServerError, "The sign-in could not be saved")
		return
	}
	user := *a.users[u.ID]
	delete(a.logins, hash)
	a.mu.Unlock()
	a.cookie(w, loginSuffix, "", -time.Second)
	a.finish(w, r, user)
}

func (a *Auth) finish(w http.ResponseWriter, r *http.Request, u User) {
	a.mu.Lock()
	value, err := a.newSession(u.ID)
	a.mu.Unlock()
	if err != nil {
		slog.Error("failed to save a new session", "err", err)
		respond.Error(w, r, http.StatusInternalServerError, "The sign-in could not be saved")
		return
	}
	a.cookie(w, sessionSuffix, value, sessionAbsolute)
	a.event(r, "login.success", u.Username, "")
	respond.JSON(w, r, http.StatusOK, map[string]string{"next": "done"})
}

func (a *Auth) HandleMe(w http.ResponseWriter, r *http.Request, acc Access) {
	respond.JSON(w, r, http.StatusOK, map[string]any{"username": acc.User.Username, "mfa": acc.User.TOTPSecret != ""})
}

func (a *Auth) HandlePassword(w http.ResponseWriter, r *http.Request, acc Access) {
	var in struct {
		Current  string `json:"current"`
		Password string `json:"password"`
	}
	if !decode(w, r, &in) {
		return
	}
	if !a.passwordHolds(w, r, acc, in.Current) {
		return
	}
	if utf8.RuneCountInString(in.Password) < minPassword {
		failField(w, r, http.StatusBadRequest, "password", shortError)
		return
	}
	phc, err := a.hash(r.Context(), in.Password)
	if err != nil {
		return
	}
	err = a.updateUser(acc.User.ID, func(u *User) error {
		u.PasswordHash = phc
		return nil
	})
	if err != nil {
		slog.Error("failed to save a password change", "err", err)
		respond.Error(w, r, http.StatusInternalServerError, "The new password could not be saved")
		return
	}
	a.event(r, "password.changed", acc.User.Username, "")
	a.mu.Lock()
	err = a.endSessions(func(hash string, s *Session) bool { return s.UserID == acc.User.ID && hash != acc.Session })
	a.mu.Unlock()
	if err != nil {
		slog.Error("failed to sign out other devices after a password change", "err", err)
		respond.Error(w, r, http.StatusInternalServerError, "The password changed, but other devices could not be signed out")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *Auth) passwordHolds(w http.ResponseWriter, r *http.Request, acc Access, pw string) bool {
	ok, _, err := a.verify(r.Context(), acc.User.PasswordHash, pw)
	if err != nil {
		return false
	}
	if !ok {
		a.event(r, "login.failure", acc.User.Username, "wrong current password")
		failField(w, r, http.StatusForbidden, "current", "Wrong password")
	}
	return ok
}

func (a *Auth) updateUser(id string, change func(u *User) error) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.updateUserLocked(id, change)
}

func (a *Auth) updateUserLocked(id string, change func(u *User) error) error {
	u := a.users[id]
	if u == nil {
		return fmt.Errorf("user %s no longer exists", id)
	}
	c := *u
	if err := change(&c); err != nil {
		return err
	}
	next := maps.Clone(a.users)
	next[id] = &c
	if err := a.write(usersFile, next); err != nil {
		return err
	}
	a.users = next
	return nil
}
