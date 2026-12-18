# Reviewing changes

OpenCode's built-in `/diff` shows the changes in the session's own directory. In a chief session that is the home repo, and the worktrees folder is gitignored there, so the changes in task worktrees never show up. The changes panel fills that gap without leaving the chief session.

## Open it

Run `/chief-diff` (alias `/chief-changes`), pick **Chief of staff changes** from the command palette, or press `ctrl+shift+d`. The panel opens full-screen.

## What it shows

- **Top bar:** the active scope and task filter as pills, and the session's file count with `+added −removed`.
- **Left:** every task in this session that has a worktree, grouped by repo, then task, then file. Each level shows `+added −removed`, and the heading shows the total for the session. A file marked `A` is new, `D` deleted and `M` modified.
- **Right:** the selected file's diff, with line numbers, your theme's added and removed backgrounds, and syntax highlighting for common languages (picked from the file extension).

The session's own directory is listed last as `session directory` (working tree only), and only when it has changes. Files git does not track yet are included. A task whose worktree cannot be read shows the reason on its own line, and the rest still load.

## Scope

| Scope     | Compares                                                                                                 | Default |
| --------- | -------------------------------------------------------------------------------------------------------- | ------- |
| `branch`  | The worktree against the commit the task started from (falls back to `origin/main` when none is stored). | Yes     |
| `working` | Uncommitted changes only.                                                                                |         |

Press `d` to switch. Done tasks are included by default; press `t` to hide them (their worktree is read if it still exists, otherwise the row says it is gone). Press `r` to reload and `q` to close. The keys are set under `keys.diff*` in [Configuration](../reference/configuration.md).

## Sidebar

When the sidebar is on, each task row also shows its `+N −M` count against its start commit. The counts refresh with the sidebar.

## Limits

- Read-only: no staging, editing or review marks.
- Closed tasks drop out, because closing a task removes its worktree. A done task whose worktree is gone shows as unavailable.
- Only tasks bound to the active chief session are listed.
