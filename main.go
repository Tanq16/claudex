package main

import (
	"flag"
	"fmt"
	"log/slog"
	"net/netip"
	"os"
	"strings"
	"syscall"

	"github.com/charmbracelet/x/term"
	"github.com/tanq16/claudex/internal/auth"
	"github.com/tanq16/claudex/internal/paths"
	"github.com/tanq16/claudex/internal/server"
	"github.com/tanq16/claudex/internal/speech"
)

var Version = server.DevBuild

func main() {
	if len(os.Args) == 4 && os.Args[1] == speech.WorkerArg {
		if speech.RunWorker(os.Args[2], os.Args[3]) != nil {
			os.Exit(1)
		}
		return
	}
	home, err := os.UserHomeDir()
	if err != nil {
		home = "."
	}
	configDir := flag.String("config", paths.ConfigDir(home), "Directory holding the state, settings, presets, and images")
	listen := flag.String("listen", "127.0.0.1:8080", "Address to listen on")
	root := flag.String("root", "", "Directory whose subdirectories are the projects (default <config>/projects)")
	proxies := flag.String("trusted-proxies", "127.0.0.0/8,::1/128", "Comma-separated CIDRs whose X-Forwarded-For names the client")
	debug := flag.Bool("debug", false, "Log at debug level")
	flag.Parse()
	if flag.NArg() > 0 {
		fmt.Fprintf(flag.CommandLine.Output(), "claudex takes no arguments, got %q\n", flag.Arg(0))
		flag.Usage()
		os.Exit(2)
	}
	trusted, err := parsePrefixes(*proxies)
	if err != nil {
		fmt.Fprintf(flag.CommandLine.Output(), "invalid -trusted-proxies: %v\n", err)
		os.Exit(2)
	}

	setupLogs(*debug)
	slog.Info("starting", "version", Version, "config", *configDir)

	a, err := auth.New(auth.Config{App: "claudex", Name: "claudex", Dir: *configDir, TrustedProxies: trusted})
	if err != nil {
		slog.Error("failed to load the accounts", "err", err)
		os.Exit(1)
	}
	srv := server.New(server.Config{
		Listen:      *listen,
		ConfigDir:   *configDir,
		Root:        *root,
		Home:        home,
		Version:     Version,
		Shell:       os.Getenv("SHELL"),
		Interactive: term.IsTerminal(os.Stdin.Fd()),
	}, a)
	if err := srv.Setup(); err != nil {
		slog.Error("failed to set up server", "err", err)
		os.Exit(1)
	}
	next, err := srv.Run()
	if err != nil {
		slog.Error("server stopped", "err", err)
		os.Exit(1)
	}
	if next != "" {
		slog.Info("restarting into the update", "path", next)
		err := syscall.Exec(next, os.Args, os.Environ())
		slog.Error("failed to restart into the update", "err", err)
		os.Exit(1)
	}
	slog.Info("stopped")
}

func parsePrefixes(list string) ([]netip.Prefix, error) {
	var out []netip.Prefix
	for part := range strings.SplitSeq(list, ",") {
		if part = strings.TrimSpace(part); part == "" {
			continue
		}
		p, err := netip.ParsePrefix(part)
		if err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, nil
}

func setupLogs(debug bool) {
	opts := &slog.HandlerOptions{Level: slog.LevelInfo}
	if debug {
		opts.Level = slog.LevelDebug
	}
	var handler slog.Handler = slog.NewJSONHandler(os.Stderr, opts)
	if term.IsTerminal(os.Stderr.Fd()) {
		handler = slog.NewTextHandler(os.Stderr, opts)
	}
	slog.SetDefault(slog.New(handler))
}
