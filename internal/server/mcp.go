package server

import (
	"errors"
	"io"
	"log/slog"
	"net"
	"net/http"
	"slices"
	"strings"

	"github.com/tanq16/claudex/internal/auth"
	"github.com/tanq16/claudex/internal/mcp"
	"github.com/tanq16/claudex/internal/respond"
	"github.com/tanq16/claudex/internal/state"
)

func (s *Server) localURL() string {
	addr := s.ln.Addr().String()
	if host, port, err := net.SplitHostPort(addr); err == nil {
		if ip := net.ParseIP(host); ip != nil && ip.IsUnspecified() {
			addr = net.JoinHostPort("127.0.0.1", port)
		}
	}
	return "http://" + addr
}

func mcpFailure(err error) error {
	if e, ok := errors.AsType[*mcp.InvalidError](err); ok {
		return failField(http.StatusBadRequest, e.Field, "%s", e.Msg)
	}
	if e, ok := errors.AsType[*mcp.RefusedError](err); ok {
		return fail(http.StatusUnauthorized, "%s", e.Msg)
	}
	if e, ok := errors.AsType[*mcp.UpstreamError](err); ok {
		return fail(http.StatusBadGateway, "%s", e.Msg)
	}
	if errors.Is(err, mcp.ErrUnknown) {
		return fail(http.StatusNotFound, "%v", err)
	}
	return err
}

func (s *Server) mcpServers(err error) (any, error) {
	if err != nil {
		return nil, mcpFailure(err)
	}
	return s.mcp.List(), nil
}

func (s *Server) handleMCPServers(*http.Request) (any, error) {
	return s.mcp.List(), nil
}

func (s *Server) handleAddMCPServer(r *http.Request) (any, error) {
	var req mcp.Server
	if err := decode(r, &req); err != nil {
		return nil, err
	}
	return s.mcpServers(s.mcp.Add(r.Context(), req))
}

func (s *Server) handleUpdateMCPServer(r *http.Request) (any, error) {
	var req mcp.Server
	if err := decode(r, &req); err != nil {
		return nil, err
	}
	return s.mcpServers(s.mcp.Update(r.Context(), r.PathValue("name"), req))
}

func (s *Server) handleRemoveMCPServer(r *http.Request) (any, error) {
	name := r.PathValue("name")
	s.mu.Lock()
	defer s.mu.Unlock()
	st, err := s.loadState()
	if err != nil {
		return nil, err
	}
	if err := s.mcp.Remove(name); err != nil {
		return nil, mcpFailure(err)
	}
	for dir, p := range st.Projects {
		if slices.Contains(p.MCP, name) {
			p.MCP = slices.DeleteFunc(p.MCP, func(picked string) bool { return picked == name })
			st.Projects[dir] = p
		}
	}
	return s.mcpServers(s.saveState(st))
}

func (s *Server) handleStartMCPSignIn(r *http.Request) (any, error) {
	var req struct {
		Paste bool `json:"paste"`
	}
	if err := decode(r, &req); err != nil {
		return nil, err
	}
	origin := r.Header.Get("Origin")
	if req.Paste {
		origin = ""
	}
	start, err := s.mcp.StartSignIn(r.Context(), r.PathValue("name"), origin)
	if err != nil {
		return nil, mcpFailure(err)
	}
	return start, nil
}

func (s *Server) handleFinishMCPSignIn(r *http.Request) (any, error) {
	var req struct {
		Address string `json:"address"`
	}
	if err := decode(r, &req); err != nil {
		return nil, err
	}
	name, err := s.mcp.FinishSignIn(r.Context(), req.Address)
	if err != nil {
		return nil, mcpFailure(err)
	}
	slog.Info("signed in to an MCP server", "server", name)
	return map[string]string{"name": name}, nil
}

func (s *Server) handleMCPSignOut(r *http.Request) (any, error) {
	return s.mcpServers(s.mcp.SignOut(r.PathValue("name")))
}

func (s *Server) handlePickMCPServers(r *http.Request) (any, error) {
	var req struct {
		Servers []string `json:"servers"`
	}
	if err := decode(r, &req); err != nil {
		return nil, err
	}
	for _, server := range req.Servers {
		if !s.mcp.Has(server) {
			return nil, fail(http.StatusBadRequest, "no MCP server named %s", server)
		}
	}
	slices.Sort(req.Servers)
	picked := slices.Compact(req.Servers)
	name := r.PathValue("name")
	restarted := s.host.Live(name)
	err := s.pickMCPServers(name, picked, restarted)
	if err != nil {
		return nil, err
	}
	return map[string]any{"name": name, "servers": picked, "restarted": restarted}, nil
}

func (s *Server) pickMCPServers(name string, picked []string, restart bool) error {
	if restart {
		return s.restartProject(name, func(p *state.Project) { p.MCP = picked })
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	st, err := s.loadState()
	if err != nil {
		return err
	}
	dir, p, err := s.project(st, name)
	if err != nil {
		return err
	}
	p.MCP = picked
	st.Projects[dir] = p
	return s.saveState(st)
}

func (s *Server) handleMCPRelay(w http.ResponseWriter, r *http.Request, _ auth.Access) {
	if r.Header.Get("Origin") != "" {
		respond.Error(w, r, http.StatusForbidden, "browsers cannot use this address")
		return
	}
	key, _ := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	project, servers, ok := s.mcp.Granted(key)
	if !ok || !s.host.Live(project) {
		respond.Error(w, r, http.StatusUnauthorized, "this address needs the key of a running claudex session")
		return
	}
	name := r.PathValue("name")
	if !slices.Contains(servers, name) {
		respond.Error(w, r, http.StatusNotFound, "this session does not use an MCP server named "+name)
		return
	}
	if !slices.Contains([]string{http.MethodPost, http.MethodGet, http.MethodDelete}, r.Method) {
		w.Header().Set("Allow", "GET, POST, DELETE")
		respond.Error(w, r, http.StatusMethodNotAllowed, http.StatusText(http.StatusMethodNotAllowed))
		return
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxJSONBody))
	if err != nil {
		respond.Error(w, r, http.StatusRequestEntityTooLarge, "the request could not be read or is too large")
		return
	}
	resp, err := s.mcp.Send(r.Context(), name, r.Method, r.Header, body)
	if err != nil {
		if r.Context().Err() == nil {
			slog.Warn("MCP request failed", "project", project, "server", name, "err", err)
			reply(w, r, nil, mcpFailure(err))
		}
		return
	}
	defer resp.Body.Close()
	for header, values := range resp.Header {
		if mcp.ReturnHeader(header) {
			w.Header()[header] = values
		}
	}
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(resp.StatusCode)
	stream(w, resp.Body)
}

func stream(w http.ResponseWriter, from io.Reader) {
	rc := http.NewResponseController(w)
	rc.Flush()
	buf := make([]byte, 32<<10)
	for {
		n, err := from.Read(buf)
		if n > 0 {
			if _, werr := w.Write(buf[:n]); werr != nil {
				return
			}
			rc.Flush()
		}
		if err == io.EOF {
			return
		}
		if err != nil {
			panic(http.ErrAbortHandler)
		}
	}
}
