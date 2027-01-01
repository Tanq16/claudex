<div align="center">
  <img src="internal/server/static/icons/logo.svg" alt="ClaudeX Logo" width="200">
  <h1>ClaudeX</h1>

  <a href="https://github.com/tanq16/claudex/actions/workflows/release.yaml"><img alt="Build Workflow" src="https://github.com/tanq16/claudex/actions/workflows/release.yaml/badge.svg"></a>&nbsp;<a href="https://github.com/tanq16/claudex/releases"><img alt="GitHub Release" src="https://img.shields.io/github/v/release/tanq16/claudex"></a><br><br>
  <a href="#features">Features</a> &bull; <a href="#screenshots">Screenshots</a> &bull; <a href="#install">Install</a> &bull; <a href="#usage">Usage</a> &bull; <a href="#notes">Notes</a>
</div>

---

ClaudeX is an opinionated companion for Claude Code and Antigravity. It runs their chats, across all your Claude accounts, from one local web UI, and keeps every instruction and skill inside the project.

<picture>
  <source media="(prefers-color-scheme: light)" srcset=".github/assets/philosophy-light.svg">
  <img src=".github/assets/philosophy-dark.svg" alt="Presets are copied into the project folder and MCP servers are picked per project. Global skills, hooks, plugins, and memory are not used." width="100%">
</picture>

## Security

ClaudeX has its own sign-in. A signed-in browser gets a login shell as the user running ClaudeX and can drive every session.

- **First start** logs a one-time setup token. The first visit asks for it, a username, and a password.
- **Two-factor** with an authenticator app is optional, under Settings > General.
- **The session cookie** is `Secure`, so a browser signs in on `http://localhost`, `http://127.0.0.1`, or HTTPS, and not on a plain-HTTP LAN address.
- **MCP sign-ins** are stored unencrypted in `~/.config/claudex/mcp-servers.json`, readable only by your user.
- **Remote access** goes through an HTTPS reverse proxy such as Caddy, since ClaudeX binds to `127.0.0.1` by default.

## Features

Built to run agent work from one page:

- Presets pulled from git and applied per project
- Project bootstrap, including `gh` clones
- One set of settings defaults across accounts
- Rendered chats beside the project's files
- Antigravity chats through `agy acp`, beside Claude
- MCP servers added and signed in to from the browser, shared by Claude and Antigravity
- Every folder in your project roots as a project, with restarts that continue the conversation
- Timed messages, repeating tasks, and playbooks of saved prompts, sent with no browser open
- A login shell in the browser, on the Terminal page
- Dictation into the message box, transcribed on your machine and cleaned up by the project's own agent
- 18 color themes, dark and light, on desktop and phone

And kept deliberately small:

- **Instructions and skills only.** `AGENTS.md` and skills drive every chat and subagent.
- **Presets.** Skills and rules from any git repository, copied into projects.
- **No extras.** No hooks, plugins, custom agents, memory, or global skills.
- **Compaction on your terms.** The agent's own compaction is only a safety net at 90%. Each project can compact earlier, between limits you pick, with `/compact` or your own playbook, and then carry on with the work.
- **Project-local.** Applied skills and instructions stay in the project, hidden from git.

## Screenshots

<details>
<summary>Click to expand</summary>

### Dashboard

| Desktop | Mobile |
| :---: | :---: |
| <img src=".github/assets/dashboard-desktop.png" alt="Dashboard desktop" width="100%" /> | <img src=".github/assets/dashboard-mobile.png" alt="Dashboard mobile" width="100%" /> |

### New session

| Desktop | Mobile |
| :---: | :---: |
| <img src=".github/assets/new-session-desktop.png" alt="New session desktop" width="100%" /> | <img src=".github/assets/new-session-mobile.png" alt="New session mobile" width="100%" /> |

### Project

| Desktop | Mobile |
| :---: | :---: |
| <img src=".github/assets/project-desktop.png" alt="Project desktop" width="100%" /> | <img src=".github/assets/project-mobile.png" alt="Project mobile" width="100%" /> |

### Chat

| Desktop | Mobile |
| :---: | :---: |
| <img src=".github/assets/chat-desktop.png" alt="Chat desktop" width="100%" /> | <img src=".github/assets/chat-mobile.png" alt="Chat mobile" width="100%" /> |

### Terminal

| Desktop | Mobile |
| :---: | :---: |
| <img src=".github/assets/terminal-desktop.png" alt="Terminal desktop" width="100%" /> | <img src=".github/assets/terminal-mobile.png" alt="Terminal mobile" width="100%" /> |

### Settings

| Desktop | Mobile |
| :---: | :---: |
| <img src=".github/assets/settings-desktop.png" alt="Settings desktop" width="100%" /> | <img src=".github/assets/settings-mobile.png" alt="Settings mobile" width="100%" /> |

</details>

## Install

Prerequisites:

- `claude`, signed in, on your `PATH`.
- `agy` 1.5.19 or newer, signed in, for Antigravity sessions.
- `gh`, signed in, to list and clone repositories from the web UI.
- `git` for pulling presets.

### Release binary

```bash
# Linux/macOS
curl -sL https://github.com/tanq16/claudex/releases/latest/download/claudex-$(uname -s | tr '[:upper:]' '[:lower:]')-$(uname -m | sed 's/x86_64/amd64/;s/aarch64/arm64/') -o claudex
chmod +x claudex
sudo mv claudex /usr/local/bin/
```

Each release carries `claudex-linux-amd64`, `claudex-linux-arm64`, `claudex-darwin-amd64`, and `claudex-darwin-arm64`.

### From source

Needs Go 1.27 and `uv`.

```bash
git clone https://github.com/tanq16/claudex.git
cd claudex
make build
```

`make build-all` produces all four platform binaries instead.

## Usage

There are two ways to use it:

- **Harness**, the default. ClaudeX never writes `AGENTS.md`, `CLAUDE.md`, skills, or its block in `.git/info/exclude`, so Claude and Antigravity use whatever the folder already has.
- **Presets**, opt-in per project. Apply presets replaces those files with copies built from presets you keep in git repositories.

```bash
claudex  # http://127.0.0.1:8080
```

- **Projects** are the folders in your project roots, added under Settings > General. A project is active while its chat runs.
- **Chats** run `claude -p` on the project page, with approval cards.
- **Antigravity chats** run `agy acp`, picked in the new-session dialog.
- **New session** picks a directory, Claude or Antigravity, an account, the model, and permissions.
- **Apply presets** and **Clean** sit on the project page.
- **Settings** manages the account defaults, preset repositories, MCP servers, and dictation.
- **Dictation** is off until you turn it on under Settings > Dictation. It then starts from the mic beside Send, or ⌥+/ (Alt+/).

The guides cover each part in full:

1. [Getting started](docs/01-getting-started.md): flags, sign-in, and updates
2. [Projects and sessions](docs/02-projects-and-sessions.md): starting, restarting, the project page, and the terminal
3. [Chat](docs/03-chat.md): messages, saved prompts, and playbooks
4. [Scheduling](docs/04-scheduling.md): timed messages and repeating tasks
5. [Auto-compaction](docs/05-auto-compaction.md): the two limits, and how it fits around schedules and playbooks
6. [Dictation](docs/06-dictation.md): models, cleanup, the dictionary, and history
7. [MCP servers](docs/07-mcp-servers.md): adding servers and signing in
8. [Presets](docs/08-presets.md): skills and rules from git
9. [Settings defaults](docs/09-settings-defaults.md): one set of agent settings across accounts
10. [Antigravity](docs/10-antigravity.md): what differs from Claude

## Notes

- **Accounts** are `~/.claude` and every `~/.claudeN`, such as `~/.claude2`.
- **A project's account** is picked at launch. Picking another account later starts new conversations there, and old transcripts stay with the old account.
- **Dictation** needs a browser on HTTPS or localhost, and its first use downloads the speech engine and a model of 0.7 to 2.2 GB.
- **Another repo's agent files** stay in your working tree when the repository tracks them. [Presets](docs/08-presets.md#another-repositorys-agent-files) covers the sparse-checkout that removes them.
