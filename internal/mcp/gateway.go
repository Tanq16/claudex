package mcp

import (
	"bytes"
	"cmp"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"maps"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/tanq16/claudex/internal/fsutil"
)

const (
	TypeHTTP  = "http"
	TypeStdio = "stdio"

	StatusLocal     = "local"
	StatusReady     = "ready"
	StatusSignedIn  = "signedIn"
	StatusSignedOut = "signedOut"

	RoutePrefix = "/mcp/"

	protocolVersion = "2025-11-25"
)

var (
	ErrUnknown = errors.New("no such MCP server")

	serverName    = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$`)
	headerName    = regexp.MustCompile("^[A-Za-z0-9!#$%&'*+.^_`|~-]+$")
	envName       = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*$`)
	reservedNames = []string{"workspace", "claude-in-chrome", "computer-use"}
)

type InvalidError struct {
	Field string
	Msg   string
}

func (e *InvalidError) Error() string { return e.Msg }

type UpstreamError struct{ Msg string }

func (e *UpstreamError) Error() string { return e.Msg }

type RefusedError struct{ Msg string }

func (e *RefusedError) Error() string { return e.Msg }

type Server struct {
	Name         string            `json:"name"`
	Type         string            `json:"type"`
	URL          string            `json:"url,omitempty"`
	Headers      map[string]string `json:"headers,omitempty"`
	ClientID     string            `json:"clientId,omitempty"`
	ClientSecret string            `json:"clientSecret,omitempty"`
	Command      string            `json:"command,omitempty"`
	Args         []string          `json:"args,omitempty"`
	Env          map[string]string `json:"env,omitempty"`
}

func (s Server) sameSignIn(o Server) bool {
	return s.Type == o.Type && s.URL == o.URL && s.ClientID == o.ClientID && s.ClientSecret == o.ClientSecret
}

func (s Server) keyed() bool {
	for name := range s.Headers {
		if strings.EqualFold(name, "Authorization") {
			return true
		}
	}
	return false
}

type record struct {
	Server
	OAuth bool   `json:"oauth,omitzero"`
	Token *token `json:"token,omitzero"`
}

type View struct {
	Server
	Status string `json:"status"`
}

func (r record) view() View {
	v := View{Server: r.Server, Status: StatusReady}
	switch {
	case r.Type == TypeStdio:
		v.Status = StatusLocal
	case r.Token != nil:
		v.Status = StatusSignedIn
	case r.OAuth:
		v.Status = StatusSignedOut
	}
	return v
}

type grant struct {
	project string
	servers []string
}

type Gateway struct {
	path    string
	version string
	relay   *http.Client
	short   *http.Client

	mu        sync.Mutex
	servers   map[string]record
	pending   map[string]*attempt
	refreshes map[string]*sync.Mutex
	grants    map[[sha256.Size]byte]grant
}

func NewGateway(path, version string) (*Gateway, error) {
	g := &Gateway{
		path:      path,
		version:   version,
		relay:     &http.Client{CheckRedirect: keepRedirect},
		short:     &http.Client{CheckRedirect: keepRedirect, Timeout: 15 * time.Second},
		servers:   map[string]record{},
		pending:   map[string]*attempt{},
		refreshes: map[string]*sync.Mutex{},
		grants:    map[[sha256.Size]byte]grant{},
	}
	if err := fsutil.ReadJSON(path, &g.servers); err != nil {
		return nil, err
	}
	if g.servers == nil {
		g.servers = map[string]record{}
	}
	return g, nil
}

func keepRedirect(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }

func (g *Gateway) List() []View {
	g.mu.Lock()
	defer g.mu.Unlock()
	out := []View{}
	for _, name := range slices.Sorted(maps.Keys(g.servers)) {
		out = append(out, g.servers[name].view())
	}
	return out
}

func (g *Gateway) Has(name string) bool {
	_, ok := g.record(name)
	return ok
}

func (g *Gateway) record(name string) (record, bool) {
	g.mu.Lock()
	defer g.mu.Unlock()
	r, ok := g.servers[name]
	return r, ok
}

func (g *Gateway) commitLocked(change func(map[string]record)) error {
	next := maps.Clone(g.servers)
	change(next)
	if err := fsutil.WriteJSON(g.path, next); err != nil {
		return err
	}
	g.servers = next
	return nil
}

func (g *Gateway) Add(ctx context.Context, in Server) error {
	s, err := checked(in)
	if err != nil {
		return err
	}
	taken := &InvalidError{"name", "an MCP server named " + s.Name + " already exists"}
	if g.Has(s.Name) {
		return taken
	}
	oauth, err := g.needsSignIn(ctx, s)
	if err != nil {
		return err
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	if _, ok := g.servers[s.Name]; ok {
		return taken
	}
	return g.commitLocked(func(m map[string]record) { m[s.Name] = record{Server: s, OAuth: oauth} })
}

func (g *Gateway) Update(ctx context.Context, name string, in Server) error {
	in.Name = name
	s, err := checked(in)
	if err != nil {
		return err
	}
	if !g.Has(name) {
		return ErrUnknown
	}
	oauth, err := g.needsSignIn(ctx, s)
	if err != nil {
		return err
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	old, ok := g.servers[name]
	if !ok {
		return ErrUnknown
	}
	next := record{Server: s, OAuth: oauth}
	if old.sameSignIn(s) && !s.keyed() {
		next.OAuth, next.Token = oauth || old.OAuth, old.Token
	} else {
		delete(g.pending, name)
	}
	return g.commitLocked(func(m map[string]record) { m[name] = next })
}

func (g *Gateway) Remove(name string) error {
	g.mu.Lock()
	defer g.mu.Unlock()
	if _, ok := g.servers[name]; !ok {
		return ErrUnknown
	}
	delete(g.pending, name)
	return g.commitLocked(func(m map[string]record) { delete(m, name) })
}

func (g *Gateway) SignOut(name string) error {
	g.mu.Lock()
	defer g.mu.Unlock()
	r, ok := g.servers[name]
	if !ok {
		return ErrUnknown
	}
	delete(g.pending, name)
	r.Token = nil
	return g.commitLocked(func(m map[string]record) { m[name] = r })
}

func checked(s Server) (Server, error) {
	out := Server{Name: strings.TrimSpace(s.Name), Type: s.Type}
	if !serverName.MatchString(out.Name) {
		return out, &InvalidError{"name", "use letters, digits, dashes, and underscores, starting with a letter or digit"}
	}
	if slices.Contains(reservedNames, out.Name) {
		return out, &InvalidError{"name", "Claude Code reserves the name " + out.Name}
	}
	switch s.Type {
	case TypeStdio:
		if out.Command = strings.TrimSpace(s.Command); out.Command == "" {
			return out, &InvalidError{"command", "enter the command to run"}
		}
		for name := range s.Env {
			if !envName.MatchString(name) {
				return out, &InvalidError{"env", fmt.Sprintf("%q is not a variable name", name)}
			}
		}
		out.Args, out.Env = s.Args, s.Env
	case TypeHTTP:
		out.URL = strings.TrimSpace(s.URL)
		u, err := url.Parse(out.URL)
		if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" || u.User != nil || u.Fragment != "" {
			return out, &InvalidError{"url", "enter a full http or https address"}
		}
		for name, value := range s.Headers {
			if !headerName.MatchString(name) || strings.ContainsFunc(value, func(r rune) bool { return r < ' ' && r != '\t' || r == 0x7f }) {
				return out, &InvalidError{"headers", fmt.Sprintf("%q is not a valid header", name)}
			}
		}
		out.Headers = s.Headers
		out.ClientID, out.ClientSecret = strings.TrimSpace(s.ClientID), strings.TrimSpace(s.ClientSecret)
		if out.ClientSecret != "" && out.ClientID == "" {
			return out, &InvalidError{"clientId", "a client secret needs its client ID"}
		}
	default:
		return out, &InvalidError{"type", "type must be http or stdio"}
	}
	return out, nil
}

func (g *Gateway) needsSignIn(ctx context.Context, s Server) (bool, error) {
	if s.Type == TypeStdio {
		return false, nil
	}
	resp, err := g.probe(ctx, s)
	if err != nil {
		return false, &InvalidError{"url", unreachable(s.Name, err).Error()}
	}
	switch {
	case resp.StatusCode == http.StatusUnauthorized && s.keyed():
		return false, &InvalidError{"headers", "the server refused this Authorization header"}
	case resp.StatusCode == http.StatusUnauthorized:
		return true, nil
	case resp.StatusCode/100 == 2:
		return false, nil
	}
	return false, &InvalidError{"url", fmt.Sprintf("the server answered %s, not as an MCP server", resp.Status)}
}

func (g *Gateway) probe(ctx context.Context, s Server) (*http.Response, error) {
	body, err := json.Marshal(map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  "initialize",
		"params": map[string]any{
			"protocolVersion": protocolVersion,
			"capabilities":    map[string]any{},
			"clientInfo":      map[string]any{"name": "claudex", "version": cmp.Or(g.version, "dev")},
		},
	})
	if err != nil {
		return nil, err
	}
	header := http.Header{"Content-Type": {"application/json"}, "Accept": {"application/json, text/event-stream"}}
	resp, err := send(ctx, g.short, http.MethodPost, s, header, "", body)
	if err != nil {
		return nil, err
	}
	resp.Body.Close()
	return resp, nil
}

func send(ctx context.Context, client *http.Client, method string, s Server, header http.Header, access string, body []byte) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, method, s.URL, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	for name, value := range s.Headers {
		req.Header.Set(name, value)
	}
	for name, values := range header {
		if forwarded(name) {
			req.Header[http.CanonicalHeaderKey(name)] = values
		}
	}
	if access != "" {
		req.Header.Set("Authorization", "Bearer "+access)
	}
	return client.Do(req)
}

func forwarded(name string) bool {
	switch name = strings.ToLower(name); name {
	case "accept", "content-type", "last-event-id":
		return true
	}
	return strings.HasPrefix(name, "mcp-")
}

func ReturnHeader(name string) bool {
	return strings.EqualFold(name, "Content-Type") || strings.HasPrefix(strings.ToLower(name), "mcp-")
}

func unreachable(name string, err error) error {
	if e, ok := errors.AsType[*url.Error](err); ok {
		err = e.Err
	}
	return &UpstreamError{fmt.Sprintf("could not reach %s: %v", name, err)}
}

func (g *Gateway) Send(ctx context.Context, name, method string, header http.Header, body []byte) (*http.Response, error) {
	r, ok := g.record(name)
	if !ok || r.Type != TypeHTTP {
		return nil, ErrUnknown
	}
	access, err := g.access(ctx, name, "")
	if err != nil {
		return nil, err
	}
	resp, err := send(ctx, g.relay, method, r.Server, header, access, body)
	if err != nil {
		return nil, unreachable(name, err)
	}
	if resp.StatusCode == http.StatusUnauthorized && access != "" {
		resp.Body.Close()
		if access, err = g.access(ctx, name, access); err != nil {
			return nil, err
		}
		if access == "" {
			return nil, signInNeeded(name)
		}
		if resp, err = send(ctx, g.relay, method, r.Server, header, access, body); err != nil {
			return nil, unreachable(name, err)
		}
	}
	switch {
	case resp.StatusCode == http.StatusUnauthorized && r.keyed():
		resp.Body.Close()
		return nil, &RefusedError{name + " refused the Authorization header set for it in claudex under Settings > MCP"}
	case resp.StatusCode == http.StatusUnauthorized:
		resp.Body.Close()
		g.markSignedOut(name, access)
		return nil, signInNeeded(name)
	case resp.StatusCode/100 == 3:
		resp.Body.Close()
		return nil, &UpstreamError{name + " answered with a redirect, which claudex does not follow"}
	}
	return resp, nil
}

func signInNeeded(name string) error {
	return &RefusedError{fmt.Sprintf("sign in to %s in claudex under Settings > MCP, then try again", name)}
}

func (g *Gateway) markSignedOut(name, rejected string) {
	g.mu.Lock()
	defer g.mu.Unlock()
	r, ok := g.servers[name]
	if !ok || r.Token == nil && r.OAuth || r.Token != nil && r.Token.Access != rejected {
		return
	}
	r.OAuth, r.Token = true, nil
	g.keepLocked(name, r)
}

func (g *Gateway) keepLocked(name string, r record) {
	g.servers[name] = r
	if err := fsutil.WriteJSON(g.path, g.servers); err != nil {
		slog.Error("could not save the MCP servers", "server", name, "err", err)
	}
}

func (g *Gateway) Grant(project, base string, names []string) (map[string]jsontext.Value, error) {
	key := rand.Text()
	entries := map[string]jsontext.Value{}
	g.mu.Lock()
	defer g.mu.Unlock()
	maps.DeleteFunc(g.grants, func(_ [sha256.Size]byte, old grant) bool { return old.project == project })
	var remote []string
	for _, name := range names {
		r, ok := g.servers[name]
		if !ok {
			continue
		}
		entry := map[string]any{"type": TypeStdio, "command": r.Command, "args": r.Args, "env": r.Env}
		if r.Type == TypeHTTP {
			remote = append(remote, name)
			entry = map[string]any{"type": TypeHTTP, "url": base + RoutePrefix + name, "headers": map[string]string{"Authorization": "Bearer " + key}}
		}
		data, err := json.Marshal(entry)
		if err != nil {
			return nil, err
		}
		entries[name] = data
	}
	if len(remote) > 0 {
		g.grants[sha256.Sum256([]byte(key))] = grant{project: project, servers: remote}
	}
	return entries, nil
}

func (g *Gateway) Granted(key string) (project string, servers []string, ok bool) {
	g.mu.Lock()
	defer g.mu.Unlock()
	found, ok := g.grants[sha256.Sum256([]byte(key))]
	return found.project, found.servers, ok
}

func readLimited(r io.Reader, v any) error {
	data, err := io.ReadAll(io.LimitReader(r, 256<<10))
	if err != nil {
		return err
	}
	return json.Unmarshal(data, v)
}
