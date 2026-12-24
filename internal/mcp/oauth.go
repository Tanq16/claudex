package mcp

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"fmt"
	mathrand "math/rand/v2"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	CallbackPath = "/mcp-callback"

	signInTTL     = 10 * time.Minute
	refreshMargin = time.Minute
	offlineAccess = "offline_access"
)

var (
	metadataParam = regexp.MustCompile(`(?i)\bresource_metadata="?([^",\s]+)`)
	scopeParam    = regexp.MustCompile(`(?i)\bscope="([^"]+)"`)
	errorCode     = regexp.MustCompile(`^[a-z_]{1,64}$`)
	deadSignIn    = []string{"invalid_grant", "invalid_client", "unauthorized_client"}
)

type client struct {
	ID       string `json:"clientId"`
	Secret   string `json:"clientSecret,omitempty"`
	Basic    bool   `json:"basic,omitzero"`
	Endpoint string `json:"tokenEndpoint"`
	Resource string `json:"resource"`
}

type token struct {
	client
	Access  string    `json:"access"`
	Refresh string    `json:"refresh,omitempty"`
	Expires time.Time `json:"expires,omitzero"`
}

func (t *token) fresh() bool {
	return t.Expires.IsZero() || time.Until(t.Expires) > refreshMargin
}

type attempt struct {
	client
	server   Server
	started  time.Time
	state    string
	verifier string
	redirect string
	issuer   string
}

type resourceMeta struct {
	Resource string   `json:"resource"`
	Servers  []string `json:"authorization_servers"`
	Scopes   []string `json:"scopes_supported"`
}

type authMeta struct {
	Issuer       string   `json:"issuer"`
	Authorize    string   `json:"authorization_endpoint"`
	Token        string   `json:"token_endpoint"`
	Registration string   `json:"registration_endpoint"`
	Scopes       []string `json:"scopes_supported"`
	AuthMethods  []string `json:"token_endpoint_auth_methods_supported"`
	PKCEMethods  []string `json:"code_challenge_methods_supported"`
}

type discovery struct {
	authMeta
	resource string
	scope    string
}

type SignIn struct {
	URL   string `json:"url"`
	Paste bool   `json:"paste"`
}

type oauthError struct {
	status int
	code   string
}

func (e *oauthError) Error() string {
	if e.code != "" {
		return e.code
	}
	return fmt.Sprintf("HTTP %d", e.status)
}

func trusted(s Server, raw string) bool {
	u, err := url.Parse(raw)
	return err == nil && u.Host != "" && (u.Scheme == "https" || u.Scheme == "http" && strings.HasPrefix(s.URL, "http://"))
}

func sameID(a, b string) bool {
	return strings.TrimSuffix(a, "/") == strings.TrimSuffix(b, "/")
}

func covers(resource, target string) bool {
	r, err := url.Parse(resource)
	if err != nil {
		return false
	}
	t, err := url.Parse(target)
	if err != nil {
		return false
	}
	return r.Scheme == t.Scheme && strings.EqualFold(r.Host, t.Host) && strings.HasPrefix(strings.TrimSuffix(t.Path, "/")+"/", strings.TrimSuffix(r.Path, "/")+"/")
}

func wellKnown(raw, kind string) []string {
	u, err := url.Parse(raw)
	if err != nil {
		return nil
	}
	origin, path := u.Scheme+"://"+u.Host, strings.TrimSuffix(u.EscapedPath(), "/")
	return slices.Compact([]string{origin + "/.well-known/" + kind + path, origin + "/.well-known/" + kind})
}

func (g *Gateway) fetchJSON(ctx context.Context, s Server, address string, v any) bool {
	if !trusted(s, address) {
		return false
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return false
	}
	req.Header.Set("Accept", "application/json")
	resp, err := g.short.Do(req)
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	return resp.StatusCode == http.StatusOK && readLimited(resp.Body, v) == nil
}

func (g *Gateway) discover(ctx context.Context, s Server) (*discovery, error) {
	resp, err := g.probe(ctx, s)
	if err != nil {
		return nil, unreachable(s.Name, err)
	}
	challenge := strings.Join(resp.Header.Values("WWW-Authenticate"), ", ")
	addresses := wellKnown(s.URL, "oauth-protected-resource")
	if m := metadataParam.FindStringSubmatch(challenge); m != nil {
		addresses = append([]string{m[1]}, addresses...)
	}
	var res resourceMeta
	for _, address := range addresses {
		var found resourceMeta
		if g.fetchJSON(ctx, s, address, &found) {
			res = found
			break
		}
	}
	d := &discovery{resource: s.URL, scope: strings.Join(res.Scopes, " ")}
	if res.Resource != "" {
		if !covers(res.Resource, s.URL) {
			return nil, &UpstreamError{fmt.Sprintf("%s describes the sign-in of another server, %s", s.Name, res.Resource)}
		}
		d.resource = res.Resource
	}
	if m := scopeParam.FindStringSubmatch(challenge); m != nil {
		d.scope = m[1]
	}

	u, err := url.Parse(s.URL)
	if err != nil {
		return nil, err
	}
	issuer := u.Scheme + "://" + u.Host
	if len(res.Servers) > 0 {
		issuer = res.Servers[0]
	}
	candidates := []string{wellKnown(issuer, "oauth-authorization-server")[0], wellKnown(issuer, "openid-configuration")[0], strings.TrimSuffix(issuer, "/") + "/.well-known/openid-configuration"}
	for _, address := range slices.Compact(candidates) {
		var found authMeta
		if g.fetchJSON(ctx, s, address, &found) && sameID(found.Issuer, issuer) {
			d.authMeta = found
			break
		}
	}
	if !trusted(s, d.Authorize) || !trusted(s, d.Token) {
		return nil, &UpstreamError{s.Name + " does not describe a sign-in claudex can use"}
	}
	if len(d.PKCEMethods) > 0 && !slices.Contains(d.PKCEMethods, "S256") {
		return nil, &UpstreamError{s.Name + " does not support the S256 sign-in protection claudex needs"}
	}
	if d.scope != "" && slices.Contains(d.Scopes, offlineAccess) && !slices.Contains(strings.Fields(d.scope), offlineAccess) {
		d.scope += " " + offlineAccess
	}
	return d, nil
}

func (d *discovery) client(id, secret string) client {
	return client{ID: id, Secret: secret, Basic: secret != "" && !slices.Contains(d.AuthMethods, "client_secret_post"), Endpoint: d.Token, Resource: d.resource}
}

func (g *Gateway) register(ctx context.Context, s Server, d *discovery, redirect, kind string) (client, error) {
	method := "none"
	if len(d.AuthMethods) > 0 && !slices.Contains(d.AuthMethods, method) {
		method = "client_secret_basic"
		if slices.Contains(d.AuthMethods, "client_secret_post") {
			method = "client_secret_post"
		}
	}
	body, err := json.Marshal(map[string]any{
		"client_name":                "claudex",
		"redirect_uris":              []string{redirect},
		"grant_types":                []string{"authorization_code", "refresh_token"},
		"response_types":             []string{"code"},
		"application_type":           kind,
		"token_endpoint_auth_method": method,
	})
	if err != nil {
		return client{}, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, d.Registration, bytes.NewReader(body))
	if err != nil {
		return client{}, err
	}
	req.Header.Set("Content-Type", "application/json")
	var out struct {
		ID     string `json:"client_id"`
		Secret string `json:"client_secret"`
		Method string `json:"token_endpoint_auth_method"`
	}
	if err := g.exchange(req, s.Name, &out); err != nil {
		return client{}, err
	}
	if out.ID == "" {
		return client{}, &UpstreamError{s.Name + " did not register claudex as a client"}
	}
	if out.Method == "none" {
		out.Secret = ""
	}
	return d.client(out.ID, out.Secret), nil
}

func (g *Gateway) exchange(req *http.Request, name string, v any) error {
	req.Header.Set("Accept", "application/json")
	resp, err := g.short.Do(req)
	if err != nil {
		return unreachable(name+"'s sign-in server", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode/100 != 2 {
		var body struct {
			Error string `json:"error"`
		}
		e := &oauthError{status: resp.StatusCode}
		if readLimited(resp.Body, &body) == nil && errorCode.MatchString(body.Error) {
			e.code = body.Error
		}
		return e
	}
	if err := readLimited(resp.Body, v); err != nil {
		return &UpstreamError{name + "'s sign-in server sent an answer claudex cannot read"}
	}
	return nil
}

func (g *Gateway) StartSignIn(ctx context.Context, name, origin string) (SignIn, error) {
	r, ok := g.record(name)
	if !ok {
		return SignIn{}, ErrUnknown
	}
	if r.Type != TypeHTTP {
		return SignIn{}, &InvalidError{"type", name + " runs locally and has no sign-in"}
	}
	d, err := g.discover(ctx, r.Server)
	if err != nil {
		return SignIn{}, err
	}
	loopback := fmt.Sprintf("http://127.0.0.1:%d/callback", 20000+mathrand.IntN(40000))
	redirect := origin + CallbackPath
	if origin == "" {
		redirect = loopback
	}
	var c client
	switch {
	case r.ClientID != "":
		c = d.client(r.ClientID, r.ClientSecret)
	case !trusted(r.Server, d.Registration):
		return SignIn{}, &UpstreamError{fmt.Sprintf("%s does not let claudex register itself; create an OAuth client with it and add the client ID to the server", name)}
	default:
		kind := "web"
		if redirect == loopback {
			kind = "native"
		}
		c, err = g.register(ctx, r.Server, d, redirect, kind)
		if _, refused := errors.AsType[*oauthError](err); refused && redirect != loopback {
			redirect = loopback
			c, err = g.register(ctx, r.Server, d, redirect, "native")
		}
		if refusal, ok := errors.AsType[*oauthError](err); ok {
			err = &UpstreamError{fmt.Sprintf("%s refused to register claudex: %v", name, refusal)}
		}
		if err != nil {
			return SignIn{}, err
		}
	}

	a := &attempt{client: c, server: r.Server, started: time.Now(), state: rand.Text(), verifier: rand.Text() + rand.Text(), redirect: redirect, issuer: d.Issuer}
	page, err := url.Parse(d.Authorize)
	if err != nil {
		return SignIn{}, err
	}
	sum := sha256.Sum256([]byte(a.verifier))
	q := page.Query()
	q.Set("response_type", "code")
	q.Set("client_id", c.ID)
	q.Set("redirect_uri", redirect)
	q.Set("state", a.state)
	q.Set("code_challenge", base64.RawURLEncoding.EncodeToString(sum[:]))
	q.Set("code_challenge_method", "S256")
	q.Set("resource", c.Resource)
	if d.scope != "" {
		q.Set("scope", d.scope)
	}
	if page.Hostname() == "accounts.google.com" {
		q.Set("access_type", "offline")
		q.Set("prompt", "consent")
	}
	page.RawQuery = q.Encode()

	g.mu.Lock()
	defer g.mu.Unlock()
	if now, ok := g.servers[name]; !ok || !now.sameSignIn(r.Server) {
		return SignIn{}, &UpstreamError{name + " changed while the sign-in started; start it again"}
	}
	g.pending[name] = a
	return SignIn{URL: page.String(), Paste: redirect == loopback}, nil
}

func (g *Gateway) claim(state string) *attempt {
	g.mu.Lock()
	defer g.mu.Unlock()
	for name, a := range g.pending {
		if time.Since(a.started) > signInTTL {
			delete(g.pending, name)
			continue
		}
		if a.state == state {
			delete(g.pending, name)
			return a
		}
	}
	return nil
}

func (g *Gateway) FinishSignIn(ctx context.Context, address string) (string, error) {
	invalid := func(format string, args ...any) error {
		return &InvalidError{"address", fmt.Sprintf(format, args...)}
	}
	address = strings.TrimSpace(address)
	if !strings.Contains(address, "://") {
		address = "http://" + address
	}
	u, err := url.Parse(address)
	if err != nil {
		return "", invalid("that is not an address")
	}
	q := u.Query()
	if q.Get("state") == "" {
		return "", invalid("paste the whole address the browser ended on after you approved")
	}
	a := g.claim(q.Get("state"))
	if a == nil {
		return "", invalid("this sign-in has expired or was already used; start it again")
	}
	name := a.server.Name
	if u.Scheme+"://"+u.Host+u.Path != a.redirect {
		return "", invalid("that address is not from the sign-in to %s; start it again", name)
	}
	if iss := q.Get("iss"); iss != "" && !sameID(iss, a.issuer) {
		return "", invalid("the answer came from %s, not from %s's sign-in server; start it again", iss, name)
	}
	code := q.Get("code")
	if code == "" {
		if q.Get("error") == "access_denied" {
			return "", invalid("the sign-in to %s was declined", name)
		}
		return "", invalid("%s did not finish the sign-in; start it again", name)
	}
	t, err := g.requestToken(ctx, name, a.client, url.Values{
		"grant_type":    {"authorization_code"},
		"code":          {code},
		"redirect_uri":  {a.redirect},
		"code_verifier": {a.verifier},
	})
	if err != nil {
		if refusal, ok := errors.AsType[*oauthError](err); ok {
			return "", &UpstreamError{fmt.Sprintf("%s refused the sign-in: %v", name, refusal)}
		}
		return "", err
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	r, ok := g.servers[name]
	if !ok || !r.sameSignIn(a.server) {
		return "", invalid("%s changed during the sign-in; start it again", name)
	}
	r.Token, r.OAuth = t, true
	return name, g.commitLocked(func(m map[string]record) { m[name] = r })
}

func (g *Gateway) requestToken(ctx context.Context, name string, c client, form url.Values) (*token, error) {
	form.Set("resource", c.Resource)
	if !c.Basic {
		form.Set("client_id", c.ID)
		if c.Secret != "" {
			form.Set("client_secret", c.Secret)
		}
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.Endpoint, strings.NewReader(form.Encode()))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	if c.Basic {
		req.SetBasicAuth(url.QueryEscape(c.ID), url.QueryEscape(c.Secret))
	}
	var out struct {
		Access  string         `json:"access_token"`
		Refresh string         `json:"refresh_token"`
		Expires jsontext.Value `json:"expires_in"`
	}
	if err := g.exchange(req, name, &out); err != nil {
		return nil, err
	}
	if out.Access == "" {
		return nil, &UpstreamError{name + "'s sign-in server sent no access token"}
	}
	t := &token{client: c, Access: out.Access, Refresh: out.Refresh}
	if seconds, err := strconv.ParseFloat(strings.Trim(string(out.Expires), `"`), 64); err == nil && seconds > 0 {
		t.Expires = time.Now().Add(time.Duration(seconds) * time.Second)
	}
	return t, nil
}

func (g *Gateway) refreshLock(name string) *sync.Mutex {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.refreshes[name] == nil {
		g.refreshes[name] = &sync.Mutex{}
	}
	return g.refreshes[name]
}

func (g *Gateway) access(ctx context.Context, name, rejected string) (string, error) {
	if r, ok := g.record(name); !ok || r.Token == nil {
		return "", nil
	} else if r.Token.Access != rejected && r.Token.fresh() {
		return r.Token.Access, nil
	}
	lock := g.refreshLock(name)
	lock.Lock()
	defer lock.Unlock()
	r, ok := g.record(name)
	if !ok || r.Token == nil {
		return "", nil
	}
	old := r.Token
	usable := old.Access != rejected && (old.Expires.IsZero() || time.Now().Before(old.Expires))
	if old.Access != rejected && old.fresh() {
		return old.Access, nil
	}
	var next *token
	if old.Refresh != "" {
		var err error
		next, err = g.requestToken(context.WithoutCancel(ctx), name, old.client, url.Values{"grant_type": {"refresh_token"}, "refresh_token": {old.Refresh}})
		if refusal, refused := errors.AsType[*oauthError](err); err != nil && !(refused && slices.Contains(deadSignIn, refusal.code)) {
			if usable {
				return old.Access, nil
			}
			return "", &UpstreamError{fmt.Sprintf("could not refresh the sign-in to %s: %v", name, err)}
		}
	}
	if next == nil && usable {
		return old.Access, nil
	}
	if next != nil && next.Refresh == "" {
		next.Refresh = old.Refresh
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	r, ok = g.servers[name]
	if !ok || r.Token == nil {
		return "", nil
	}
	if r.Token != old {
		return r.Token.Access, nil
	}
	r.Token = next
	g.keepLocked(name, r)
	if next == nil {
		return "", nil
	}
	return next.Access, nil
}
