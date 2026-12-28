package dictation

import (
	"bytes"
	"cmp"
	"compress/gzip"
	"context"
	_ "embed"
	"io"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"unicode"
)

const (
	markdownNames = 100
	fileNames     = 50
	replyNames    = 40
	properUses    = 3
	maxMarkdown   = 1 << 20
	recentCommits = "400"
)

//go:embed words.txt.gz
var wordList []byte

var (
	token      = regexp.MustCompile(`[A-Za-z][A-Za-z0-9]*(?:[._-][A-Za-z0-9]+)*`)
	noise      = regexp.MustCompile("https?://\\S+|<[^>]+>|\\b[0-9a-f]{12,}\\b")
	pictures   = regexp.MustCompile(`(?i)\.(png|jpe?g|gif|webp|avif|svg|ico|bmp)$`)
	agentFiles = []string{"AGENTS.md", "CLAUDE.md", "GEMINI.md", "AGENTS.partial.md"}

	everyday = sync.OnceValue(func() map[string]struct{} {
		words := map[string]struct{}{}
		gz, err := gzip.NewReader(bytes.NewReader(wordList))
		if err != nil {
			return words
		}
		data, _ := io.ReadAll(gz)
		for word := range strings.Lines(string(data)) {
			words[strings.TrimSpace(word)] = struct{}{}
		}
		return words
	})
)

func unusual(word string) bool {
	if len(word) < 3 {
		return false
	}
	if strings.ContainsAny(word, "._0123456789") {
		return true
	}
	for part := range strings.SplitSeq(word, "-") {
		if strings.IndexFunc(part[min(1, len(part)):], unicode.IsUpper) >= 0 {
			return true
		}
		if _, known := everyday()[strings.ToLower(part)]; !known {
			return true
		}
	}
	return false
}

func namesIn(text string, limit int) []string {
	text = noise.ReplaceAllString(text, " ")
	counts, proper, plain := map[string]int{}, map[string]int{}, map[string]int{}
	var order []string
	for _, at := range token.FindAllStringIndex(text, -1) {
		word := text[at[0]:at[1]]
		if counts[word] == 0 {
			order = append(order, word)
		}
		counts[word]++
		if word == strings.ToLower(word) {
			plain[word]++
		} else if midSentence(text[:at[0]]) {
			proper[word]++
		}
	}
	order = slices.DeleteFunc(order, func(word string) bool {
		return !unusual(word) && (proper[word] < properUses || proper[word] <= plain[strings.ToLower(word)])
	})
	slices.SortStableFunc(order, func(a, b string) int { return cmp.Compare(counts[b], counts[a]) })
	return order[:min(limit, len(order))]
}

func midSentence(before string) bool {
	word, spaced := strings.CutSuffix(before, " ")
	return spaced && word != "" && (word[len(word)-1] == ',' || unicode.IsLower(rune(word[len(word)-1])))
}

func git(ctx context.Context, dir string, args ...string) []string {
	out, err := exec.CommandContext(ctx, "git", append([]string{"-C", dir}, args...)...).Output()
	if err != nil {
		return nil
	}
	return strings.FieldsFunc(string(out), func(r rune) bool { return r == 0 })
}

func markdown(ctx context.Context, dir string) string {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return ""
	}
	defer root.Close()
	var b strings.Builder
	for _, name := range git(ctx, dir, "ls-files", "-z", "*.md") {
		if slices.Contains(agentFiles, path.Base(name)) || strings.Contains(name, "skills/") {
			continue
		}
		if data, err := root.ReadFile(filepath.FromSlash(name)); err == nil {
			b.Write(data)
			b.WriteByte('\n')
		}
		if b.Len() > maxMarkdown {
			break
		}
	}
	return b.String()
}

func recentFiles(ctx context.Context, dir string) []string {
	tracked := map[string]struct{}{}
	for _, name := range git(ctx, dir, "ls-files", "-z") {
		tracked[name] = struct{}{}
	}
	var out []string
	add := func(name string) {
		if base := path.Base(name); len(out) < fileNames && !pictures.MatchString(base) && !slices.Contains(out, base) {
			out = append(out, base)
		}
	}
	for _, name := range git(ctx, dir, "diff", "--name-only", "--relative", "-z", "HEAD") {
		add(name)
	}
	for _, name := range git(ctx, dir, "log", "--name-only", "--relative", "--format=", "-z", "-n", recentCommits) {
		if _, ok := tracked[name]; ok {
			add(name)
		}
	}
	return out
}

func projectNames(ctx context.Context, dir, replies string) []string {
	var docs, files []string
	var wg sync.WaitGroup
	wg.Go(func() {
		defer logPanic()
		docs = namesIn(markdown(ctx, dir), markdownNames)
	})
	wg.Go(func() {
		defer logPanic()
		files = recentFiles(ctx, dir)
	})
	wg.Wait()
	var out []string
	for _, name := range slices.Concat(docs, files, namesIn(replies, replyNames)) {
		if !slices.Contains(out, name) {
			out = append(out, name)
		}
	}
	return out
}
