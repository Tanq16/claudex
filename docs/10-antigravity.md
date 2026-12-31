# Antigravity

An Antigravity session runs `agy acp --disable-telemetry`. Its chat, approval cards, composer, schedules, and dictation work as they do for Claude, and this guide covers the differences.

It needs `agy` 1.5.19 or newer on the `PATH`, signed in by running `agy` once in a terminal.

## Sessions

- **Continue** picks the newest `agy` conversation whose directory is the project, including ones started in a terminal.
- **After a stop:** the project shows no chat until Continue replays the conversation.
- **Model, effort, and permission mode** apply after the session starts, because `agy acp` takes them only over the protocol. A saved model that `agy` no longer offers falls back to its default.
- **Bypass** is the `--dangerously-skip-permissions` launch flag, so switching into or out of it restarts the session and continues the conversation. Plan mode works with or without it.
- **Plans:** a plan `agy` writes in Plan mode becomes the plan card. Approving it returns to the previous mode and tells `agy` to proceed.
- **`/clear`:** a message that is exactly `/clear` closes the conversation and starts a new one in the same process.
- **Not available:** Claude accounts, claude.ai connectors, and stopping background tasks.

## MCP servers

`agy` gets the project's `.mcp.json` servers and the ones picked for it with each session, and reads no other project MCP file. It takes stdio and `http` servers, so ClaudeX leaves out any other `.mcp.json` entry, including the legacy `sse`.

## Usage limits

The session rail shows the Gemini 5-hour and weekly limits from `agy usage --json`. ClaudeX reads them when a session starts and after a turn ends, at most once every 10 minutes. A turn that ends on a refusal or a `QUOTA_EXHAUSTED` error marks the quota exhausted at once.

## Environment and logs

- **Every `agy` run** gets `AGY_CLI_DISABLE_AUTO_UPDATE=true`, including the `agy models` call behind the model list. Sessions also get `AGY_CLI_AUTO_COMPACT_OVERRIDE=90%`.
- **Logs** are in `~/.config/claudex/agy-logs/`, one file per project. The error lines from the end of that file show when `agy` exits.
