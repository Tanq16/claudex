package main

import (
	"flag"
	"fmt"
	"log/slog"
	"os"
	"syscall"

	"github.com/charmbracelet/x/term"
	"github.com/tanq16/claudex/internal/paths"
	"github.com/tanq16/claudex/internal/server"
)

var Version = server.DevBuild

func main() {
	home, err := os.UserHomeDir()
	if err != nil {
		home = "."
	}
	configDir := flag.String("config", paths.ConfigDir(home), "Directory holding the state, settings, presets, and images")
	listen := flag.String("listen", "127.0.0.1:8080", "Address to listen on")
	root := flag.String("root", "", "Directory whose subdirectories are the projects (default <config>/projects)")
	debug := flag.Bool("debug", false, "Log at debug level")
	flag.Parse()
	if flag.NArg() > 0 {
		fmt.Fprintf(flag.CommandLine.Output(), "claudex takes no arguments, got %q\n", flag.Arg(0))
		flag.Usage()
		os.Exit(2)
	}

	setupLogs(*debug)
	slog.Info("starting", "version", Version, "config", *configDir)

	srv := server.New(server.Config{
		Listen:      *listen,
		ConfigDir:   *configDir,
		Root:        *root,
		Home:        home,
		Version:     Version,
		Shell:       os.Getenv("SHELL"),
		Interactive: term.IsTerminal(os.Stdin.Fd()),
	})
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
