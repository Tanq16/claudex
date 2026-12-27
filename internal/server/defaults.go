package server

import (
	"context"
	"errors"
	"io/fs"
	"log/slog"
	"maps"
	"net/http"
	"os"
	"slices"
	"strings"
	"sync/atomic"
	"time"

	"github.com/tanq16/claudex/internal/accounts"
	"github.com/tanq16/claudex/internal/agy"
	"github.com/tanq16/claudex/internal/paths"
	"github.com/tanq16/claudex/internal/schema"
)

const schemaTimeout = 30 * time.Second

type defaultRow struct {
	schema.Entry
	Active   bool `json:"active"`
	Value    any  `json:"value"`
	InSchema bool `json:"inSchema"`
}

type defaultsTarget struct {
	file        string
	builtin     map[string]any
	claim       string
	schemaURL   string
	schemaFile  string
	schemaTried *atomic.Bool
}

func (t defaultsTarget) load() (*accounts.Defaults, error) {
	_, missing := os.Stat(t.file)
	d, err := accounts.LoadDefaults(t.file, t.builtin)
	if err != nil {
		return nil, err
	}
	if t.claim != "" && errors.Is(missing, fs.ErrNotExist) {
		d.Claim(t.claim)
	}
	return d, nil
}

func (s *Server) claudeDefaults() defaultsTarget {
	return defaultsTarget{
		file:        paths.DefaultsFile(s.config),
		builtin:     accounts.Builtin,
		schemaURL:   schema.ClaudeURL,
		schemaFile:  paths.SettingsSchemaFile(s.config),
		schemaTried: &s.schemaTried,
	}
}

func (s *Server) agyDefaults() defaultsTarget {
	return defaultsTarget{
		file:        paths.AgyDefaultsFile(s.config),
		builtin:     agy.Builtin,
		claim:       agy.DataDir(s.cfg.Home),
		schemaURL:   schema.AntigravityURL,
		schemaFile:  paths.AgySettingsSchemaFile(s.config),
		schemaTried: &s.agySchemaTried,
	}
}

func (s *Server) defaultsFor(r *http.Request) defaultsTarget {
	if r.URL.Query().Get("agent") == "antigravity" {
		return s.agyDefaults()
	}
	return s.claudeDefaults()
}

func (s *Server) loadDefaults() (*accounts.Defaults, error) {
	return s.claudeDefaults().load()
}

func (t defaultsTarget) check(key string, value any) error {
	c, err := schema.Load(t.schemaFile)
	if err != nil {
		return nil
	}
	if e, ok := c.Find(key); ok {
		return e.Check(value)
	}
	return nil
}

func (t defaultsTarget) catalog(ctx context.Context) (schema.Catalog, error) {
	c, err := schema.Load(t.schemaFile)
	if errors.Is(err, fs.ErrNotExist) && t.schemaTried.CompareAndSwap(false, true) {
		ctx, cancel := context.WithTimeout(ctx, schemaTimeout)
		defer cancel()
		if c, err = schema.Refresh(ctx, t.schemaURL, t.schemaFile); err != nil {
			slog.Warn("could not fetch a settings schema", "url", t.schemaURL, "err", err)
		}
	}
	return c, err
}

func catalogKeys(c schema.Catalog) []string {
	keys := make([]string, 0, len(c.Entries))
	for _, e := range c.Entries {
		keys = append(keys, e.Key)
	}
	return keys
}

func valueKind(v any) string {
	switch v.(type) {
	case bool:
		return "boolean"
	case string:
		return "string"
	case float64:
		return "number"
	}
	return "json"
}

func (s *Server) handleDefaults(r *http.Request) (any, error) {
	t := s.defaultsFor(r)
	d, err := t.load()
	if err != nil {
		return nil, err
	}
	c, schemaErr := t.catalog(r.Context())

	rows := []defaultRow{}
	for _, e := range c.Entries {
		v, active := d.Settings[e.Key]
		rows = append(rows, defaultRow{Entry: e, Active: active, Value: v, InSchema: true})
	}
	for _, key := range slices.Sorted(maps.Keys(d.Settings)) {
		if _, ok := c.Find(key); !ok {
			v := d.Settings[key]
			rows = append(rows, defaultRow{Key: key, Kind: valueKind(v), Active: true, Value: v})
		}
	}
	slices.SortFunc(rows, func(a, b defaultRow) int { return strings.Compare(a.Key, b.Key) })

	status := map[string]any{"url": t.schemaURL, "fetchedAt": millis(c.FetchedAt), "keys": len(c.Entries)}
	if schemaErr != nil {
		msg := schemaErr.Error()
		if errors.Is(schemaErr, fs.ErrNotExist) {
			msg = "No schema fetched yet"
		}
		status["error"] = msg
	}
	return map[string]any{
		"rows":    rows,
		"schema":  status,
		"changes": d.Changes(t.builtin),
	}, nil
}

type accountKey struct {
	Dir string `json:"dir"`
	Key string `json:"key"`
}

func (s *Server) handleAdoptKey(r *http.Request) (any, error) {
	var req accountKey
	if err := decode(r, &req); err != nil {
		return nil, err
	}
	dir, err := s.resolveAccount(req.Dir)
	if err != nil {
		return nil, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	d, err := s.loadDefaults()
	if err != nil {
		return nil, err
	}
	if d.Manages(req.Key) {
		return nil, fail(http.StatusConflict, "%s is already managed by the defaults", req.Key)
	}
	value, err := accounts.Lookup(dir, req.Key)
	if err != nil {
		return nil, fail(http.StatusConflict, "%v", err)
	}
	if err := d.Set(req.Key, value); err != nil {
		return nil, fail(http.StatusBadRequest, "%v", err)
	}
	if err := d.Save(paths.DefaultsFile(s.config)); err != nil {
		return nil, err
	}
	return map[string]string{"key": req.Key}, nil
}

func (s *Server) handleRemoveKey(r *http.Request) (any, error) {
	var req accountKey
	if err := decode(r, &req); err != nil {
		return nil, err
	}
	dir, err := s.resolveAccount(req.Dir)
	if err != nil {
		return nil, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	d, err := s.loadDefaults()
	if err != nil {
		return nil, err
	}
	if d.Manages(req.Key) {
		return nil, fail(http.StatusConflict, "%s is managed by the defaults; reset it there instead", req.Key)
	}
	if err := accounts.RemoveKey(dir, req.Key); err != nil {
		return nil, fail(http.StatusConflict, "%v", err)
	}
	return map[string]string{"key": req.Key}, nil
}

func (s *Server) handleSetDefault(r *http.Request) (any, error) {
	var req struct {
		Key   string `json:"key"`
		Value any    `json:"value"`
	}
	if err := decode(r, &req); err != nil {
		return nil, err
	}
	req.Key = strings.TrimSpace(req.Key)
	t := s.defaultsFor(r)
	if err := t.check(req.Key, req.Value); err != nil {
		return nil, fail(http.StatusBadRequest, "%v", err)
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	d, err := t.load()
	if err != nil {
		return nil, err
	}
	if err := d.Set(req.Key, req.Value); err != nil {
		return nil, fail(http.StatusBadRequest, "%v", err)
	}
	if err := d.Save(t.file); err != nil {
		return nil, err
	}
	return map[string]string{"key": req.Key}, nil
}

func (s *Server) handleResetDefault(r *http.Request) (any, error) {
	key := r.URL.Query().Get("key")
	t := s.defaultsFor(r)
	s.mu.Lock()
	defer s.mu.Unlock()
	d, err := t.load()
	if err != nil {
		return nil, err
	}
	if !d.Reset(key) {
		return nil, fail(http.StatusNotFound, "%s is not an active key", key)
	}
	if err := d.Save(t.file); err != nil {
		return nil, err
	}
	return map[string]string{"key": key}, nil
}

func (s *Server) handleRestoreDefaults(r *http.Request) (any, error) {
	t := s.defaultsFor(r)
	s.mu.Lock()
	defer s.mu.Unlock()
	d, err := t.load()
	if err != nil {
		return nil, err
	}
	d.Restore(t.builtin)
	if err := d.Save(t.file); err != nil {
		return nil, err
	}
	return map[string]int{"keys": len(d.Settings)}, nil
}

func (s *Server) handleRefreshSchema(r *http.Request) (any, error) {
	ctx, cancel := context.WithTimeout(r.Context(), schemaTimeout)
	defer cancel()
	t := s.defaultsFor(r)
	c, err := schema.Refresh(ctx, t.schemaURL, t.schemaFile)
	if err != nil {
		return nil, fail(http.StatusBadGateway, "fetching the settings schema failed: %v", err)
	}
	t.schemaTried.Store(true)
	return map[string]any{"fetchedAt": millis(c.FetchedAt), "keys": len(c.Entries)}, nil
}
