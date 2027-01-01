# Settings defaults

Settings > Config keeps one set of agent settings in step across accounts. It lists each Claude account and Antigravity. Every Claude account shares one set of defaults, and Antigravity has its own.

Picking an account shows where its settings differ from the defaults, the Apply defaults button, and the editor.

- **Your set:** ClaudeX ships its own defaults and saves yours the first time you change or apply them. A later version's new defaults do not reach a saved set.
- **Use ClaudeX defaults** lists every key where yours differ, and replaces your set with the shipped one after you confirm.
- **Apply defaults** writes your set to the account. Changing the set touches no account until then.
- **Old chats:** the shipped Claude defaults set `cleanupPeriodDays` to `180`, so Claude Code keeps chats for 180 days instead of its own 30.
- **Progress notes:** Claude Code reminds Claude to post a short update after five steps without text. The shipped Claude defaults turn that off with `env.CLAUDE_CODE_SILENT_TURN_REMINDER_TURNS` and `env.CLAUDE_CODE_SILENT_TURN_REMINDER_SECONDS`. Reset both to get the updates back.

## The editor

The editor shows the active keys grouped by section, each with an inline control. A list of strings shows as chips, beside a field that adds one on Enter.

- **Add key** searches the agent's published settings schema. It also takes keys the schema does not list yet, environment variables included.
- **Keys outside the defaults:** each Claude account lists the keys in its `settings.json` that the defaults do not cover. Adopt copies one into the defaults, and Remove deletes it from that account.
- **Refresh upstream schema** fetches the selected agent's schema again.

| | Defaults | Schema | Cached at |
|---|---|---|---|
| Claude | `~/.config/claudex/defaults.json` | https://json.schemastore.org/claude-code-settings.json | `~/.config/claudex/settings-schema.json` |
| Antigravity | `~/.config/claudex/agy-defaults.json` | https://antigravity.google/schemas/v1/settings.json | `~/.config/claudex/agy-settings-schema.json` |

## Antigravity

Antigravity's defaults are checked against `~/.gemini/antigravity-cli/settings.json`, and start as `allowNonWorkspaceAccess: true`. The tab also lists the global skills, agents, rules, and MCP servers under `~/.gemini`. Clear removes the checked groups, and `agy`'s built-in skills stay.
