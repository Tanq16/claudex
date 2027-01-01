# Getting started

ClaudeX is a local web UI that manages the projects in the folders you pick and the chats running in them.

```bash
claudex                          # http://127.0.0.1:8080
claudex -listen 127.0.0.1:9000
claudex -config ~/claudex-work   # state, settings, and presets under ~/claudex-work
```

| Flag | Default | Sets |
|---|---|---|
| `-listen` | `127.0.0.1:8080` | the address to listen on |
| `-config` | `~/.config/claudex` | the directory for state, settings, presets, and images |
| `-trusted-proxies` | `127.0.0.0/8,::1/128` | the CIDRs whose `X-Forwarded-For` header names the client in the sign-in log |
| `-debug` | off | debug-level logs |

Every `~/.config/claudex/` path in these guides is relative to `-config`. Logs go to stderr, as text on a terminal and as JSON otherwise.

## Project roots

A project root is a folder whose subfolders are your projects. Add and remove roots under Settings > General. Until you add one, ClaudeX uses `projects` in the config directory.

- **Adding a root** takes a full path or one starting with `~`, and shows which projects it adds first. A folder that is a git repository itself gets a warning, because its subfolders would become the projects.
- **A root inside another root** works, and each lists its own projects.
- **Removing a root** needs its sessions stopped first. Nothing on disk changes, and adding it again brings back each project's settings.
- **A missing root**, such as one on an unplugged drive, shows as unavailable and does not stop ClaudeX from starting.

## Sign-in

ClaudeX holds one account. While none exists, each start logs a setup token. The first visit asks for that token, a username, and a password of at least 12 characters.

- **Sessions** end after 24 hours without a request, and 7 days after signing in however much they are used. They survive a restart and an update.
- **Ending a session**, by signing out, changing the password, or expiry, closes that browser's terminal shell and live updates.
- **A password change** signs out every other browser.
- **Two-factor** is set up under Settings > General by scanning a QR code and entering one code. Removing it asks for the password.
- **Three wrong codes** at sign-in send the browser back to the password step.
- **Sign-in activity** under Settings > General lists the last 500 sign-in events since ClaudeX started.
- **A forgotten password** is reset by deleting `users.json` from the config directory and restarting ClaudeX, which logs a new setup token.

## Updating

Settings > General shows the ClaudeX version and checks GitHub for a newer release each time Settings opens. The Update button appears when there is one.

- **What it does:** it downloads the release binary for this platform, checks its SHA-256 digest, and replaces the running binary in place.
- **Restart:** ClaudeX restarts in the same process and terminal, with the same arguments. Running sessions come back with `--continue`, and any turn in progress is cut off. The page offers Reload once the new version answers.
- **No button:** a binary in a folder ClaudeX cannot write to is never offered an update. `/usr/local/bin` after `sudo mv` is one such folder. A local `go build` reports `dev-build` and is not offered one either.

## Usage and machine

- **Usage:** Settings > General shows each Claude account's login state and 5-hour and weekly usage, and every Antigravity quota group. ClaudeX reads it when the tab opens and reuses it for 5 minutes. The refresh button reads it again.
- **Expiring logins:** an account's login chip shows the end date, in the theme's warning color, in the last week before that login ends.
- **Machine:** Settings > Machine shows the installed `claude` and `agy` versions and the listening TCP ports with their processes. It is read when Settings opens and on refresh.
