---
title: "Changelog"
description: "Breaking changes and additions from 0.6.0 to 0.8.0."
keywords: ["changelog", "release notes", "breaking", "migration"]
---

## 0.8.0 (in progress)

Not released until the integration branch lands.

### Added

- `task_verify` reuses a recorded pass while the worktree (HEAD, staged, unstaged and untracked changes) and the Done when commands are unchanged, and leaves the task record alone. A new `fresh: true` input forces a re-run. `task_pr` refuses a pass recorded before the worktree last changed (unless `force`).
- `task_review_skip` tool: the chief can mark a low-risk task review-exempt with a recorded one-line reason (or clear it with `clear: true`). A skipped task closes and opens a pull request without `[review/standards]` or `[review/spec]`; `task_verify` still applies. The reason shows in `task_status`, the board, `/chief explain` and the task view. The `tasks` table gains `review_skipped` and `review_skipped_at`, added to existing databases on open.
- `area_find` tool (`features.areas`): free-text search over area names, summaries, keywords, and repo names, purpose, notes and `deployedBy`. Words are ranked by match count, a repo name also finds repos whose `deployedBy` names it, and no match returns the area names as a hint.
- `areas_audit` tool and `/chief-audit` command: a read-only audit of the area files that reports problems (severity, area, repo, suggested fix) and a proposed edit per affected area file. It checks structure, repos on disk, clone URL and branch, stale notes (git dates, 90 days), coverage, size, single-repo prose and `checks` commands. It never writes an area file. The chief prompt offers its findings as a retro candidate at close.
- Area files accept area-level `keywords` and `environments` and repo-level `deployedBy`, `checks`, `setup` and `release` (single-line strings), shown by `repo_index` and exported on the area and repo types. An unknown key now yields a warning naming the file and key instead of invalidating the file, and a list or block value for a new key is reported as invalid and ignored.
- The `/chief-init` areas block in `AGENTS.md` lists each area's repo names and `keywords` (when present), and adds a `Deployed by:` list of repos with `deployedBy`.
- `task_open` takes an optional `repo`; when `doneWhen` is omitted and that repo's area entry has `checks`, the checks become the Done when. `task_worktree` fills a blank or non-runnable Done when from the bound repo's checks. An explicit `doneWhen` is never replaced, and without either `task_open` still refuses. `ticket_draft` still requires `doneWhen`.
- The `Area context:` block also lists `checks`, `setup`, `deployedBy` and `release` when set.
- Delegations for a task bound to a repo that an area file lists carry an `Area context:` block with the area name, file, and the repo's `purpose` and `notes`. Missing values are omitted.

### Breaking

- Session identity is slug-only. Each chat has one current-session pointer (`session_pointers` table). `session_start` with a slug, or `resume`, moves it, so a chat can switch between open sessions; it is no longer refused when the chat is on another session or the slug differs. Chat ids are no longer stored as session lookup keys: they resolve only through the pointer, and chat ids stored on existing sessions migrate to pointers on load (the last-updated open session wins).

- Task, worktree and session state lives in typed tables in `chief.sqlite` (`tasks`, `worktrees`, `sessions`). The change is additive and there is no importer. Old task markdown and session front matter are ignored, so a task or session with no row does not exist. Finish or close open work first.
- Every task belongs to a session. `task_open` starts one from the task title when the calling chat has none, and refuses when there is no chat or session id. The `sessions/_unbound` folder is gone, and a task row cannot be created without a `session_key`. `task_worktree` and delegations to implement, review or escalate refuse a task that was never opened.
- State comes only from tool calls (`task_submit`, `task_findings`, `task_verify`). Report prose and reviewer `Verdict:` lines are ignored.
- `close.wikiLine` (`closeWikiLine`) is removed. `task_close` no longer writes a line to `closed-tasks.md`. A leftover `close.wikiLine` key is ignored.
- `spec_write` sets the spec gate. Typed `Seam:` lines in the spec are ignored.
- `paths.repos` is replaced by `paths.worktrees` (default `worktrees`). Worktrees are now `<paths.worktrees>/<repo>/<task>` (`paths.worktree` defaults to `{repo}/{task}` and resolves against that folder), not beside the clone. Clones are found only through the area file's `repos[].path`, which is now required; no folder is scanned.
- `features.areas` is removed: areas, `repo_index` and `repo_clone` are always on. A leftover key is ignored. `/chief clone` no longer lists unlisted folders under the repos root.
- `/chief-init` adds the worktrees folder to `watcher.ignore` in your OpenCode config (in place, comments kept) and to `.gitignore`, and skips both with a note when the folder is outside the home repo.

### Added

- The packaged chief prompt has an "Areas first" rule: pick the area from `AGENTS.md`, read the area file, then look in the repo, and never search `repos/` first.
- A delegated `pr-creator` may write its own report at `reports/<id>-pr.md`, and nothing else outside its worktree.
- `task_pr` writes its dry-run and fallback body to `reports/<id>-pr-draft.md`, so the `pr-creator` report at `reports/<id>-pr.md` is never overwritten; the handoff and the lock share one path.
- The leftover-worktree dirty check runs one `git status` and returns structured `{path, status}` entries.

- The release workflow cuts release candidates such as `v0.8.0-rc.1`. The bump is `rc` (rc.N+1, or rc.1 from a stable version at the chosen `level`) or `release` (promote the rc); the `patch`, `minor` and `major` stable bumps are gone. Only one rc tag exists at a time: each release deletes older rc tags and their prereleases. rc releases are GitHub prereleases and publish to the npm `rc` dist-tag. See [Releasing](releasing.md).
- `loadAreas` reports a `duplicate-repo` area issue when one repo name is listed in two or more area files. The warning names the repo and every file; the first entry still wins and no area is dropped.
- `/chief-init` copies the glue skills `to-spec` and `to-tickets` into the project even when a global copy exists.

### Fixed

- Workflow resilience after a merged pull request. `task_close` closes a task whose recorded pull request is merged as `completed` even when its review, findings or verify state is stale; tasks without a merged PR keep every gate. A task superseded with a merged PR no longer blocks its dependents, and `task_status` takes `blockedBy` to edit an open task's blockers.
- Worktree removal on permission errors runs `chmod -R u+w` and retries once. If it still fails the worktree stays registered and the error names the path and the failing files. A leftover folder git no longer lists is removed on a merged close.
- A review stays fresh when the worktree is recreated on the same branch at the reviewed commit. A repeat `task_submit` at the same commit and status is accepted.
- Gate errors on findings list each open finding id, its axis and the exact `task_findings` call. `task_findings` accepts `findingIds` or `severity` to resolve several at once. A repeat `[review/*]` carries the commit range since the last reviewed commit and the open findings.
- `/chief-init` reports routed or allowlisted agent ids that do not exist. Gate refusals and tool failures are recorded per session and listed at `session_close` as retro candidates. A chat whose session was closed can start a new one with `session_start`.

### Changed

- Worktrunk worktrees stay on the `paths.worktree` layout. `wt switch --path` is detected once per command; a `wt` without it (v0.80.0) gets `--config-set 'worktree-path = "<path>"'`, and one with neither is refused with the next action. `/chief doctor` and `/chief check` warn about worktrees of managed clones that sit off the layout, naming the expected path, `wt step relocate`, and a user-config `[projects."<id>"] worktree-path` snippet when the layout can be expressed. Read-only: the plugin never edits your Worktrunk config.
- `/chief` subcommand arguments are validated before anything runs. Each subcommand is declared once (usage, summary, arguments), and the dispatcher, the unknown-subcommand reply and the `/chief` description are generated from it. A bad argument gets the usage line, the valid choices and a note that nothing ran. A missing task id offers a pick list, and falls back to the usage line when no form can be shown. Arguments are tokenised once with quotes honoured, so `/chief close billing-fix "Merged the PR"` keeps the outcome whole.
- Task and session arguments match exactly, then by unique prefix. An unknown id suggests the closest ones, and an ambiguous prefix lists the candidates. `/chief close T-x` for an id that is not a live task is now refused with that reply instead of trying the close.
- `/chief doctor --fix` and `/chief recover --fix` report the generic unknown-option reply. `/chief init` with an extra argument is refused.
- Closed tasks are logged at session close. `task_close` records the task's title, Done when, outcome and pull request URL on its history record, and `session_close` writes one block per session to `paths.wiki/closed-tasks.md`, headed by the session title and date. A second close does not repeat the block, and a session with no closed tasks writes nothing.
- `tasks/<id>.md` and `spec.md` are views regenerated from the database. Their front matter is never read back, and text you add below a task view is kept.
- Review state is computed once per revision.
- `task_pr` gives a different message when the task is `needs-decision`: settle the decision, call `task_status`, then call `task_pr` again.

### Removed

- Parsing of checks, claims and verdicts from report prose.

## 0.7.0

### Breaking

- `brief_ensure`, `brief_decide` and `brief_close` are now `session_start` (new optional `problem` and `solution`), `session_decide` and `session_close`. The registered tool count is unchanged (16).
- `sessions/<key>/brief.md` is gone. `sessions/<key>/spec.md` is the session document: Problem, Solution, Decisions, spec sections, Terms, Tickets and the generated checklist. It sits beside `tasks/`, `reports/` and `worktrees/`. A folder with only `brief.md` is no longer read.
- The task field `brief_session` is now `session_key`. Tasks bound by the old field lose their session binding.
- `features.briefs` is now `features.sessions` (off means routing-only mode). The old key is ignored silently.
- `/chief close-brief` is now `/chief close-session`.
- `ticket_draft` items are `title`, `whatToBuild` (was `delivers`), `ac`, `doneWhen` and `blockedBy`. `ac` and `doneWhen` are required. Old `- title:` drafts are not parsed.
- The wiki `terms.md` is now `GLOSSARY.md`. An existing `terms.md` is not migrated.

### Added

- `session_decide` takes `term` and `definition`, which are written to `GLOSSARY.md` at once, and `adr: true`, which writes an ADR under the wiki `adr/` folder during the grill.
- `ticket_approve` opens every ticket as a task in blocker order. Re-running is safe.
- Packaged `to-spec` and `to-tickets` skills, copied by `/chief-init` when no skill of that name exists.
- A shorter chief prompt with eight steps: grill, spec, tickets, prepare, implement, review, pull request, close. Each names a preferred skill with an inline fallback.
- A workflow end-to-end test and a rebuilt "How a task flows" guide.

### Changed

- `spec_write` edits the session spec in place. The second-task gate reads its Testing decisions section.
- Hand-off and slice lines `Goal:` and `Scope:` are now `Problem:` and `Solution:`. The review templates `spec-goal` and `spec-scope` are now `spec-problem` and `spec-solution`.
- The title-match ticket gate on `task_open` is gone. Dispatch still refuses a task whose blocker is not done.

### Removed

- The brief codec lines `Goal:`, `Pointers:`, `Ruled out:`, `Scope:`, session-level `Done when:` and `Spec:`.

## 0.6.0

### Breaking

- Every flat top-level option is gone. Use the group (`features.*`, `models.*`, `agents.*`, `git.*`, `pr.*`, `budget.*`, `paths.*`, `verify.*`, `close.*`, `context.*`, `sidebar.*`, `keys.*`). A flat key warns once and is ignored.
- The flat state layout (`sessions/<key>.md` and top-level `tasks/`, `reports/`, `worktrees/`, `briefs/`) and the `state/` folder fallback are not supported. The default is `.chief`, or `paths.stateDir`.
- Loose JSON is no longer imported into `chief.sqlite`.
- `[review]` is always refused. Send `[review/standards]` and `[review/spec]`.
- Review and a passing `task_verify` are always required to finish.
- `features.grill` and `features.spec` are now `features.workflow`: `"full"` (default) or `"light"`.

### Added

- `task_close` takes `worktreeOnly: true` to remove a worktree and keep the task open.
- `session_close` accepts `retro` or `retroNone`; `session_decide` accepts `grill` and `reason`.
- `/chief` dispatcher with `check`, `explain`, `doctor`, `recover` and `close-brief` subcommands.

### Changed

- Registered tools went from 28 to 16: `task_open`, `brief_ensure`, `brief_close`, `brief_decide`, `spec_write`, `ticket_draft`, `ticket_approve`, `task_findings`, `task_submit`, `task_verify`, `task_pr`, `task_worktree`, `task_close`, `task_status`, `repo_map` and `repo_index`.
- Commands went from 11 to 4: `/chief-init`, `/chief-close`, `/profile` and `/chief`. `/chief-check`, `/chief-explain`, `/chief-doctor` and `/chief-recover` are now `/chief` subcommands.
- A bug task gets a hand-off note to see the check fail first. It is no longer a gate. High-stakes implement still gets the test-first note.
- An implement task with no recorded worktree stays in the home repo. The worktree guard still blocks edits in primary checkouts.

### Removed

- Tools: `task_size`, `task_complexity`, `task_stakes` (use `stakes: high` on `task_open`), `task_seams`, `task_prototype`, `task_bug_loop`, `brief_migrate`, `state_migrate`, `brief_resume` (use `brief_ensure` with `resume: true`), `brief_grill` (use `brief_decide` with `grill`), `brief_retro` (pass `retro` or `retroNone` to `brief_close`) and `task_worktree_remove` (use `task_close` with `worktreeOnly: true`).
- Labels: `[gather]`, `[gather/deep]` and `[size]`.
- Commands: `/chief-history` and `/chief-resume`.
- Config: `sizing.*`, `complexity.*`, `denyPush`, `askPush`, `features.tasks`, `features.reviewAxes`, `features.seams`, `features.prototype`, `features.bugLoop`, `features.frontier` (blocker gating is always on), `features.status`, `features.init`, `features.narrate`, and `features.cloneMissing` (folded into `features.areas`). Grouped keys that are removed are ignored silently. `models.routing`, `models.tiers`, `features.chiefSelfImpl` and the `agents.map` `tier` option are ignored without a warning.
- Per-task legacy briefs, `## Phases` and `phase N` routing, and the task `phase` field.
- The `brief.md.bak` checklist backup and the `Red:` line gate on close.
