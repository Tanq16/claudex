package auth

import "net/http"

type Access struct {
	User    User
	Session string
}

type Handler func(w http.ResponseWriter, r *http.Request, a Access)

type Level struct {
	name string
}

var (
	Public  = Level{"public"}
	Account = Level{"account"}
)

func (a *Auth) Check(r *http.Request, lvl Level) (Access, int) {
	if lvl == Public {
		return Access{}, 0
	}
	c, err := r.Cookie(a.cfg.App + sessionSuffix)
	if err != nil {
		return Access{}, http.StatusUnauthorized
	}
	acc, ok := a.session(c.Value)
	if !ok {
		return Access{}, http.StatusUnauthorized
	}
	return acc, 0
}
