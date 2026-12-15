---
title: "Role-permission confirmation"
description: "How /chief-init proposes permissions for chief, scout, worker, reviewer, and pr-creator."
keywords: ["permissions", "chief-init", "pr-creator", "accept", "strict", "keep"]
---

`/chief-init` proposes a permission list for each role. Accept gives the worker OpenCode `build`-like shell access, broad shell for the chief (still favouring sub-agents in the prompt), and grants the reviewer the [standing tools](project-detection.md). Nothing is stored until you accept that list, choose the strict default, or pass a flag that means the same thing. Keeping the current rules is the default.

The proposal is built in `src/agents/permissions.ts`. Init asks in `src/init/permissions-write.ts` and writes the accepted rules from `src/init/agents.ts`. `src/init/command.ts` runs the install command. Registered agents read an accepted block in `src/agents/prompts.ts`.

## The roles

| Role | What the proposal does |
| --- | --- |
| `chief` | Allows full edit on the home repo (`edit *`). Denies other subagents, then allows the built-in and allowlisted ones. Allows the `question` action, broad shell, and `external_directory *` so OpenCode does not ask when the chief needs to act. Still denies `git push *` (when `git.push` is deny), `sudo *`, and `rm *`. The prompt still favours sub-agents for lookup, implementation and review. |
| `scout` | Denies edit and shell, then allows inspect commands and reads. Reading `*.env` and `*.env.*` asks. `*.env.example` is allowed. |
| `worker` | Matches OpenCode's default `build` agent: allows shell and questions broadly, with the same env read asks as the scout. Allows `external_directory *` so OpenCode does not ask for paths outside the worktree (worktree lockdown still scopes product edits). Denies `git push *` when `git.push` is `deny`, and still denies `sudo *` and `rm *`. |
| `reviewer` | Denies edit and shell. Allows inspect and the standing tools. Same reads as the scout. The proposal does not grant product edits. |
| `pr-creator` | Denies edit, then allows edits under the state folder. Denies shell, then allows inspect and `git push *`. It does not allow a host CLI. Force-push forms are denied. Pushes to `git.statusBase`, `main`, and `master` are denied. Same reads as the scout. `task_pr` is what pushes and opens the pull request with the tool that can see the remote. |

Every role except `pr-creator`, the accepted chief, and the accepted worker also denies `external_directory *`. The accepted chief and accepted worker allow it. Chief, scout, reviewer, and both worker proposals deny `sudo *` and `rm *`. When `git.push` is `deny`, those roles (and the worker) also deny `git push *`. `pr-creator` denies `sudo`, `rm`, and `external_directory`, and it does not use that shared push tail. Its push limits are the force-push and base-branch denies above.

Inspect commands are `git status`, `git diff`, `git log`, `git show`, `git rev-parse`, `ls`, and `pwd`. A shell rule ending in ` *` also matches the command with no extra arguments. Later rules win.

A strict proposal gives the reviewer no standing tools, and gives the worker only inspect plus `git add` and `git commit` (no broad shell). The worker can still edit.

Chief's `question` allow is also applied when the stored rules would only ask. OpenCode's questions tool checks that action before it shows a form. An older agent file, or a kept permissions block, often omits the allow. The plugin's permission check allows `question` in that case. A deny for `question` stays a deny. Restart after upgrading so the check is registered. A bare `/chief-init` does not call that tool.

`pr-creator` is included when `agents.prCreator` is on, which is the default. The proposal for that role does not include the standing tools.

## How you confirm

A bare `/chief-init` asks in chat whether to accept the proposal, accept the strict default, or keep the current permission rules. Keep is the default, and nothing is written until you confirm. The write is `/chief-init --no-ask` with the chosen `--permissions` and `--scope`. The command palette action **Install chief of staff** asks the same choices with TUI dialogs. Cancel on a dialog writes nothing.

| Choice | What is written |
| --- | --- |
| Accept | Full chief edit on the home repo plus broad shell, build-like worker shell, standing tools for the reviewer. `permissions.source` is `detected`. |
| Strict | Narrow worker shell; no standing tools for the reviewer. `permissions.source` is `strict`. |
| Keep | Permission rules stay as they are. The config block is not written. |

`--yes` means accept, and it sets the install scope to local when you did not pass `--scope`. `--permissions accept`, `--permissions strict`, and `--permissions keep` skip the form. `--no-ask` needs one of those three values. Without it, nothing is written.

A write that does not pass `--permissions` keeps the current rules. `--ecosystem strict` with `--permissions accept` writes the strict rules.

`/chief-init --dry-run` prints the proposal and the file plan, and writes nothing. The plan uses `--permissions` when you pass it. Without that flag, the plan keeps the current permission rules.

## What skip, merge, and overwrite change

Accept or strict writes the `permissions` block into the OpenCode config when that block is missing, or when it already has `source` of `detected`, `strict`, or `kept`. A `permissions` object without that `source` is left alone. If no config file is found, init says the block was not written.

Agent files are a separate write:

- A missing agent file is created with the chosen rules.
- `skip`, the default re-run, prints the proposal and does not change permission rules on agent files that already exist.
- `merge` leaves an existing permissions block unchanged. It can add permissions only when the file has none.
- `overwrite` replaces the prompt. If the file already has a permissions block, that block stays, and init says so.

The registered agents follow the config block, not a later edit of those files, once the block is accepted.

## Runtime

A missing `permissions` block, or a `source` other than `detected`, `strict`, or `kept`, keeps the rules the plugin registered before this feature. Init writes `detected` or `strict`. `kept` is accepted if it is already in the config.

An axis reviewer is the exception. The context hook leaves the `write` tool on that request and still removes `edit`, `patch`, `apply_patch`, and `multiedit`. After the session moves into the worktree, the session rules deny that worktree and allow only the axis report path. The tool hook refuses any other write. A reviewer with no report, including a single `[review]` when axes are off, still has every write tool removed. If the report is not written, idle still saves the reply into that file. A high-stakes task still asks before other edits. The report write stays allowed.

When a role list is present, that list replaces the built-in rules for the role. If `git.push` is `deny` and the list does not already deny `git push *`, the plugin appends that deny. The accepted `pr-creator` list allows `git push *` and does not include that deny, so the appended deny is last and wins while `git.push` stays `deny`. `task_pr` still uses `pr.push`, which is separate from the agent shell.

An unknown role is ignored, with a warning. A rule whose `effect` is not `allow`, `ask`, or `deny` is dropped, with a warning. The rest of the block still applies.

## Config shape

```jsonc
"permissions": {
  "source": "detected",
  "ecosystems": [],
  "commands": {
    "build": ["npm *", "cargo *"],
    "test": ["npm *", "cargo *"],
    "lint": ["npm *", "cargo *"]
  },
  "roles": {
    "worker": [
      { "action": "question", "resource": "*", "effect": "allow" },
      { "action": "shell", "resource": "*", "effect": "allow" },
      { "action": "external_directory", "resource": "*", "effect": "allow" },
      { "action": "shell", "resource": "sudo *", "effect": "deny" },
      { "action": "shell", "resource": "rm *", "effect": "deny" }
    ],
    "pr-creator": [
      { "action": "shell", "resource": "git push *", "effect": "allow" }
    ]
  }
}
```

The real block written by init contains every rule for every role, not only the lines above.
