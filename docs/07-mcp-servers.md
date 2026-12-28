# MCP servers

Settings > MCP lists the MCP servers ClaudeX manages. The new-session dialog picks which of them a project uses, starting from its last picks.

- **Changing the picks:** the Connectors button on a project page changes them later, and turns claude.ai connectors on or off for a Claude project. Saving there restarts a running session and continues its conversation.
- **The project's own `.mcp.json`:** Claude and Antigravity both get the picked servers beside it. When both name the same server, Antigravity gets ClaudeX's.

## Kinds of server

- **Local command:** the agent starts the command itself, so there is no sign-in.
- **Remote:** ClaudeX signs in, keeps the token, and forwards the agent's requests. The agent gets a ClaudeX address, `http://127.0.0.1:8080/mcp/<name>`, and a key that stops working when its session ends. It never sees the token.
- **API key:** a server that takes a key instead of a sign-in gets it from the Headers field.
- **Transports:** remote servers must speak streamable HTTP. The legacy `sse` transport is refused when adding one.

## Signing in

Sign in opens the service's page in a new tab, which returns to ClaudeX at `/mcp-callback`, on the address the page was opened at. That tab asks for the ClaudeX login first when its browser is signed out.

- **Refused address:** some services only accept a `localhost` return address. ClaudeX then asks you to paste the address the browser ends on. If the service shows the refusal on its own page, return to ClaudeX and pick Sign in by pasting the address from the server's menu.
- **No self-registration:** a service that does not let ClaudeX register itself needs an OAuth client you create there. Its ID and secret go under OAuth client.
- **Expiry:** ClaudeX refreshes tokens on its own. A server whose sign-in can no longer be refreshed shows Signed out, and the agent's requests to it fail with a message to sign in.
- **Sign out** deletes ClaudeX's copy of the token and does not revoke it at the service.

## Storage

Servers and their tokens live unencrypted in `~/.config/claudex/mcp-servers.json`, readable only by your user. Each session's server list is in `~/.config/claudex/mcp-sessions/<project>.json`.
