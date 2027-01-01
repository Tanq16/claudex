# Projects and sessions

Every folder in a [project root](01-getting-started.md#project-roots) that does not start with a dot is a project. A project runs one session at a time, and every session is a chat.

## Starting a session

The new-session dialog starts from an existing directory, a new empty one, or a clone from `gh`. With several roots, it asks which one a new directory goes in. It then picks:

- Claude or Antigravity
- the account, for Claude
- the model, effort, and permission mode
- the MCP servers
- whether to continue the last conversation

A new empty directory starts as a git repository on `main` unless its Initialize git switch is off. Launching never touches the project's AI files. `~/.config/claudex/state.json` keeps each project's launch settings from its first launch on.

- **Permissions:** a session starts in Bypass unless the project has a saved permission mode.
- **Accounts:** picking another account later starts new conversations there. Old transcripts stay with the old account.

## The dashboard

The dashboard lists active sessions, with the ones that need you first, and every other project below them. One search covers both lists.

| State | Means |
|---|---|
| Needs approval, Has a question | the session is waiting for your answer |
| Failed | the last turn ended with an error. A turn you stopped does not count |
| New reply | a turn ended since the chat was last open |
| Working | a turn is running |
| Idle | nothing new |
| Scheduled | a scheduled task is set, with its next run in the time column |

- **It never updates by itself.** It loads when you open it, and the refresh button loads it again.
- **Each row** also shows whether the session uses MCP servers or connectors, whether auto-compaction is on, the branch, and the project root, as far as the width allows.
- **Stop** ends an idle session at once. It asks first when a turn, a background task, or a scheduled task would stop with it.
- **Projects with the same name** show their root in the header.

## How sessions run

ClaudeX hosts each Claude session itself, as a `claude -p` stream-json process. Closing the browser does not stop it. [Antigravity](10-antigravity.md) sessions run `agy acp`.

- **Active:** a project shows as active while its session runs.
- **Restarting ClaudeX:** sessions stop with it and come back with `claude --continue` at its next start.
- **Restarting a session** continues its conversation the same way.
- **Ctrl+C** exits at once when every session is idle. Otherwise it lists what is still running, and a second Ctrl+C stops those sessions and exits.
- **`SIGTERM`**, or ClaudeX running without a terminal, stops them without asking.

## The project page

The page holds the chat, the project's files, and the session's controls.

- **Files:** browse and render them, create new ones, and upload up to 1 GiB at a time.
- **Previews:** PDFs and images open full screen. Video and audio play in the page when the browser supports the format.
- **HTML pages:** an HTML file in the project's `.agents/artifacts/` opens as a working page, with a full-screen button and a Source view for files up to 2 MB. The page cannot reach ClaudeX, other files, or the network, so its styles, scripts, and images have to be inside the file. HTML files anywhere else open as code.
- **Tables:** CSV and TSV files up to 10 MB show as a table. Files up to 2 MB also have a Source view.
- **Deleted files:** a file that `git status` reports as deleted shows in red with any missing parent folders, and does not open.
- **Shell commands** run in the project directory.
- **Copy session** copies the conversation as Markdown.
- **Session details** open from the agent mark in the session rail. They show the status, start time, last activity, account, context use, and limits. Claude reports context by category, and Antigravity reports only the total.
- **Restart** and **Stop** act on the session.
- **Apply presets** shows once Settings tracks a [preset](08-presets.md), and **Clean** removes applied ones.
- **Switching sessions** from the header keeps the page's layout. Each project's expanded folders and chat scroll come back when its page opens again in the same tab.

## Terminal

The Terminal page runs one login shell, `$SHELL -l`, in the home directory.

- **Starting:** no shell runs until Start is pressed. Start and Stop float at the top right and fade while a shell runs.
- **Going back to the chat:** ⌥+C (Alt+C) opens the project you were last on, or the most recently active session after a reload. The shell never gets that key, so press Esc and then C to send it.
- **Leaving the page** keeps the shell running for up to an hour.
- **A dropped connection** ends it.
