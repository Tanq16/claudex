# Presets

A preset is a directory of skills, `AGENTS.md` rules, and MCP servers, kept in a git repository. claudex ships none. A project gets presets only through Apply presets on its project page, and a project that never applies any keeps whatever its folder already has.

## Layout

```
go-strict/
├── preset.yaml          required
├── AGENTS.partial.md    optional, rules for the project's AGENTS.md and CLAUDE.md
├── skills/              optional, one directory per skill
│   └── go-errors/
│       └── SKILL.md
└── mcp.json             optional, MCP servers
```

## preset.yaml

| Key | Default | Description |
|-----|---------|-------------|
| `name` | the directory name | The preset's name. A pulled preset installs under this name. |
| `description` | empty | One line shown in the Apply presets dialog and in Settings. |

Every `skills/<name>/` holding a `SKILL.md` ships, and claudex ignores any other key, including `skills`. A preset's `name` takes lowercase letters, digits, and single hyphens, up to 64 characters.

## Adding presets

Settings, Presets, Track takes `owner/repo` or a git URL, with an optional preset path. The copy lands in `~/.config/claudex/remote-presets/<owner>-<repo>/<name>/` and is listed as `<owner>-<repo>/<name>`. The `<owner>-<repo>` slug is both names lowercased, with each run of other characters turned into one hyphen.

- **One preset per Track:** without a path, the repository root must hold the `preset.yaml`. Otherwise the path names the preset's directory, relative to the repository root. A repository holding several presets takes one Track for each.
- **Updates:** Update now is the only step that pulls. It replaces only that preset's copy, and a preset renamed upstream replaces its old copy under the new name. Apply presets always uses the copy already under `remote-presets/`.
- **Removal:** Remove deletes the local copy. Projects keep the files already applied.
- **Access:** pulling runs `git clone`, so a private repository works with the git credentials already on the machine.
- **Symbolic links:** pulling drops every symbolic link in the repository before copying, so a preset keeps real files only. A preset path that runs through a symbolic link does not resolve.

## Variables

Settings, Variables holds named values in `~/.config/claudex/variables.json`, a file only you can read. A preset's `mcp.json` uses one as `${NAME}`, and apply fills it into the written `.mcp.json`.

- **Names:** letters, digits, and underscores, not starting with a digit.
- **Filling:** values go into parsed JSON strings, so a value holding quotes or backslashes still writes valid JSON. Any other form, such as `${NAME:-default}`, is left as written.
- **Missing:** a placeholder with no variable stops the apply and names the variable.
- **Changes:** a new value reaches a project on its next apply. The written `.mcp.json` holds the real value and stays out of git through the exclude block.

## Applying presets

Apply presets on a project page opens a dialog. Nothing is ticked, because nothing records what a project applied. The number beside a picked preset is its place in the order.

The dialog lists which paths apply writes already exist and whether the claudex block is in `.git/info/exclude`. When any path exists, it offers a choice:

- **Discard**, the default, deletes them, then replaces them.
- **Preserve** zips the existing paths into `.agents/old-ai-files-<time>.zip`, then replaces them.

Neither follows a symlink out of the project: Preserve stores a symlink in the zip as a link, and Discard removes it as a link. A running chat loads the new files after a restart, which the dialog offers once the apply succeeds.

Apply writes:

- **`AGENTS.md` and `CLAUDE.md`:** two real files with the same content, the selected presets' `AGENTS.partial.md` joined in the order picked.
- **`.agents/skills/` and `.claude/skills/`:** two real copies, rebuilt from every skill in the selected presets.
- **`.mcp.json`:** the selected presets' `mcp.json` servers with variables filled in, or an empty `mcpServers` object when none ship any.
- **`.git/info/exclude`:** the claudex block, which hides all of the above and the rest of `.agents/` from `git status`. A folder outside a git repository has no exclude file.

`.agents/session-resume/` and earlier old-files zips stay untouched. A re-apply is the update: it lists claudex's own earlier files as existing, and Discard replaces them.

### Duplicate skills

The first picked preset keeps a skill's folder name. A later picked preset's skill with the same folder name is written as `<skill>-<preset>` in both skills folders, and the `name:` in that copy's `SKILL.md` frontmatter is rewritten to match. Claude Code and Antigravity then both list both skills. The success message names every renamed skill.

### What stops an apply

Each of these stops the apply before anything is written, and the message names what to fix:

- Two picked presets define an MCP server with the same name.
- A `${NAME}` placeholder has no variable.
- A renamed skill folder is already taken or runs past 64 characters.
- `.agents` or `.claude` in the project is a symlink or a file.

## Clean

Clean deletes exactly what apply writes plus the claudex block in `.git/info/exclude`. `.agents/` and `.claude/` go only when left empty, so the resume file and old-files zips stay, and they show in `git status` once the block is gone.

The Clean button shows only when `AGENTS.md`, `CLAUDE.md`, `.agents/skills/`, `.claude/skills/`, and `.mcp.json` all exist and, in a git repository, the claudex block is present.
