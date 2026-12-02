package cmd

import (
	"log/slog"
	"maps"
	"os"
	"os/signal"
	"slices"
	"syscall"

	"github.com/charmbracelet/x/term"
	"github.com/spf13/cobra"
	"github.com/tanq16/claudex/internal/paths"
	"github.com/tanq16/claudex/internal/server"
)

var serveFlags struct {
	host   string
	port   int
	config string
	root   string
}

var serveCmd = &cobra.Command{
	Use:   "serve",
	Short: "Serve the web UI that manages the projects under a root directory and their Claude sessions",
	Args:  cobra.NoArgs,
	Run: func(cmd *cobra.Command, args []string) {
		srv := server.New(server.Config{Host: serveFlags.host, Port: serveFlags.port, ConfigDir: serveFlags.config, Root: serveFlags.root, Version: AppVersion})
		if err := srv.Setup(); err != nil {
			slog.Error("failed to set up server", "err", err)
			os.Exit(1)
		}
		errc := make(chan error, 1)
		go func() { errc <- srv.Run() }()

		signals := make(chan os.Signal, 1)
		signal.Notify(signals, os.Interrupt, syscall.SIGTERM)
		interactive := term.IsTerminal(os.Stdin.Fd())
		warned := false
		for {
			select {
			case err := <-errc:
				srv.Shutdown()
				slog.Error("server error", "err", err)
				os.Exit(1)
			case sig := <-signals:
				busy := srv.Busy()
				if sig == syscall.SIGTERM || !interactive || len(busy) == 0 || warned {
					srv.Shutdown()
					slog.Info("stopped")
					return
				}
				for _, name := range slices.Sorted(maps.Keys(busy)) {
					slog.Warn("attached session is busy", "session", name, "busy", busy[name])
				}
				slog.Warn("press Ctrl+C again to stop these sessions and exit")
				warned = true
			}
		}
	},
}

func init() {
	home, err := os.UserHomeDir()
	if err != nil {
		home = "."
	}
	serveCmd.Flags().StringVarP(&serveFlags.host, "host", "H", "127.0.0.1", "Host to bind to")
	serveCmd.Flags().IntVarP(&serveFlags.port, "port", "p", 8080, "Port to listen on")
	serveCmd.Flags().StringVarP(&serveFlags.config, "config", "c", paths.ConfigDir(home), "Directory holding the state, settings, presets, and images")
	serveCmd.Flags().StringVarP(&serveFlags.root, "root", "r", "", "Directory whose subdirectories are the projects (default <config>/projects)")
}
