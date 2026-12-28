# Presets

A preset is a folder in a git repository holding skills, an `AGENTS.partial.md`, or both. The skills can sit in a `skills` folder or directly in the linked folder, so other people's skills can be tracked as they are. ClaudeX ships none. A project gets presets only through Apply presets on its project page, and a project that never applies any keeps whatever its folder already has.

## Layout

```
go-strict/
├── AGENTS.partial.md    optional, rules for the project's AGENTS.md and CLAUDE.md
└── skills/              optional, one directory per skill
    └── go-errors/
        └── SKILL.md
```

Every `skills/<name>/` holding a `SKILL.md` ships. When there are none, every `<name>/` directly in the folder that holds a `SKILL.md` ships instead, whatever the folder is called. ClaudeX copies nothing else from the folder.

## Adding presets

Add in Settings > Presets opens a dialog that takes the folder's path. It looks in the repository, lists the skills it found, says whether there is an `AGENTS.partial.md`, and then offers Track.

| Form | Example |
|---|---|
| GitHub path | `owner/repo/path/to/folder` |
| GitHub link | `https://github.com/owner/repo/tree/main/path/to/folder` |
| Any git URL ending in `.git`, with an optional path after it | `git@example.com:owner/repo.git/path/to/folder` |

- **Path:** it may name the folder or the `skills` folder inside it, and both track the same preset. Without a path, ClaudeX looks at the repository root.
- **Branch:** a GitHub link tracks the branch it names. Every other form tracks the default branch.
- **Name:** a preset is listed as `<owner>-<repo>/<folder>`, or `<owner>-<repo>/<repo>` for the repository root. Names are lowercased, with each run of other characters turned into one hyphen. A second folder that would get a name already in the list is refused.
- **Copy:** it lands in `~/.config/claudex/remote-presets/<owner>-<repo>/<folder>/`, and Apply presets always uses that copy. Scripts keep their execute permission.
- **Updates:** nothing pulls on its own. Update on a row, Update pinned, and Update all replace the copies with what the repository holds now.
- **Pinning:** pinned presets are listed first, in Settings and in the Apply presets dialog.
- **Removal:** Remove deletes the local copy. Projects keep the files already applied.
- **Access:** looking and pulling run `git clone`, so a private repository works with the git credentials already on the machine.
- **Symbolic links:** pulling drops every symbolic link in the repository before copying, so a preset keeps real files only. A path that runs through a symbolic link does not resolve.

## Applying presets

Apply presets on a project page opens a dialog. Nothing is ticked, because nothing records what a project applied. The number beside a picked preset is its place in the order.

The dialog lists which paths apply writes already exist and whether the ClaudeX block is in `.git/info/exclude`. When any path exists, it offers a choice:

- **Discard**, the default, deletes them, then replaces them.
- **Preserve** zips the existing paths into `.agents/old-ai-files-<time>.zip`, then replaces them.

Neither follows a symlink out of the project: Preserve stores a symlink in the zip as a link, and Discard removes it as a link. A running chat loads the new files after a restart, which the dialog offers once the apply succeeds.

Apply writes:

- **`AGENTS.md` and `CLAUDE.md`:** two real files with the same content, the selected presets' `AGENTS.partial.md` joined in the order picked.
- **`.agents/skills/` and `.claude/skills/`:** two real copies, rebuilt from every skill in the selected presets.
- **`.git/info/exclude`:** the ClaudeX block, which hides all of the above and the rest of `.agents/` from `git status`. A folder outside a git repository has no exclude file.

`.mcp.json`, `.agents/session-resume/`, and earlier old-files zips stay untouched. A re-apply is the update: it lists ClaudeX's own earlier files as existing, and Discard replaces them.

### Duplicate skills

The first picked preset keeps a skill's folder name. A later picked preset's skill with the same folder name is written as `<skill>-<preset>` in both skills folders, and the `name:` in that copy's `SKILL.md` frontmatter is rewritten to match. Claude Code and Antigravity then both list both skills. The success message names every renamed skill.

### What stops an apply

Each of these stops the apply before anything is written, and the message names what to fix:

- A renamed skill folder is already taken or runs past 64 characters.
- `.agents` or `.claude` in the project is a symlink or a file.

## Clean

Clean deletes exactly what apply writes plus the ClaudeX block in `.git/info/exclude`. `.agents/` and `.claude/` go only when left empty, so the resume file and old-files zips stay, and they show in `git status` once the block is gone.

The Clean button shows only when `AGENTS.md`, `CLAUDE.md`, `.agents/skills/`, and `.claude/skills/` all exist and, in a git repository, the ClaudeX block is present.

## Another repository's agent files

`.git/info/exclude` only hides untracked files. A `GEMINI.md` or a `.cursor/rules/` that the repository itself tracks stays in your working tree. Sparse-checkout removes them, on a fresh clone or one you already have:

```bash
git sparse-checkout set --no-cone '/*' '!/GEMINI.md' '!/.cursor/' '!/.github/copilot-instructions.md'
```

`git pull` still updates everything else, and `git status` stays clean. `git sparse-checkout disable` puts the files back.

- **Deprecated mode:** git deprecates `--no-cone`, but no other mode can exclude a single file.
- **`--skip-worktree`:** `git update-index --skip-worktree` is not a substitute, because it does not survive a pull that touches the file.
- **Tracked `AGENTS.md`:** a repository that tracks a path ClaudeX also writes shows it as modified after presets are applied. Sparse-checkout cannot prevent that.
