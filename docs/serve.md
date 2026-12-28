# Web UI

A local web UI that manages the projects under one root directory and the chats running in them.

```bash
claudex                                  # http://127.0.0.1:8080, projects under ~/.config/claudex/projects
claudex -root ~/code -listen 127.0.0.1:9000
claudex -config ~/claudex-work           # state, settings, presets, and projects under ~/claudex-work
```

`-config` names the directory holding ClaudeX's state, settings, presets, and images, and defaults to `~/.config/claudex`. Every `~/.config/claudex/` path in these docs is relative to it.

`-debug` logs at debug level. Logs go to stderr, as text on a terminal and as JSON otherwise.

`-trusted-proxies` lists the CIDRs whose `X-Forwarded-For` header names the client in the sign-in log, and defaults to `127.0.0.0/8,::1/128`.

## Sign-in

ClaudeX holds one account. While none exists, each start logs a setup token, and the first visit asks for it, a username, and a password of at least 12 characters.

- **Sessions** end after 24 hours without a request, and 7 days after signing in however much they are used. They survive a restart and an update.
- **Ending a session**, by signing out, changing the password, or expiry, closes that browser's terminal shell and live updates.
- **A password change** signs out every other browser.
- **Two-factor** is set up under Settings > General by scanning a QR code and entering one code. Removing it asks for the password.
- **Three wrong codes** at sign-in send the browser back to the password step.
- **Sign-in activity** under Settings > General lists the last 500 sign-in events since ClaudeX started.
- **A forgotten password** is reset by deleting `users.json` from the config directory and restarting ClaudeX, which logs a new setup token.

## Sessions

Every session is a chat: a `claude -p` stream-json process that ClaudeX hosts itself and shows on the project page. It starts in Bypass permissions unless the project has a saved permission mode. Sessions stop with ClaudeX and come back with `claude --continue` at its next start. Ctrl+C on ClaudeX exits at once when every session is idle. Otherwise it lists what is still running, and a second Ctrl+C stops those sessions and exits. `SIGTERM`, or ClaudeX running without a terminal, stops them without asking.

A project shows as active while its session runs, and a restart continues the conversation with `claude --continue`.

## Projects

Every folder under the root that does not start with a dot is a project. `state.json` keeps each project's launch settings from its first launch on.

The new-session dialog starts from an existing directory under the root, a new empty one, or a clone from `gh`. A new empty directory starts as a git repository on `main` unless its Initialize git switch is off. It picks Claude or Antigravity, the account, the model, effort, and permission mode, the MCP servers, and whether to continue the last conversation, then launches. Launching never touches the project's AI files.

A project's account is picked at launch. Picking another account later starts new conversations there, and old transcripts stay with the old account.

A project page browses and renders the project's files, takes new files and uploads, runs shell commands in the project directory, and copies the conversation as Markdown. A file that `git status` reports as deleted shows in the tree in red, with any missing parent folders, and does not open. PDFs and images open full screen, and CSV and TSV files show as a table with a Source view. The page also holds restart, stop, Apply presets, and Clean, which [presets.md](presets.md) covers. Apply presets shows only once Settings tracks a preset. Switching sessions from the header keeps the page's layout and reloads only the project's parts. Each project's expanded folders and chat scroll come back when its page opens again in the same tab.

## Chat

A project page centers on the chat, which shows replies, tool calls, subagents, background commands, and workflows as they happen. Approval cards answer tool permissions, questions, plans, and MCP prompts. The composer switches the model, effort, and permission mode, suggests slash commands, and Esc stops the turn. Pasted and dropped images reach the model inside the message, up to 32 MiB per message, and other files go in through the file tree's Upload button, up to 1 GiB per upload. A message sent mid-turn queues until the turn ends, and each queued message can be removed or sent at once. A pending approval in a project that is not on screen raises a toast and marks the Dashboard link. Settings covers each account's compliance with the defaults, the defaults themselves, and preset repositories. Its General tab opens on each Claude account's login state and 5-hour and weekly usage, and every Antigravity quota group. ClaudeX reads usage when the tab opens and reuses it for 5 minutes, and the refresh button reads it again. A login chip turns peach during the last week before that account's login ends.

The session rail's agent mark opens the session details: status, start time, last activity, the account, context use, and limits. Claude reports context by category, and Antigravity reports only the total.

## MCP servers

Settings > MCP lists the MCP servers ClaudeX manages. The new-session dialog picks which of them the project uses, starting from its last picks. The Connectors button on a project page changes the picks later, and turns claude.ai connectors on or off for a Claude project. Saving there restarts a running session and continues its conversation. Claude and Antigravity both get the picked servers, beside the project's own `.mcp.json`. When both name the same server, Antigravity gets ClaudeX's.

- **Local command:** the agent starts the command itself, so there is no sign-in.
- **Remote:** ClaudeX signs in, keeps the token, and forwards the agent's requests. The agent gets a ClaudeX address, `http://127.0.0.1:8080/mcp/<name>`, and a key that stops working when its session ends. It never sees the token.
- **API key:** a server that takes a key instead of a sign-in gets it from the Headers field.
- **Transports:** remote servers must speak streamable HTTP. The legacy `sse` transport is refused when adding one.
- **Storage:** servers and their tokens live in `~/.config/claudex/mcp-servers.json`. Each session's server list is in `~/.config/claudex/mcp-sessions/<project>.json`.

Sign in opens the service's page in a new tab, which returns to ClaudeX at `/mcp-callback`, on the address the page was opened at. That tab asks for the ClaudeX login first when its browser is signed out.

- **Refused address:** some services only accept a `localhost` return address. ClaudeX then asks you to paste the address the browser ends on. If the service shows the refusal on its own page, return to ClaudeX and pick Sign in by pasting the address from the server's menu.
- **No self-registration:** a service that does not let ClaudeX register itself needs an OAuth client you create there. Its ID and secret go under OAuth client.
- **Expiry:** ClaudeX refreshes tokens on its own. A server whose sign-in can no longer be refreshed shows Signed out, and the agent's requests to it fail with a message to sign in.
- **Sign out** deletes ClaudeX's copy of the token and does not revoke it at the service.

## Dictation

The mic beside Send, or ⌥+/ (Alt+/), starts dictating into the project's message box, and the same again stops it. Pauses do not end a recording. It stops at 2 hours.

- **Turning it on:** dictation is off until you turn it on in the header of Settings > Dictation, for every browser at once. While it is off, the mic and the shortcut are gone. Turning it off keeps the downloaded models, the dictionary, and the history.
- **Setup:** Settings > Dictation downloads the speech engine, transcribe.cpp `v0.6.0`, and a model into `~/.config/claudex/speech/`. The presets are Parakeet Ultra, Qwen3-ASR 1.7B, and Whisper Large v3 Turbo, and Add model takes a Hugging Face link to any GGUF file transcribe.cpp supports. Adding an added model's file again at another revision replaces that model, which cannot be used until the new download finishes. Picking a downloaded model switches to it, and a model you download is used once it is ready. The engine has builds for macOS and for Linux on x86_64 and arm64. Until a model is ready, the mic opens that tab.
- **Transcribing:** ClaudeX cuts the audio at a pause after about a minute of speech and transcribes each piece in a child process while you talk. The model leaves memory after 10 idle minutes.
- **Short recordings:** one under 15 seconds skips cleanup, so the model's own text lands as soon as you stop.
- **Cleanup:** each piece of a longer recording goes to the project's own agent, Haiku for a Claude project and Helium for an Antigravity one, billed to the project's account. It fixes misheard words and punctuation and never acts on the text. It gets the dictionary and the last sentences of the piece before. It runs in `~/.config/claudex/speech/cleanup/`, and Antigravity keeps those chats there.
- **Failed cleanup:** a piece whose cleanup fails, or comes back much shorter, keeps its raw text, and the bar above the message box says how many pieces were not cleaned up.
- **Landing:** the text lands at the cursor in the project where the recording started, even after switching projects, and is never sent by itself. Undo takes it back out, and Raw transcript shows what the model heard.
- **Dictionary:** one list for every project. A word can carry a note, such as how it is misheard, which only cleanup reads. Models that accept a dictionary get the words too, and the tab says which ones do. Selecting text in the message box offers Add to dictionary, which also fixes the selection. Import from Wispr Flow reads the dictionary in Wispr Flow's database on a Mac.
- **History:** Settings > Dictation lists past dictations from every project, newest first, with their word count and length. Each month is a file in `~/.config/claudex/dictations/`, holding the date, the text, and what the model heard when cleanup changed it. The page shows the latest two files, and the older ones stay on disk. Audio is never saved, and neither is a cancelled or failed dictation.
- **One at a time:** a second dictation, from any tab or device, is refused while one runs.
- **Dropped connection:** the browser keeps the audio and sends it again once the connection comes back, within a minute.

## Prompts and Playbooks

The Prompts and Playbooks button beside the schedule button, or ⌥+L (Alt+L) on a project page, lists what you saved, most used first, beside a preview of the highlighted one. The list filters by kind. Search matches a title, then the content.

- **Prompt:** picking one puts its text at the composer's caret, with a space where it would touch a word.
- **Playbook:** a list of prompts. Picking one sends its first prompt, and each later prompt when the turn before it ends and its subagents and workflows are done. Picked mid-turn, it starts when that turn ends.
- **Managing:** the plus button adds one, and each row's menu has Edit and Delete.
- **Storage:** both live in `~/.config/claudex/snippets.json`, shared by every project and every device.

ClaudeX sends a playbook itself, so closing the browser does not stop it. Its progress shows above the composer in every tab.

- **Waiting for subagents:** a turn can end while its background subagents or workflows still run. The next prompt waits until the last one has finished and the turn that takes its report has ended. The row shows how many it waits for, and Send now skips the wait. Background commands are not waited for, since a dev server never ends. Timed messages, Repeat tasks, and auto-compaction wait the same way.
- **Pausing:** a playbook pauses when you stop its turn, when a turn or a compaction fails, at a usage limit, and at a restart. The step it was on is marked as not finished.
- **Resuming:** Resume asks the agent to finish that step, quoting the messages you sent it, then sends the next one. Skip to next step leaves it as it is.
- **Plans:** an Antigravity turn that ends with a plan to approve pauses the playbook too. Its step counts as finished, so Resume sends the next one.
- **Other messages:** a message typed while a playbook runs waits until it ends. A timed message that comes due sends between two prompts.
- **Several at once:** a second playbook waits for the first to finish. A timed one goes ahead of a paused one. Removing a paused playbook leaves the next one paused.

## Scheduling

The schedule button between the context ring and Send opens a form prefilled with the composer's text. It schedules a typed prompt, a saved prompt, or a playbook, either once or as one of two repeating tasks. ClaudeX sends all of them with no browser open, and they live in `state.json` with their project. A saved prompt or playbook is copied when you schedule it, so later edits do not change the schedule.

Once sends in 15 minutes, 1 hour, or 3 hours, or at a picked date and time.

- **Waiting:** the message waits above the composer with a countdown, Send now, and Remove, in every tab. The composer stays usable.
- **During a turn:** a message that comes due mid-turn sends when the turn and its subagents end, ahead of a repeating task's next run. Send now does not wait for the subagents.
- **Missed:** a message that came due while ClaudeX or the session was stopped comes back marked overdue and waits for Send now or Remove.
- **Text only:** scheduling is unavailable while images are attached.

A repeating task sends the same prompt or playbook again and again. One run is the whole playbook. Each run shows in the chat.

- **Repeat:** sends, then waits the set number of minutes after the run and its subagents end. 0 minutes starts the next run right away. It suits work whose length varies, since the wait leaves room for usage limits.
- **Every N hours:** sends at once, then on the hour every 1 to 168 hours, counted from the hour it was created. A run is skipped when ClaudeX is down, or when a turn, its subagents, or a playbook is still going. The next one sends on time.
- **Run cap:** either kind ends after that many runs. 0 means no cap. Repeat starts at 20 and Every N hours at 0.
- **Failed runs:** when a step fails or you stop its turn, the rest of that run is dropped. The next run starts at the first step. With 0 minutes, the next run waits one minute after a failed one.
- **Timing:** ClaudeX checks for due tasks once a minute, so a send lands up to a minute after its time.
- **Context:** the form says where the project compacts, and warns when both ClaudeX's auto-compaction and the agent's own are off. A long task can then fill the context, which ends the task.
- **Beside a playbook:** a Repeat run waits for a playbook that is sending, and an Every N hours run is skipped. A paused playbook holds back neither.
- **Composer:** stays locked while a task runs and shows what it sends, its cadence, run count, and next send in place of the text box. Stop scheduled task sits beside the permission mode.
- **Dashboard:** a session running a task leaves the header's session list and shows under Schedules on the Dashboard, with its cadence and next run.
- **Interrupting:** Stop on a turn ends only that run, and the task sends again at its next one.
- **Restarts:** a task survives a session restart and a ClaudeX restart. A Repeat task sends again one interval after the session is back, and an Every N hours task at its next hour.
- **Ending:** a task ends at its run cap, on Stop scheduled task, and when a turn ends because the context is full or a send fails. An Antigravity task also ends when its quota runs out and when one prompt is larger than the model's context window. The chat says why it ended.

## Auto-compaction

Two things can compact a chat: the agent itself, and ClaudeX.

The agent's own compaction is a safety net at 90%, on by default. It runs in the middle of a turn, and the turn carries on. Subagents compact themselves the same way.

- **Claude:** the ClaudeX defaults set `autoCompactEnabled` to `true` and `env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE` to `90`. Keep the two together, since without the percentage Claude also works with a smaller context window.
- **Saved defaults:** defaults you have already saved keep their old values. Click Use ClaudeX defaults in Settings > Config, or change both settings there. Then apply them and restart the session.
- **Antigravity:** sessions get `AGY_CLI_AUTO_COMPACT_OVERRIDE=90%`.

ClaudeX's compaction is off by default. The Auto-compaction button on a project page turns it on, and lets you pick the limits and what is sent. Its settings are saved per project and kept while it is off. It needs no open browser.

One slider sets two limits. The lower one starts at 10%, and the upper one sits 5 to 40 points above it, up to 85%. They start at 60% and 70%.

- **Below the lower limit:** nothing happens.
- **Between the two:** nothing is interrupted. ClaudeX compacts once the turn and its subagents have finished.
- **From the upper limit:** ClaudeX lets the current tool call finish, then stops the turn and every subagent. It compacts, then asks the agent to continue the stopped work, quoting the messages you sent it since your last request was answered. ClaudeX's own prompts are left out of the quote. A subagent Claude is waiting on counts as the current tool call, so it finishes too.
- **Stopped subagents:** they start over if their result is still needed. A wider gap between the limits makes this rarer.
- **What it sends:** a command, `/compact` unless you edit it, or a saved prompt or playbook. You can add your own instructions after the command, such as `/compact keep the decisions`. A deleted prompt or playbook falls back to `/compact`.
- **Order:** it runs before queued messages, timed messages, the next step of a playbook, and the next scheduled run.
- **Skipped:** a turn that you stopped, that failed, or that left an approval waiting does not start one. The next turn that ends cleanly does.
- **Failed:** a compaction that fails, that you stop, or that a restart cuts off is dropped. A playbook it interrupted pauses. Otherwise the chat says that the stopped work has not continued, except after a restart.
- **Still full:** when compacting leaves the context at or above the lower limit, the chat says so. ClaudeX does not try again until the context has dropped below the limit and filled back up. The agent's own compaction still covers it.
- **Large results:** ClaudeX reads the size from the agent's own messages. One very large tool result can still jump past the upper limit before the turn stops.

## Terminal

The Terminal page runs one login shell, `$SHELL -l`, in the home directory and shows it with xterm.js. Opening the page starts no shell until Start is pressed. Moving to another page keeps the shell running. A dropped connection ends it, and so does an hour spent on other pages. Start and Stop float at the terminal's top right and fade while a session runs.

Settings > Machine shows the installed `claude` and `agy` versions, the projects root, and a table of the listening TCP ports with their processes. ClaudeX reads them when Settings opens, and the refresh button reads them again.

Settings > General shows the ClaudeX version and checks GitHub for a newer release each time Settings opens. An Update button appears when a newer release exists. Update downloads the release binary for this platform, checks it against the release's SHA-256 digest, and replaces the running binary in place. ClaudeX then restarts in the same process, terminal, and arguments, and running sessions respawn with `--continue`, cutting off any turn in progress. The page offers Reload once the new version answers. A local `go build` reports `dev-build` and is never offered an update. A binary in a folder ClaudeX cannot write to, such as `/usr/local/bin` after `sudo mv`, is not offered one either.

## Antigravity

The new-session dialog picks Claude or Antigravity for a project, and a directory runs one session of either kind at a time. An Antigravity session runs `agy acp --disable-telemetry`, and its chat, approval cards, and composer work as they do for Claude.

- **Requirements:** `agy` 1.5.19 or newer on the `PATH`, signed in by running `agy` once in a terminal.
- **Environment:** every `agy` run, including the `agy models` call behind the model list, gets `AGY_CLI_DISABLE_AUTO_UPDATE=true`. Sessions also get `AGY_CLI_AUTO_COMPACT_OVERRIDE=90%`.
- **Settings:** the model, effort, and permission mode apply after the session starts, because `agy acp` takes them only over the protocol. A stored model `agy` no longer offers falls back to its default.
- **Bypass:** Bypass is the `--dangerously-skip-permissions` launch flag, so switching into or out of it restarts the session and continues the conversation. Plan mode works with or without it.
- **Continue:** picks the newest `agy` conversation whose directory is the project, including ones started in a terminal.
- **History:** a stopped Antigravity project shows no chat until Continue replays the conversation.
- **`/clear`:** a message that is exactly `/clear` closes the conversation and starts a new one in the same process.
- **Plans:** a plan `agy` writes in Plan mode becomes the plan card. Approving it returns to the previous mode and tells `agy` to proceed.
- **MCP servers:** the project's `.mcp.json` servers and the ones picked for it go to `agy` with each session, and `agy` reads no other project MCP file.
- **MCP transports:** `agy` takes stdio and `http` servers, so ClaudeX leaves out any other `.mcp.json` entry, including the legacy `sse`.
- **Images:** pasted and dropped images go inline.
- **Usage limits:** the session rail shows the Gemini 5-hour and weekly limits from `agy usage --json`. ClaudeX reads them when a session starts and after a turn ends, at most once every 10 minutes. A turn that ends on a refusal or a `QUOTA_EXHAUSTED` error marks the quota exhausted at once.
- **Not available:** Claude accounts, claude.ai connectors, and stopping background tasks.
- **Logs:** each session logs to `~/.config/claudex/agy-logs/<project>.log`, and the error lines from its tail show when `agy` exits.
- **Settings page:** Antigravity in the Config tab checks `~/.gemini/antigravity-cli/settings.json` against its own defaults and applies them. They start as `allowNonWorkspaceAccess: true`, are edited there, and live in `~/.config/claudex/agy-defaults.json`. The tab also lists the global skills, agents, rules, and MCP servers under `~/.gemini`, and Clear removes the checked groups. `agy`'s built-in skills stay.

## Defaults editor

Settings > Config lists each Claude account and Antigravity. Picking one shows its drift from the defaults, Apply defaults, and the defaults editor. Every Claude account shares one set of defaults.

ClaudeX ships its own defaults and saves yours the first time you change or apply them. A later version's new defaults do not reach a saved set. Use ClaudeX defaults lists every key where yours differ, and replaces your set with the shipped one after you confirm. It changes no account until you click Apply defaults.

The editor shows the active keys grouped by section, each with an inline control. A list of strings shows as chips, each with a remove button, beside a field that adds one on Enter. Add key searches the agent's published settings schema and also takes keys the schema does not list yet, environment variables included. Claude Code's schema (https://json.schemastore.org/claude-code-settings.json) is cached at `~/.config/claudex/settings-schema.json`, and Antigravity's (https://antigravity.google/schemas/v1/settings.json) at `~/.config/claudex/agy-settings-schema.json`. Refresh upstream schema fetches the selected agent's again. Each Claude account lists the keys in its `settings.json` that the defaults do not cover. Adopt copies one into the defaults, and Remove deletes it from that account.
