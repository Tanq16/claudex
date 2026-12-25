# Web UI

A local web UI that manages the projects under one root directory and the chats running in them.

```bash
claudex                                  # http://127.0.0.1:8080, projects under ~/.config/claudex/projects
claudex -root ~/code -listen 127.0.0.1:9000
claudex -config ~/claudex-work           # state, settings, presets, and projects under ~/claudex-work
```

`-config` names the directory holding claudex's state, settings, presets, and images, and defaults to `~/.config/claudex`. Every `~/.config/claudex/` path in these docs is relative to it.

`-debug` logs at debug level. Logs go to stderr, as text on a terminal and as JSON otherwise.

`-trusted-proxies` lists the CIDRs whose `X-Forwarded-For` header names the client in the sign-in log, and defaults to `127.0.0.0/8,::1/128`.

## Sign-in

claudex holds one account. While none exists, each start logs a setup token, and the first visit asks for it, a username, and a password of at least 12 characters.

- **Sessions** end after 24 hours without a request, and 7 days after signing in however much they are used. They survive a restart and an update.
- **Ending a session**, by signing out, changing the password, or expiry, closes that browser's terminal shell and live updates.
- **A password change** signs out every other browser.
- **Two-factor** is set up under Settings > General by scanning a QR code and entering one code. Removing it asks for the password.
- **Three wrong codes** at sign-in send the browser back to the password step.
- **Sign-in activity** under Settings > General lists the last 500 sign-in events since claudex started.
- **A forgotten password** is reset by deleting `users.json` from the config directory and restarting claudex, which logs a new setup token.

## Sessions

Every session is a chat: a `claude -p` stream-json process that claudex hosts itself and shows on the project page. It starts in Bypass permissions unless the project has a saved permission mode. Sessions stop with claudex and come back with `claude --continue` at its next start. Ctrl+C on claudex exits at once when every session is idle. Otherwise it lists what is still running, and a second Ctrl+C stops those sessions and exits. `SIGTERM`, or claudex running without a terminal, stops them without asking.

A project shows as active while its session runs, and a restart continues the conversation with `claude --continue`.

## Projects

Every folder under the root that does not start with a dot is a project. `state.json` keeps each project's launch settings from its first launch on.

The new-session dialog starts from an existing directory under the root, a new empty one, or a clone from `gh`. A new empty directory starts as a git repository on `main` unless its Initialize git switch is off. It picks Claude or Antigravity, the account, the model, effort, and permission mode, the MCP servers, and whether to continue the last conversation, then launches. Launching never touches the project's AI files.

A project's account is picked at launch. Picking another account later starts new conversations there, and old transcripts stay with the old account.

A project page browses and renders the project's files, takes new files and uploads, runs shell commands in the project directory, and copies the conversation as Markdown. A file that `git status` reports as deleted shows in the tree in red, with any missing parent folders, and does not open. PDFs and images open full screen, and CSV and TSV files show as a table with a Source view. The page also holds restart, stop, Apply presets, and Clean, which [presets.md](presets.md) covers. Apply presets shows only once Settings tracks a preset. Switching sessions from the header keeps the page's layout and reloads only the project's parts. Each project's expanded folders and chat scroll come back when its page opens again in the same tab.

## Chat

A project page centers on the chat, which shows replies, tool calls, subagents, background commands, and workflows as they happen. Approval cards answer tool permissions, questions, plans, and MCP prompts. The composer switches the model, effort, and permission mode, suggests slash commands, and Esc stops the turn. Pasted and dropped images reach the model inside the message, up to 32 MiB per message, and other files go in through the file tree's Upload button, up to 1 GiB per upload. A message sent mid-turn queues until the turn ends, and each queued message can be removed or sent at once. A pending approval in a project that is not on screen raises a toast and marks the Dashboard link. Settings covers each account's compliance with the defaults, the defaults themselves, and preset repositories. Its General tab opens on each Claude account's login state and 5-hour and weekly usage, and every Antigravity quota group. claudex reads usage when the tab opens and reuses it for 5 minutes, and the refresh button reads it again. A login chip turns peach during the last week before that account's login ends.

The session rail's agent mark opens the session details: status, start time, last activity, the account, context use, and limits. Claude reports context by category, and Antigravity reports only the total.

## MCP servers

Settings > MCP lists the MCP servers claudex manages. The new-session dialog picks which of them the project uses, starting from its last picks. The Connectors button on a project page changes the picks later, and turns claude.ai connectors on or off for a Claude project. Saving there restarts a running session and continues its conversation. Claude and Antigravity both get the picked servers, beside the project's own `.mcp.json`. When both name the same server, Antigravity gets claudex's.

- **Local command:** the agent starts the command itself, so there is no sign-in.
- **Remote:** claudex signs in, keeps the token, and forwards the agent's requests. The agent gets a claudex address, `http://127.0.0.1:8080/mcp/<name>`, and a key that stops working when its session ends. It never sees the token.
- **API key:** a server that takes a key instead of a sign-in gets it from the Headers field.
- **Transports:** remote servers must speak streamable HTTP. The legacy `sse` transport is refused when adding one.
- **Storage:** servers and their tokens live in `~/.config/claudex/mcp-servers.json`. Each session's server list is in `~/.config/claudex/mcp-sessions/<project>.json`.

Sign in opens the service's page in a new tab, which returns to claudex at `/mcp-callback`, on the address the page was opened at. That tab asks for the claudex login first when its browser is signed out.

- **Refused address:** some services only accept a `localhost` return address. claudex then asks you to paste the address the browser ends on. If the service shows the refusal on its own page, return to claudex and pick Sign in by pasting the address from the server's menu.
- **No self-registration:** a service that does not let claudex register itself needs an OAuth client you create there. Its ID and secret go under OAuth client.
- **Expiry:** claudex refreshes tokens on its own. A server whose sign-in can no longer be refreshed shows Signed out, and the agent's requests to it fail with a message to sign in.
- **Sign out** deletes claudex's copy of the token and does not revoke it at the service.

## Snippets

The snippets button beside the schedule button, or ⌥+L (Alt+L) on a project page, lists saved snippets, most used first, beside a preview of the highlighted one. A snippet is either text or a sequence of prompts, and the list filters by kind. Search matches a snippet's title, then its content.

- **Text:** picking one puts it at the composer's caret, with a space where it would touch a word.
- **Sequence:** picking one sends its first prompt, and each later prompt when the turn before it ends and its subagents and workflows are done. Picked mid-turn, it starts when that turn ends.
- **Managing:** the plus button adds a snippet, and each row's menu has Edit and Delete.
- **Storage:** snippets live in `~/.config/claudex/snippets.json`, shared by every project and every device.

claudex sends a sequence itself, so closing the browser does not stop it. Its progress shows above the composer in every tab.

- **Waiting for subagents:** a turn can end while its background subagents or workflows still run. The next prompt waits until the last one has finished and the turn that takes its report has ended. The row shows how many it waits for, and Send now skips the wait. Background commands are not waited for, since a dev server never ends. Timed messages, scheduled tasks, and auto-compaction wait the same way.
- **Pausing:** stopping a turn pauses the sequence, and so does a turn that fails or stops at a usage limit. An Antigravity turn that ends with a plan to approve pauses it too. Resume appears once the turn has ended, and continues with the next prompt.
- **Restarts:** a sequence cut off by a stop or a restart comes back paused.
- **Other messages:** a message typed while a sequence runs waits until it ends. A timed message that comes due sends between two prompts.
- **Several at once:** a second sequence waits for the first to finish. Removing a paused sequence leaves the next one paused.
- **Scheduled tasks:** a repeating task and a sequence cannot run in the same session together.

## Scheduling

The schedule button between the context ring and Send opens a form prefilled with the composer's text. It schedules a single message or one of two repeating tasks. claudex sends both with no browser open, and both live in `state.json` with their project.

A single message sends once, in 15 minutes, 1 hour, or 3 hours, or at a picked date and time.

- **Waiting:** a single message waits above the composer with a countdown, Send now, and Remove, in every tab. The composer stays usable.
- **During a turn:** a message that comes due mid-turn sends when the turn and its subagents end, ahead of a repeating task's next prompt. Send now does not wait for the subagents.
- **Missed:** a message that came due while claudex or the session was stopped comes back marked overdue and waits for Send now or Remove.
- **Text only:** scheduling is unavailable while images are attached.

A repeating task resends one prompt, which can be text, a slash command, or a skill. Each run shows in the chat.

- **Repeat:** sends the prompt, then waits the set number of minutes after each turn and its subagents end. It suits work whose length varies, since the wait leaves room for usage limits.
- **Every N hours:** sends the prompt at once, then on the hour every 1 to 168 hours, counted from the hour it was created. A run that falls while claudex is down or a turn is still going is skipped, and the next one sends on time.
- **Run cap:** either kind ends after that many runs. 0 means no cap. Repeat starts at 20 and Every N hours at 0.
- **Timing:** claudex checks for due tasks once a minute, so a send lands up to a minute after its time.
- **Context:** a task relies on the project's auto-compaction, or on Claude's own, and the form warns when the project's is off. With both off, a long task can fill the context, which ends the task.
- **Composer:** stays locked while a task runs and shows the task's prompt, cadence, run count, and next send in place of the text box. Stop scheduled task sits beside the permission mode.
- **Dashboard:** a session running a task leaves the header's session list and shows under Schedules on the Dashboard, with its cadence and next run.
- **Interrupting:** Stop on a turn ends only that turn, and the task sends again at its next run.
- **Restarts:** a task survives a session restart and a claudex restart. A Repeat task sends again one interval after the session is back, and an Every N hours task at its next hour.
- **Ending:** a task ends at its run cap, on Stop scheduled task, and when a turn ends because the context is full or a send fails. An Antigravity task also ends when its quota runs out and when one prompt is larger than the model's context window. The chat says why it ended.

## Auto-compaction

The Auto-compaction button on a project page compacts the conversation once the context reaches a limit, from 10% to 95%. It is off by default. Its settings are saved per project and kept while it is off. claudex sends the compaction itself, so it needs no open browser.

- **At the limit:** the compaction waits for the turn and its subagents to end.
- **Buffer:** a turn still running when the context is this far past the limit is stopped, and the compaction runs at once. A limit of 40% with the default 10% buffer stops a turn at 50%. The stop is never later than 95%.
- **What a stop interrupts:** the tool call in progress, and any subagent the turn was waiting on. Claude's background subagents keep running and report afterwards. Antigravity's subagents stop with the turn.
- **After a stop:** a command is followed by a prompt to continue the work. A snippet is sent as it is, so end it with a prompt that continues.
- **Claude's own auto-compaction:** the claudex defaults turn it off. It compacts in the middle of a turn, but cannot run a snippet. To use it instead, turn on `autoCompactEnabled` in Settings > Config and leave this off.
- **What it sends:** a command, `/compact` unless you edit it. You can add your own instructions after it, such as `/compact keep the decisions`.
- **Snippets:** a snippet you pick is sent in place of the command. A sequence sends each of its prompts in turn. A deleted snippet falls back to `/compact`.
- **Order:** it runs before queued messages, timed messages, and the next prompt of a running sequence.
- **Skipped:** a turn that was stopped, failed, or left an approval waiting does not start one. The next turn that ends cleanly does.
- **Stopped:** a compaction you stop, one that fails, and one cut off by a restart are dropped. A new one starts at the next turn that ends cleanly above the limit.
- **Still full:** when compacting leaves the context at or above the limit, the chat says so. It does not run again until the context has dropped below the limit and filled back up.
- **Checks:** claudex reads the context every few seconds while a turn works. One very large tool result can still jump past the buffer before the turn stops.

## Terminal

The Terminal page runs one login shell, `$SHELL -l`, in the home directory and shows it with xterm.js. Opening the page starts no shell until Start is pressed. Moving to another page keeps the shell running. A dropped connection ends it, and so does an hour spent on other pages. Start and Stop float at the terminal's top right and fade while a session runs.

Settings > Machine shows the installed `claude` and `agy` versions, the projects root, and a table of the listening TCP ports with their processes. claudex reads them when Settings opens, and the refresh button reads them again.

Settings > General shows the claudex version and checks GitHub for a newer release each time Settings opens. An Update button appears when a newer release exists. Update downloads the release binary for this platform, checks it against the release's SHA-256 digest, and replaces the running binary in place. claudex then restarts in the same process, terminal, and arguments, and running sessions respawn with `--continue`, cutting off any turn in progress. The page offers Reload once the new version answers. A local `go build` reports `dev-build` and is never offered an update. A binary in a folder claudex cannot write to, such as `/usr/local/bin` after `sudo mv`, is not offered one either.

## Antigravity

The new-session dialog picks Claude or Antigravity for a project, and a directory runs one session of either kind at a time. An Antigravity session runs `agy acp --disable-telemetry`, and its chat, approval cards, and composer work as they do for Claude.

- **Requirements:** `agy` 1.5.19 or newer on the `PATH`, signed in by running `agy` once in a terminal.
- **Environment:** every `agy` run, including the `agy models` call behind the model list, gets `AGY_CLI_DISABLE_AUTO_UPDATE=true`. Sessions also get `AGY_CLI_AUTO_COMPACT_OVERRIDE=100%`.
- **Settings:** the model, effort, and permission mode apply after the session starts, because `agy acp` takes them only over the protocol. A stored model `agy` no longer offers falls back to its default.
- **Bypass:** Bypass is the `--dangerously-skip-permissions` launch flag, so switching into or out of it restarts the session and continues the conversation. Plan mode works with or without it.
- **Continue:** picks the newest `agy` conversation whose directory is the project, including ones started in a terminal.
- **History:** a stopped Antigravity project shows no chat until Continue replays the conversation.
- **`/clear`:** a message that is exactly `/clear` closes the conversation and starts a new one in the same process.
- **Plans:** a plan `agy` writes in Plan mode becomes the plan card. Approving it returns to the previous mode and tells `agy` to proceed.
- **MCP servers:** the project's `.mcp.json` servers and the ones picked for it go to `agy` with each session, and `agy` reads no other project MCP file.
- **MCP transports:** `agy` takes stdio and `http` servers, so claudex leaves out any other `.mcp.json` entry, including the legacy `sse`.
- **Images:** pasted and dropped images go inline.
- **Usage limits:** the session rail shows the Gemini 5-hour and weekly limits from `agy usage --json`. claudex reads them when a session starts and after a turn ends, at most once every 10 minutes. A turn that ends on a refusal or a `QUOTA_EXHAUSTED` error marks the quota exhausted at once.
- **Not available:** Claude accounts, claude.ai connectors, and stopping background tasks.
- **Logs:** each session logs to `~/.config/claudex/agy-logs/<project>.log`, and the error lines from its tail show when `agy` exits.
- **Settings page:** Antigravity in the Config tab checks `~/.gemini/antigravity-cli/settings.json` against its own defaults and applies them. They start as `allowNonWorkspaceAccess: true`, are edited there, and live in `~/.config/claudex/agy-defaults.json`. The tab also lists the global skills, agents, rules, and MCP servers under `~/.gemini`, and Clear removes the checked groups. `agy`'s built-in skills stay.

## Defaults editor

Settings > Config lists each Claude account and Antigravity. Picking one shows its drift from the defaults, Apply defaults, and the defaults editor. Every Claude account shares one set of defaults.

The editor shows the active keys grouped by section, each with an inline control. A list of strings shows as chips, each with a remove button, beside a field that adds one on Enter. Add key searches the agent's published settings schema and also takes keys the schema does not list yet, environment variables included. Claude Code's schema (https://json.schemastore.org/claude-code-settings.json) is cached at `~/.config/claudex/settings-schema.json`, and Antigravity's (https://antigravity.google/schemas/v1/settings.json) at `~/.config/claudex/agy-settings-schema.json`. Refresh upstream schema fetches the selected agent's again. Each Claude account lists the keys in its `settings.json` that the defaults do not cover. Adopt copies one into the defaults, and Remove deletes it from that account.
