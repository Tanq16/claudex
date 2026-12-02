# Presets

A preset is a directory of skills, `AGENTS.md` rules, and MCP servers that claudex applies to a project. claudex ships none, so every preset is one you write or track. The new-session dialog and a project's Presets panel list every preset claudex finds.

## Layout

```
go-strict/
├── preset.yaml          required
├── AGENTS.partial.md    optional, rules for the project's AGENTS.md
├── skills/              optional, one directory per skill
│   └── go-errors/
│       └── SKILL.md
└── mcp.json             optional, MCP servers
```

## preset.yaml

| Key | Default | Description |
|-----|---------|-------------|
| `name` | the directory name | The preset's name. A preset pulled from a repository installs under this name. |
| `description` | empty | One line shown beside the name in the dialog and in Settings. |
| `skills` | every directory under `skills/` holding a `SKILL.md` | The skills to copy. A listed skill with no `skills/<skill>/SKILL.md` makes the preset invalid. |

A preset's directory name, and the `name` of a pulled preset, take lowercase letters, digits, and single hyphens, up to 64 characters.

## Where claudex finds presets

| Source | Location | Listed as |
|--------|----------|-----------|
| Local | `~/.config/claudex/presets/<name>/` | `<name>` |
| Tracked repository | `~/.config/claudex/remote-presets/<owner>-<repo>/<name>/` | `<owner>-<repo>/<name>` |

- **A local preset** is any directory under `~/.config/claudex/presets/` holding a `preset.yaml`.
- **A tracked repository** is added under Settings, Presets, as `owner/repo` or a git URL, with an optional preset path. The `<owner>-<repo>` slug is both names lowercased, with each run of other characters turned into one hyphen.

How a repository's presets are found:

- **Without a path:** the repository root is the preset when it holds a `preset.yaml`. Otherwise every directory one level under the root that holds one is a preset. Each pull replaces the whole slug directory, so a preset deleted upstream disappears.
- **With a path:** only the preset at that path, relative to the repository root, is pulled and replaced.
- **Updates:** claudex pulls a tracked repository again before every apply that uses one of its presets, and applies the copy it already has when that pull fails. Update now pulls on demand.
- **Access:** pulling runs `git clone`, so a private repository works with the git credentials already on the machine.

## What applying does

- **Layout:** every apply links `CLAUDE.md` to `AGENTS.md` and `.claude/skills` to `.agents/skills`.
- **Skills:** each skill is copied into the project at `.agents/skills/<skill>`, with a `.claudex` file naming its preset. Applying again replaces the copy, so an edit to a preset reaches a project on that project's next apply.
- **Older files:** a path the layout needs that holds something claudex did not write is an older file. Examples are a hand-written `CLAUDE.md` and a skill directory with no `.claudex` file under a name a selected preset ships. Launching or applying lists the older files and replaces them once you confirm.
- **Untracked directories:** launching or tracking a directory claudex does not track yet replaces its whole AI layout, which is `AGENTS.md`, `CLAUDE.md`, `.agents/`, `.claude/`, and `.mcp.json`. A layout claudex wrote is kept. A clone from `gh` has it replaced without asking.
- **Resume file:** a replacement that would delete `.agents/session-resume/resume.md` stashes it first. It comes back after the presets apply when the launch keeps it, and otherwise the project page offers Restore. A clone keeps it.
- **Rules:** `AGENTS.partial.md` becomes its own section of the project's `AGENTS.md`, between `<!-- claudex:preset:<listed name> -->` and `<!-- /claudex:preset -->`. Applying again replaces the section in place.
- **MCP servers:** `mcp.json` uses the `.mcp.json` shape, `{"mcpServers": {...}}`. Its servers merge into the project's `.mcp.json`, and a server with the same name replaces the one already there.
- **Removal:** unchecking a preset deletes its section and its skill copies. It also deletes each of its MCP servers whose entry still matches the preset's. Unchecking every preset leaves the layout in place.
- **Cleanup:** every apply removes copies of skills their preset no longer lists. A skill symlink from an older claudex is replaced by a copy, or removed once its target is gone.

In a git repository, `AGENTS.md`, `CLAUDE.md`, `.agents/`, `.claude/skills`, and `.mcp.json` go into `.git/info/exclude`, so none of them shows in `git status`.
