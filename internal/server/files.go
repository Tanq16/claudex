package server

import (
	"bytes"
	"cmp"
	"context"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"maps"
	"mime/multipart"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"unicode/utf8"

	"github.com/tanq16/claudex/internal/auth"
	"github.com/tanq16/claudex/internal/respond"
)

const (
	maxTextFile  = 2 << 20
	maxTableFile = 10 << 20
	maxUploadMem = 32 << 20
	sniffLen     = 512
	pageDir      = ".agents/artifacts/"
	pageCSP      = "sandbox allow-scripts allow-modals allow-popups allow-popups-to-escape-sandbox; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; frame-ancestors 'self'"
)

var skippedNames = []string{".git", "node_modules", ".venv"}

var promptImages = []string{"image/png", "image/jpeg", "image/gif", "image/webp"}

var imageExts = []string{".png", ".jpg", ".jpeg", ".gif", ".svg", ".webp", ".ico", ".bmp", ".avif"}

var tableExts = []string{".csv", ".tsv"}

var mediaTypes = map[string]string{
	".mp4": "video/mp4", ".m4v": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm",
	".mkv": "video/x-matroska", ".ogv": "video/ogg", ".3gp": "video/3gpp",
	".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".aac": "audio/aac", ".wav": "audio/wav", ".flac": "audio/flac",
	".ogg": "audio/ogg", ".oga": "audio/ogg", ".opus": "audio/ogg", ".weba": "audio/webm",
	".aif": "audio/aiff", ".aiff": "audio/aiff",
}

var langByExt = map[string]string{
	".go": "go", ".mod": "go", ".sum": "plaintext",
	".js": "javascript", ".mjs": "javascript", ".cjs": "javascript", ".jsx": "javascript",
	".ts": "typescript", ".tsx": "typescript", ".mts": "typescript", ".cts": "typescript",
	".json": "json", ".yaml": "yaml", ".yml": "yaml", ".toml": "ini", ".ini": "ini",
	".html": "html", ".htm": "html", ".xml": "xml", ".css": "css", ".scss": "scss",
	".sh": "bash", ".bash": "bash", ".zsh": "bash", ".py": "python", ".rb": "ruby",
	".ps1": "powershell", ".psm1": "powershell", ".psd1": "powershell",
	".rs": "rust", ".java": "java", ".kt": "kotlin", ".c": "c", ".h": "c", ".cpp": "cpp",
	".sql": "sql", ".lua": "lua", ".swift": "swift", ".tf": "hcl", ".tfvars": "hcl", ".hcl": "hcl",
	".txt": "plaintext", ".log": "plaintext", ".env": "bash", ".gitignore": "bash",
}

var langByName = map[string]string{
	"Makefile": "makefile", "Dockerfile": "dockerfile", "go.mod": "go", "go.sum": "plaintext",
}

type treeNode struct {
	Name     string      `json:"name"`
	Path     string      `json:"path"`
	Type     string      `json:"type"`
	Kind     string      `json:"kind,omitzero"`
	Target   string      `json:"target,omitzero"`
	Size     *int64      `json:"size,omitzero"`
	Ignored  bool        `json:"ignored,omitzero"`
	Lazy     bool        `json:"lazy,omitzero"`
	Change   string      `json:"change,omitzero"`
	Deleted  bool        `json:"deleted,omitzero"`
	Children []*treeNode `json:"children,omitzero"`
}

type fileView struct {
	Path    string  `json:"path"`
	Kind    string  `json:"kind"`
	Lang    string  `json:"lang,omitzero"`
	Content *string `json:"content,omitzero"`
	Target  string  `json:"target,omitzero"`
	URL     string  `json:"url,omitzero"`
	Size    *int64  `json:"size,omitzero"`
}

func classify(name string, head []byte) (kind, lang string) {
	ext := strings.ToLower(filepath.Ext(name))
	switch {
	case ext == ".md" || ext == ".markdown" || ext == ".mdx":
		return "markdown", ""
	case ext == ".pdf":
		return "pdf", ""
	case slices.Contains(imageExts, ext):
		return "image", ""
	}
	if kind, _, ok := strings.Cut(mediaTypes[ext], "/"); ok {
		return kind, ""
	}
	if lang := cmp.Or(langByName[name], langByExt[ext]); lang != "" {
		return "code", lang
	}
	if len(head) == sniffLen {
		head = trimPartialRune(head)
	}
	if head != nil && utf8.Valid(head) && !bytes.Contains(head, []byte{0}) {
		return "code", "plaintext"
	}
	return "binary", ""
}

func trimPartialRune(b []byte) []byte {
	for i := len(b) - 1; i >= max(0, len(b)-utf8.UTFMax); i-- {
		if utf8.RuneStart(b[i]) {
			if !utf8.FullRune(b[i:]) {
				return b[:i]
			}
			break
		}
	}
	return b
}

func (s *Server) projectRoot(r *http.Request) (string, *os.Root, error) {
	name := r.PathValue("name")
	dir, err := s.projectDir(name)
	if err != nil {
		return "", nil, err
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return "", nil, fail(http.StatusNotFound, "%s cannot be opened: %v", name, err)
	}
	return name, root, nil
}

func localPath(p string, allowRoot bool) (string, error) {
	if p == "" && allowRoot {
		return ".", nil
	}
	rel := filepath.FromSlash(p)
	if !filepath.IsLocal(rel) {
		return "", fail(http.StatusBadRequest, "%q is not a path inside the project", p)
	}
	return rel, nil
}

func (s *Server) handleTree(r *http.Request) (any, error) {
	name, root, err := s.projectRoot(r)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	query := r.URL.Query().Get("path")
	rel, err := localPath(query, true)
	if err != nil {
		return nil, err
	}
	dir := path.Clean(filepath.ToSlash(rel))
	bases := []string{"."}
	if repo := nestedRepo(root, dir); repo != "" {
		bases = append(bases, repo)
	}
	found := make([]map[string]bool, len(bases))
	var wg sync.WaitGroup
	for i, base := range bases {
		wg.Go(func() {
			defer logPanic()
			found[i] = ignoredPaths(r.Context(), root.Name(), base)
		})
	}
	changes, deleted := uncommittedChanges(r.Context(), root.Name())
	wg.Wait()
	ignored := map[string]bool{}
	for _, m := range found {
		maps.Copy(ignored, m)
	}
	node := &treeNode{Name: name, Path: "", Type: "dir"}
	if dir != "." {
		node = &treeNode{Name: path.Base(dir), Path: dir, Type: "dir", Ignored: underIgnored(dir, ignored)}
	}
	if err := walkTree(root, dir, node, ignored, changes, deletedChildren(deleted)); err != nil {
		if dir != "." {
			return nil, fail(http.StatusBadRequest, "%s cannot be listed: %v", query, err)
		}
		return nil, err
	}
	return node, nil
}

func underIgnored(dir string, ignored map[string]bool) bool {
	for p := dir; p != "."; p = path.Dir(p) {
		if ignored[p] {
			return true
		}
	}
	return false
}

func isRepo(root *os.Root, dir string) bool {
	_, err := root.Lstat(path.Join(dir, ".git"))
	return err == nil
}

func nestedRepo(root *os.Root, dir string) string {
	for p := dir; p != "."; p = path.Dir(p) {
		if isRepo(root, p) {
			return p
		}
	}
	return ""
}

func ignoredPaths(ctx context.Context, dir, base string) map[string]bool {
	out, err := exec.CommandContext(ctx, "git", "-C", filepath.Join(dir, filepath.FromSlash(base)), "ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z").Output()
	if err != nil {
		return nil
	}
	ignored := map[string]bool{}
	for p := range strings.SplitSeq(string(out), "\x00") {
		if p != "" {
			ignored[path.Join(base, strings.TrimSuffix(p, "/"))] = true
		}
	}
	return ignored
}

func deletedChildren(deleted []string) map[string]map[string]bool {
	children := map[string]map[string]bool{}
	for _, rel := range deleted {
		for p, isDir := rel, false; p != "."; p, isDir = path.Dir(p), true {
			parent := path.Dir(p)
			if children[parent] == nil {
				children[parent] = map[string]bool{}
			}
			children[parent][path.Base(p)] = isDir
		}
	}
	return children
}

func walkTree(root *os.Root, dir string, node *treeNode, ignored map[string]bool, changes map[string]string, gone map[string]map[string]bool) error {
	entries, err := fs.ReadDir(root.FS(), dir)
	if err != nil && !node.Deleted {
		return err
	}
	node.Children = []*treeNode{}
	for _, e := range entries {
		rel := path.Join(dir, e.Name())
		if slices.Contains(skippedNames, e.Name()) {
			continue
		}
		child := &treeNode{Name: e.Name(), Path: rel, Ignored: node.Ignored || ignored[rel], Change: changes[rel]}
		switch {
		case e.Type()&fs.ModeSymlink != 0:
			child.Type, child.Kind = "symlink", "symlink"
			child.Target, _ = root.Readlink(rel)
			child.Size = new(int64(len(child.Target)))
		case e.IsDir():
			child.Type = "dir"
			if child.Ignored || isRepo(root, rel) {
				child.Lazy, child.Children = true, []*treeNode{}
			} else if walkTree(root, rel, child, ignored, changes, gone) != nil {
				child.Children = []*treeNode{}
			}
		case e.Type().IsRegular():
			info, err := e.Info()
			if err != nil {
				continue
			}
			child.Type = "file"
			if !node.Ignored {
				child.Kind, _ = classify(e.Name(), sniff(root, rel))
			} else if kind, _ := classify(e.Name(), nil); kind != "binary" {
				child.Kind = kind
			}
			child.Size = new(info.Size())
		default:
			continue
		}
		node.Children = append(node.Children, child)
	}
	for name, isDir := range gone[dir] {
		if slices.Contains(skippedNames, name) || slices.ContainsFunc(entries, func(e fs.DirEntry) bool { return e.Name() == name }) {
			continue
		}
		child := &treeNode{Name: name, Path: path.Join(dir, name), Type: "file", Ignored: node.Ignored, Change: "D", Deleted: true}
		if isDir {
			child.Type = "dir"
			walkTree(root, child.Path, child, ignored, changes, gone)
		} else if kind, _ := classify(name, nil); kind != "binary" {
			child.Kind = kind
		}
		node.Children = append(node.Children, child)
	}
	slices.SortFunc(node.Children, func(a, b *treeNode) int {
		if (a.Type == "dir") != (b.Type == "dir") {
			if a.Type == "dir" {
				return -1
			}
			return 1
		}
		return cmp.Or(strings.Compare(strings.ToLower(a.Name), strings.ToLower(b.Name)), strings.Compare(a.Name, b.Name))
	})
	return nil
}

func sniff(root *os.Root, rel string) []byte {
	if kind, _ := classify(rel, nil); kind != "binary" {
		return nil
	}
	f, err := root.Open(rel)
	if err != nil {
		return nil
	}
	defer f.Close()
	head := make([]byte, sniffLen)
	n, _ := io.ReadFull(f, head)
	return head[:n]
}

func isPage(rel string) bool {
	rel = path.Clean(rel)
	ext := strings.ToLower(path.Ext(rel))
	return strings.HasPrefix(rel, pageDir) && (ext == ".html" || ext == ".htm")
}

func fileURL(route, name, rel string, info fs.FileInfo) string {
	return fmt.Sprintf("/api/projects/%s/%s?path=%s&v=%d", url.PathEscape(name), route, url.QueryEscape(rel), info.ModTime().UnixNano())
}

func (s *Server) handleFile(w http.ResponseWriter, r *http.Request, _ auth.Access) {
	view, tag, err := s.readView(r)
	if err == nil && tag != "" {
		h := w.Header()
		h.Set("ETag", tag)
		h.Set("Cache-Control", "no-cache")
		if view == nil {
			w.WriteHeader(http.StatusNotModified)
			return
		}
	}
	reply(w, r, view, err)
}

func (s *Server) readView(r *http.Request) (*fileView, string, error) {
	name, root, err := s.projectRoot(r)
	if err != nil {
		return nil, "", err
	}
	defer root.Close()
	query := r.URL.Query().Get("path")
	rel, err := localPath(query, false)
	if err != nil {
		return nil, "", err
	}

	info, err := root.Lstat(rel)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, "", fail(http.StatusNotFound, "%s not found", query)
	}
	if err != nil {
		return nil, "", fail(http.StatusBadRequest, "%s cannot be read inside the project: %v", query, err)
	}
	view := &fileView{Path: query}
	switch {
	case info.Mode()&fs.ModeSymlink != 0:
		view.Kind = "symlink"
		view.Target, _ = root.Readlink(rel)
		return view, "", nil
	case info.IsDir():
		return nil, "", fail(http.StatusBadRequest, "%s is a directory", query)
	}

	tag := fmt.Sprintf(`W/"%s-%x-%x"`, s.cfg.Version, info.Size(), info.ModTime().UnixNano())
	if r.Header.Get("If-None-Match") == tag {
		return nil, tag, nil
	}
	size := info.Size()
	view.Size = &size
	kind, lang := classify(info.Name(), nil)
	if slices.Contains([]string{"image", "pdf", "video", "audio"}, kind) {
		view.Kind, view.URL = kind, fileURL("raw", name, query, info)
		return view, tag, nil
	}
	if isPage(query) {
		view.Kind, view.URL = "page", fileURL("page", name, query, info)
	}
	limit := int64(maxTextFile)
	if slices.Contains(tableExts, strings.ToLower(filepath.Ext(rel))) {
		limit = maxTableFile
	}
	if size > limit {
		view.Kind = cmp.Or(view.Kind, "binary")
		return view, tag, nil
	}
	data, err := root.ReadFile(rel)
	if err != nil {
		return nil, "", err
	}
	if kind == "binary" {
		kind, lang = classify(info.Name(), data[:min(len(data), sniffLen)])
	}
	if kind != "binary" && !utf8.Valid(data) {
		kind, lang = "binary", ""
	}
	view.Kind, view.Lang = cmp.Or(view.Kind, kind), lang
	if kind != "binary" {
		view.Content = new(string(data))
	}
	return view, tag, nil
}

func (s *Server) handleRaw(w http.ResponseWriter, r *http.Request, _ auth.Access) {
	s.sendFile(w, r, sandbox)
}

func (s *Server) handlePage(w http.ResponseWriter, r *http.Request, _ auth.Access) {
	if !isPage(r.URL.Query().Get("path")) {
		respond.Error(w, r, http.StatusBadRequest, "only an HTML file in "+pageDir+" opens as a page")
		return
	}
	s.sendFile(w, r, func(h http.Header) {
		h.Set("Content-Security-Policy", pageCSP)
		h.Set("Content-Type", "text/html; charset=utf-8")
	})
}

func (s *Server) sendFile(w http.ResponseWriter, r *http.Request, protect func(http.Header)) {
	_, root, err := s.projectRoot(r)
	if err != nil {
		respond.Error(w, r, statusOf(err), err.Error())
		return
	}
	defer root.Close()
	query := r.URL.Query().Get("path")
	rel, err := localPath(query, false)
	if err != nil {
		respond.Error(w, r, statusOf(err), err.Error())
		return
	}
	f, err := root.Open(rel)
	if err != nil {
		respond.Error(w, r, http.StatusNotFound, query+" not found")
		return
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || info.IsDir() {
		respond.Error(w, r, http.StatusBadRequest, query+" is not a file")
		return
	}
	protect(w.Header())
	w.Header().Set("Cache-Control", "no-cache")
	if t := mediaTypes[strings.ToLower(filepath.Ext(info.Name()))]; t != "" {
		w.Header().Set("Content-Type", t)
	}
	http.ServeContent(w, r, info.Name(), info.ModTime(), f)
}

func sandbox(h http.Header) {
	h.Set("Content-Security-Policy", "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox")
	h.Set("X-Content-Type-Options", "nosniff")
}

func (s *Server) handleCreateFile(r *http.Request) (any, error) {
	var req struct {
		Path    string `json:"path"`
		Content string `json:"content"`
	}
	if err := decode(r, &req); err != nil {
		return nil, err
	}
	_, root, err := s.projectRoot(r)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	rel, err := localPath(req.Path, false)
	if err != nil {
		return nil, err
	}
	if parent := filepath.Dir(rel); parent != "." {
		if err := root.MkdirAll(parent, 0o755); err != nil {
			return nil, fail(http.StatusBadRequest, "%v", err)
		}
	}
	f, err := root.OpenFile(rel, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644)
	if errors.Is(err, fs.ErrExist) {
		return nil, failField(http.StatusConflict, "path", "%s already exists", req.Path)
	}
	if err != nil {
		return nil, fail(http.StatusBadRequest, "%v", err)
	}
	if _, err := io.WriteString(f, req.Content); err != nil {
		f.Close()
		return nil, err
	}
	if err := f.Close(); err != nil {
		return nil, err
	}
	return map[string]string{"path": req.Path}, nil
}

func (s *Server) handleUpload(r *http.Request) (any, error) {
	_, root, err := s.projectRoot(r)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	if err := parseForm(r, maxUploadBody, "upload"); err != nil {
		return nil, err
	}
	defer r.MultipartForm.RemoveAll()

	folder, err := localPath(r.FormValue("folder"), true)
	if err != nil {
		return nil, err
	}
	files := r.MultipartForm.File["files"]
	if len(files) == 0 {
		return nil, fail(http.StatusBadRequest, "the upload carries no files")
	}
	targets := make([]string, len(files))
	var existing []string
	for i, fh := range files {
		base, err := uploadName(fh)
		if err != nil {
			return nil, err
		}
		target := filepath.Join(folder, base)
		if slices.Contains(targets[:i], target) {
			return nil, fail(http.StatusBadRequest, "the upload holds two files named %s", base)
		}
		targets[i] = target
		if _, err := root.Lstat(targets[i]); err == nil {
			existing = append(existing, filepath.ToSlash(targets[i]))
		}
	}
	if len(existing) > 0 && r.URL.Query().Get("overwrite") != "1" {
		return nil, fail(http.StatusConflict, "uploading would overwrite %s", strings.Join(existing, ", "))
	}
	if folder != "." {
		if err := root.MkdirAll(folder, 0o755); err != nil {
			return nil, fail(http.StatusBadRequest, "%v", err)
		}
	}
	for i, fh := range files {
		if err := saveUpload(root, targets[i], fh); err != nil {
			return nil, err
		}
	}
	return map[string]int{"count": len(files)}, nil
}

func imageBlocks(files []*multipart.FileHeader) ([]any, error) {
	var blocks []any
	for _, fh := range files {
		data, err := readUpload(fh)
		if err != nil {
			return nil, err
		}
		mt := http.DetectContentType(data)
		if !slices.Contains(promptImages, mt) {
			return nil, fail(http.StatusBadRequest, "%s is not a PNG, JPEG, GIF, or WebP image", fh.Filename)
		}
		blocks = append(blocks, map[string]any{"type": "image", "source": map[string]any{"type": "base64", "media_type": mt, "data": base64.StdEncoding.EncodeToString(data)}})
	}
	return blocks, nil
}

func uploadName(fh *multipart.FileHeader) (string, error) {
	base := path.Base(strings.ReplaceAll(fh.Filename, `\`, "/"))
	if base == "." || base == ".." || base == "/" {
		return "", fail(http.StatusBadRequest, "%q is not a file name", fh.Filename)
	}
	return base, nil
}

func readUpload(fh *multipart.FileHeader) ([]byte, error) {
	src, err := fh.Open()
	if err != nil {
		return nil, err
	}
	defer src.Close()
	return io.ReadAll(src)
}

func saveUpload(root *os.Root, rel string, fh *multipart.FileHeader) error {
	src, err := fh.Open()
	if err != nil {
		return err
	}
	defer src.Close()
	mode, exists := os.FileMode(0o644), false
	old, err := root.OpenFile(rel, os.O_WRONLY, 0)
	if err == nil {
		info, err := old.Stat()
		old.Close()
		if err != nil {
			return err
		}
		mode, exists = info.Mode().Perm(), true
	} else if !errors.Is(err, fs.ErrNotExist) {
		return fail(http.StatusBadRequest, "%v", err)
	}
	for {
		link, err := root.Readlink(rel)
		if err != nil {
			break
		}
		rel = filepath.Join(filepath.Dir(rel), link)
	}
	tmp := filepath.Join(filepath.Dir(rel), ".claudex-upload-"+rand.Text())
	dst, err := root.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_EXCL, mode)
	if err != nil {
		return fail(http.StatusBadRequest, "%v", err)
	}
	defer root.Remove(tmp)
	_, err = io.Copy(dst, src)
	if err == nil && exists {
		err = dst.Chmod(mode)
	}
	if err == nil {
		err = dst.Sync()
	}
	if closeErr := dst.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	return root.Rename(tmp, rel)
}
