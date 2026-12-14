package auth

import (
	"log/slog"
	"net/http"
	"net/netip"
	"slices"
	"strings"
	"time"

	"github.com/tanq16/claudex/internal/respond"
)

const eventKeep = 500

type Event struct {
	Time     time.Time `json:"time"`
	Event    string    `json:"event"`
	User     string    `json:"user"`
	ClientIP string    `json:"clientIp"`
	Detail   string    `json:"detail,omitempty"`
}

func (a *Auth) event(r *http.Request, name, user, detail string) {
	e := Event{Time: time.Now(), Event: name, User: user, ClientIP: a.clientIP(r), Detail: detail}
	slog.Info("auth event", "event", name, "user", user, "client_ip", e.ClientIP, "detail", detail)
	a.evMu.Lock()
	defer a.evMu.Unlock()
	a.events = append(a.events, e)
	if len(a.events) > eventKeep {
		a.events = a.events[len(a.events)-eventKeep:]
	}
}

func (a *Auth) HandleLog(w http.ResponseWriter, r *http.Request, _ Access) {
	a.evMu.Lock()
	list := slices.Clone(a.events)
	a.evMu.Unlock()
	slices.Reverse(list)
	if list == nil {
		list = []Event{}
	}
	respond.JSON(w, r, http.StatusOK, list)
}

func (a *Auth) clientIP(r *http.Request) string {
	ap, err := netip.ParseAddrPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	peer := ap.Addr().Unmap()
	trusted := slices.ContainsFunc(a.cfg.TrustedProxies, func(p netip.Prefix) bool { return p.Contains(peer) })
	lines := r.Header.Values("X-Forwarded-For")
	if !trusted || len(lines) == 0 {
		return peer.String()
	}
	last := lines[len(lines)-1]
	if i := strings.LastIndexByte(last, ','); i >= 0 {
		last = last[i+1:]
	}
	ip, err := netip.ParseAddr(strings.TrimSpace(last))
	if err != nil {
		return peer.String()
	}
	return ip.Unmap().String()
}
