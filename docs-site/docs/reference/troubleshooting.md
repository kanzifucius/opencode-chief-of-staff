---
title: "Troubleshooting"
description: "Common refusals, setup failures, and short answers."
keywords: ["faq", "troubleshooting", "refuse", "setup"]
---

## A state file or directory cannot be read

Task and session saves need write access to the containing directory. Each save renames a complete temporary file over the record, so readers see either the previous version or the new one. This does not serialise competing edits.

Only missing optional records count as absent. If a read or directory listing fails, check the reported path and its permissions. Task and session directories must be directories, and each Markdown record must be a file.

If a delegation is rejected, do what the error says. Routing refusals have no `force` escape.

## Setup

**The plugin does not load.** `models.strictTiers` is `"refuse"` by default. Setup aborts when any role model of a profile in `models.profileOrder` is missing, the live list is non-empty, and a profile provider is already present. An empty or still-loading list stays a warning. Fix the model names, or set `models.strictTiers` to `"off"`.

**Profile routing refuses setup immediately.** An omitted `models.profiles` uses the built-in profiles. If you set `models.profiles`, `models.profile` and every name in `profileOrder` must be complete profiles with `chief`, `scout`, `worker`, and `reviewer`. `prCreator` is optional and falls back to the worker model. The built-in profiles need the four `github-copilot/tier-*` aliases.

**Area files are flagged.** Old loose pointer-line files are not converted. Startup warns. Rewrite the file with YAML front matter (`repos:`) plus prose.

**Init did not change permissions.** A non-interactive run keeps the current rules unless you pass `--permissions accept`, `--permissions strict`, or `--yes`. `--no-ask` without one of those permission values writes nothing. `--ecosystem strict` with an accepted proposal writes the strict rules. `skip` does not rewrite permission rules on agent files that already exist. An existing `permissions` object with no `source` is left alone. A warning that `permissions.source` must be `detected`, `strict`, or `kept` means the plugin ignored the block and kept the built-in rules.

**`/chief-init` stays on asking permission.** A bare `/chief-init` does not open a form. It posts `Starting /chief-init.` and then prompts the model to ask in chat. The only write is `/chief-init --no-ask --permissions keep --scope local`, with `accept` or `strict` and `global` when you chose those. If the timeline still says `Asking about permission rules`, the session is on an older plugin: restart so this command is registered. The palette action **Install chief of staff** still uses TUI dialogs.

**`/chief-init` looks idle.** The command posts `Starting /chief-init.` as soon as it runs. With no flags, the next step is the model's questions in chat, and nothing is written until you confirm and it runs the flagged command. A flagged run posts a notice for each write, then the report. The final report is a notice whose description is the same text the model receives. If the timeline stays empty, OpenCode hid a synthetic row that had no description, or the session never received the notice. Restart after upgrading so the command is re-registered. The palette action **Install chief of staff** uses TUI dialogs: it alerts the standing tools and the plan, then a toast shows the report. Cancel on a dialog writes nothing.

**Worker cannot run the project tests.** Accept the permission proposal so the worker gets broad shell access (like OpenCode's `build` agent). A strict proposal allows only inspect, `git add`, and `git commit`. Keep leaves the previous rules. See [role-permission confirmation](../guides/role-permissions.md).

**`pr-creator` still cannot `git push`.** The accepted proposal allows `git push *`, and it denies force-push and pushes to the status base, `main`, and `master`. When `git.push` is `deny`, the plugin appends `deny` for `git push *` after that list, and the later rule wins. `task_pr` uses `pr.push`, not the agent shell.

**`pr-creator` cannot call `task_pr`.** `task_pr` and `task_verify` are direct tools on the home instance and on the worktree instance. `pr-creator` starts in the worktree, so that instance must register the tools. Startup warns once if a mapped agent cannot reach them by name. Restart after upgrading so the tools re-register.

**`task_pr` dry-run fails without a session.** Dry-run returns a body without a session id. A real ask needs an OpenCode session that starts with `ses`. The tool uses the caller, an explicit `session`, the task's bound session, or the session brief.

**Worktrees sit outside the home repo.** Install the plugin globally. OpenCode walks up from the session directory, so a plugin defined only in the home repo is not found from a sibling directory. The plugin records the home path in the worktree git dir.

## Routing

**Unknown label.** Start the description with one class label from the [model routing](../guides/model-routing.md) table, then the task id. For a user agent, map a class label under `delegate` / `agents.map`, add the id to `allowAgents` / `agents.allow` and send `[agent/<name>]`, or enable `discoverAgents` / `agents.discover`. A mapped label such as `[azdo]` is accepted once that map entry exists. `azdo` itself is defined in OpenCode, outside this plugin.

**`[escalate]` refused.** Pass the existing `sessionID`. A review cannot reuse a session.

**Light task refuses gather.** Call `task_size` again only if the paths were wrong. A light task does not gather.

**High task waits on seams or a prototype.** Call `task_seams`, or settle the design choice and call `task_prototype`. Those gates are on by default. Set `features.seams` or `features.prototype` to `false` to turn one off.

**Bug implement refused.** Call `task_verify`, or run one Done when command and call `task_bug_loop`.

**Spend exceeds the budget.** Ask the user, then include `budget-ok` in the description.

**Model mismatch.** `models.strictActual` at `"refuse"` blocks further routed work. Fix the route, or set the flag to `"flag"` or `"off"`.

**Last profile already failed.** Ask the user before another implement or escalate.

**Chief model mismatch.** `[lookup]`, `[size]`, and `[map]` warn and continue. Other labels refuse. Switch the session model to the profile chief model, or run `/profile` to pick a profile whose chief model matches this session. The plugin does not switch the profile for you. Changing `models.profile` affects sessions that have not run `/profile`.

**Low task tells the chief to implement itself.** That next step is gone. A low task tells the chief to send `[impl]`. The prompt still favours the worker for implementation, even though the chief has broad home-repo rights.

## Open, review, close

**`task_open` refused for grill or spec.** Call `brief_grill`. A single known fix can skip with a one-line reason. For a second task, call `spec_write` and `ticket_approve`. Those flags are on by default. A first task on a brief is not spec-gated. Set `features.grill` or `features.spec` to `false` to turn one off.

**Checklist shows `Done when: Done when:`.** `task_open` strips a leading `Done when:` from `doneWhen`. Re-open is not required for a stored prefix: the checklist renderer also drops it. Pass the check itself, for example `` `npm test` ``.

**`task_verify` says the command ran no checks.** The command exited 0 and reported that it skipped the suite. Change Done when to a command that actually runs the checks, then call `task_verify` again. A skipped suite is not a pass.

**Findings pending.** Call `task_findings` before escalate, repair, or close.
Repeated idle notifications from the same review axis session preserve your decision. A fresh review session can reopen findings.

**Close refused on a dirty worktree.** Commit, merge, or drop the branch. Force does not skip worktree safety.

**Close refused after `task_pr` recorded a pull request.** Close looks up that request. Merge it, or drop the branch. An open request, a request closed without merging, and a lookup that cannot reach `gh`, `az`, or `glab` all refuse. The reply names which of those happened. A merged request lets close proceed even when the local tree has moved or the local branch is gone.

**`task_pr` refused on a prototype branch.** Record that the verdict is the implementation, or open the product task instead.

**`task_pr` refused after `pr-creator` said blocked.** Check review, findings, and verify. A `[pr]` report that says blocked sets `pr_status`, not implementation `status`. Call `task_pr` again without `force` once those gates pass.

**Report status ignored?** Write `status: done`, `status: blocked` or `status: needs-decision` on its own line. The last valid declaration wins, regardless of case. Quoted, indented code, fenced code and inline examples do not count. Without a declaration the report makes no status claim.

**`task_pr` refused because the task is `needs-decision`.** A finished review reads the last status line in the implement report and does not write `needs-decision` back. If the refusal remains, replace that status line with `status: done`, call `task_status`, then call `task_pr` again. Ask the user before you pass `force`.

**`brief_close` refused.** Close or force the remaining checklist tasks. `close.retro` is on by default, so call `brief_retro` first. `none` with a reason is enough. Force still archives and reports that the retro was skipped. Set `close.retro` to `false` to archive without a retro. A successful close copies settled decisions and `## Terms` into the wiki. It does not copy the transcript.

## FAQ

**Does this work on OpenCode V1?** No. V1 has a different plugin API.

**Is the package on npm?** Not yet. Install from git or a local path.

**Can workers push?** Not by default. `git.push` is `"deny"`. `task_pr` uses `pr.push`, default `"ask"`. The push guard matches command text. It is not a security boundary. Use branch protection for that.

**Does the plugin trust the facts it is given?** Yes. A chief that lists the wrong files gets the wrong size. Complexity and stakes are recorded assertions. The router does not re-read the rubric.

**Concurrent task opens.** When several `task_open` calls derive the same ID, each gets a distinct ID (for example, `shared`, `shared-2`). If you supply the same explicit ID twice, only one call succeeds. A failed write before publication leaves the ID available for retry.

**Timed out waiting for task lock.** Writers wait up to three seconds for the same task. Retry the operation. If a process stopped abruptly, stop all writers sharing the store before removing the empty `locks/<task>` directory named in the error.

**One task, one repository.** A change across two repos is two tasks.

**Clone URLs.** They come only from area files. The tool never takes a URL from the caller.

**Routing alone.** Turn the other features off. See [Configuration](configuration.md).

## Limits

- The reply cap is written into each child's prompt. For a bound session, the context hook also trims prior assistant text over `context.replyLines`.
- `task_worktree` always fetches `origin` and starts from `origin/<git.statusBase>` (default `origin/main`). A `base` other than that status branch is refused. If the fetch fails, the worktree is not created.
- The board and sidebar need a live OpenCode TUI. Stub-host tests cover the model, not the Solid dialog rendering.
## Interrupted task closure

Retry `task_close` with the same task ID, even if the task has disappeared from the board. After validation, a closure row in `.chief/chief.sqlite` records the original outcome and progress through archive, worktree removal, wiki, checklist and cleanup. Keep that database and the hidden wiki comments: they prevent duplicate entries on retry. A newly created task with the same ID starts a separate closure. Resolve any worktree refusal before retrying. If a crashed process left a lock, confirm no writer is running before deleting the `task:<id>` lock row (or, for an older build, the empty `locks/<id>` directory named in the timeout).

`reconcileProject` in `src/store/reconcile.ts` reports that interrupted journal without changing files. `/chief-doctor` prints the same findings grouped by urgency and does not resume the close or change files. `/chief-recover closure <task-id>` resumes that journal by calling `task_close`. A refusal from `task_close`, including a task that is not done, leaves the journal and the task file in place and repeats the refusal. The same command with no argument also rebuilds a drifted checklist, reassociates a worktree record, reconciles a completed cross-brief dependency, and removes an orphaned pointer whose target is already gone. It keeps report files, unreadable files, and any worktree directory that is still on disk. A task that is still queued, running, blocked, needs-decision, in-review, or done is not an inconsistency, and nor is an unfinished run or a pending dependency. While a task lock is held, that id is left out, including when `task_close` still holds the lock. Remove a lock only after you have confirmed that no writer is running. Until then the comparison hides that id, and `/chief-doctor` can report a consistent project. `/chief-resume` recommends what to continue from the goal, decisions, completed and interrupted attempts, and ready work. It does not resume the close or change files. It names an interrupted close only when `reconcileProject` reports it. A held lock hides that id from the comparison, so the recommendation can describe the task as in-flight work until the lock is removed.
