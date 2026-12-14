package auth

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha1"
	"crypto/subtle"
	"encoding/base32"
	"encoding/binary"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/tanq16/claudex/internal/respond"
)

var (
	totpEncoding = base32.StdEncoding.WithPadding(base32.NoPadding)
	errMFAOn     = errors.New("two-factor is already on")
)

func hotp(key []byte, counter int64) string {
	mac := hmac.New(sha1.New, key)
	binary.Write(mac, binary.BigEndian, counter)
	sum := mac.Sum(nil)
	off := sum[len(sum)-1] & 0x0f
	code := binary.BigEndian.Uint32(sum[off:off+4]) & 0x7fffffff
	return fmt.Sprintf("%06d", code%1_000_000)
}

func matchStep(secret, code string, now time.Time) int64 {
	key, err := totpEncoding.DecodeString(secret)
	if err != nil || len(code) != 6 {
		return 0
	}
	step := now.Unix() / 30
	for s := step - 1; s <= step+1; s++ {
		if subtle.ConstantTimeCompare([]byte(hotp(key, s)), []byte(code)) == 1 {
			return s
		}
	}
	return 0
}

func (a *Auth) acceptCode(u *User, code string, now time.Time) bool {
	step := matchStep(u.TOTPSecret, code, now)
	if step <= u.TOTPLastStep {
		return false
	}
	u.TOTPLastStep = step
	return true
}

func (a *Auth) mfaOn(id string) bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	u := a.users[id]
	return u != nil && u.TOTPSecret != ""
}

func (a *Auth) HandleMFABegin(w http.ResponseWriter, r *http.Request, acc Access) {
	if a.mfaOn(acc.User.ID) {
		respond.Error(w, r, http.StatusConflict, "Two-factor is already on")
		return
	}
	key := make([]byte, 20)
	rand.Read(key)
	secret := totpEncoding.EncodeToString(key)
	uri := fmt.Sprintf("otpauth://totp/%s:%s?secret=%s&issuer=%s",
		url.PathEscape(a.cfg.Name), url.PathEscape(acc.User.Username), secret, url.PathEscape(a.cfg.Name))
	respond.JSON(w, r, http.StatusOK, map[string]string{"secret": secret, "uri": uri})
}

func (a *Auth) HandleMFAEnable(w http.ResponseWriter, r *http.Request, acc Access) {
	var in struct {
		Secret string `json:"secret"`
		Code   string `json:"code"`
	}
	if !decode(w, r, &in) {
		return
	}
	if key, err := totpEncoding.DecodeString(in.Secret); err != nil || len(key) != 20 {
		respond.Error(w, r, http.StatusBadRequest, "That secret is not valid")
		return
	}
	step := matchStep(in.Secret, strings.TrimSpace(in.Code), time.Now())
	if step == 0 {
		respond.Error(w, r, http.StatusBadRequest, "That code didn't work")
		return
	}
	err := a.updateUser(acc.User.ID, func(u *User) error {
		if u.TOTPSecret != "" {
			return errMFAOn
		}
		u.TOTPSecret = in.Secret
		u.TOTPLastStep = step
		return nil
	})
	if errors.Is(err, errMFAOn) {
		respond.Error(w, r, http.StatusConflict, "Two-factor is already on")
		return
	}
	if err != nil {
		slog.Error("failed to save two-factor enrollment", "err", err)
		respond.Error(w, r, http.StatusInternalServerError, "Two-factor could not be saved")
		return
	}
	a.event(r, "mfa.enrolled", acc.User.Username, "")
	w.WriteHeader(http.StatusNoContent)
}

func (a *Auth) HandleMFARemove(w http.ResponseWriter, r *http.Request, acc Access) {
	var in struct {
		Password string `json:"password"`
	}
	if !decode(w, r, &in) {
		return
	}
	if !a.passwordHolds(w, r, acc, in.Password) {
		return
	}
	err := a.updateUser(acc.User.ID, func(u *User) error {
		u.TOTPSecret = ""
		u.TOTPLastStep = 0
		return nil
	})
	if err != nil {
		slog.Error("failed to save two-factor removal", "err", err)
		respond.Error(w, r, http.StatusInternalServerError, "Two-factor could not be removed")
		return
	}
	a.event(r, "mfa.reset", acc.User.Username, "")
	w.WriteHeader(http.StatusNoContent)
}
