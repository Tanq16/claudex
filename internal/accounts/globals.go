package accounts

import (
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
)

type Global struct {
	Kind string `json:"kind"`
	Name string `json:"name"`
	Path string `json:"path"`
}

func Globals(dir string) ([]Global, error) {
	var found []Global
	add := func(kind, path string) {
		found = append(found, Global{Kind: kind, Name: filepath.Base(path), Path: path})
	}

	skills := filepath.Join(dir, "skills")
	top, err := visible(skills)
	if err != nil {
		return nil, err
	}
	for _, e := range top {
		path := filepath.Join(skills, e.Name())
		if e.Name() != "synced" || !e.IsDir() {
			add("skill", path)
			continue
		}
		buckets, err := visible(path)
		if err != nil {
			return nil, err
		}
		for _, b := range buckets {
			bucket := filepath.Join(path, b.Name())
			if !b.IsDir() {
				add("skill", bucket)
				continue
			}
			synced, err := visible(bucket)
			if err != nil {
				return nil, err
			}
			for _, s := range synced {
				add("skill", filepath.Join(bucket, s.Name()))
			}
		}
	}

	agents := filepath.Join(dir, "agents")
	list, err := visible(agents)
	if err != nil {
		return nil, err
	}
	for _, e := range list {
		add("agent", filepath.Join(agents, e.Name()))
	}
	return found, nil
}

func ClearGlobals(dir string, confirmed []string) (int, error) {
	current, err := Globals(dir)
	if err != nil {
		return 0, err
	}
	removed := 0
	for _, g := range current {
		if !slices.Contains(confirmed, g.Path) {
			continue
		}
		if err := os.RemoveAll(g.Path); err != nil {
			return removed, err
		}
		removed++
	}
	return removed, nil
}

func visible(dir string) ([]os.DirEntry, error) {
	entries, err := os.ReadDir(dir)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return slices.DeleteFunc(entries, func(e os.DirEntry) bool { return strings.HasPrefix(e.Name(), ".") }), nil
}
