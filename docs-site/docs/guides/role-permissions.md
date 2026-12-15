---
title: "Role-permission confirmation"
description: "How /chief-init proposes permissions for chief, scout, worker, reviewer, and pr-creator."
keywords: ["permissions", "chief-init", "pr-creator", "accept", "strict", "keep"]
---

`/chief-init` proposes a permission list for each role from the [standing tools](project-detection.md). Nothing is stored until you accept that list, choose the strict default, or pass a flag that means the same thing. Keeping the current rules is the default.

The proposal is built in `src/agents/permissions.ts`. Init asks in `src/init/permissions-write.ts` and writes the accepted rules from `src/init/agents.ts`. `src/init/command.ts` runs the install command. Registered agents read an accepted block in `src/agents/prompts.ts`.

## The roles

| Role | What the proposal does |
| --- | --- |
| `chief` | Denies product edits. Allows edits under the state folder, the wiki path, and `paths.areas` when areas are on. Denies other subagents, then allows the built-in and allowlisted ones. Allows the `question` action, so the questions tool can show a form without a permission prompt. Asks for shell, then allows the inspect commands. |
| `scout` | Denies edit and shell, then allows inspect commands and reads. Reading `*.env` and `*.env.*` asks. `*.env.example` is allowed. |
| `worker` | Denies shell, then allows inspect, `git add`, `git commit`, and the standing tools. Reads follow the same env rules as the scout. |
| `reviewer` | Denies edit and shell. Allows inspect and the same standing tools. Same reads as the scout. |
| `pr-creator` | Denies edit, then allows edits under the state folder. Denies shell, then allows inspect and `git push *`. It does not allow a host CLI. Force-push forms are denied. Pushes to `git.statusBase`, `main`, and `master` are denied. Same reads as the scout. `task_pr` is what pushes and opens the pull request with the tool that can see the remote. |

Every role except `pr-creator` also denies `sudo *`, `rm *`, and `external_directory *`. When `git.push` is `deny`, those roles also deny `git push *`. `pr-creator` denies `sudo`, `rm`, and `external_directory`, and it does not use that shared push tail. Its push limits are the force-push and base-branch denies above.

Inspect commands are `git status`, `git diff`, `git log`, `git show`, `git rev-parse`, `ls`, and `pwd`. A shell rule ending in ` *` also matches the command with no extra arguments. Later rules win.

A strict proposal gives the worker and the reviewer no standing tools. The worker can still edit and commit.

Chief's `question` allow is also applied when the stored rules would only ask. OpenCode's questions tool checks that action before it shows a form. An older agent file, or a kept permissions block, often omits the allow, so a session whose default agent is already chief stops on the permission prompt. The plugin's permission check allows `question` in that case. A deny for `question` stays a deny. Restart after upgrading so the check is registered. The wizard forms are questions.

`pr-creator` is included when `agents.prCreator` is on, which is the default. The proposal for that role does not include the standing tools.

## How you confirm

A bare `/chief-init` posts the standing tools, then asks whether to accept the proposal, accept the strict default, or keep the current permission rules. Keep is the default. A flagged run that still shows the old permission form defaults to keep, and cancel on that form counts as keep. Cancel on the wizard writes nothing.

| Choice | What is written |
| --- | --- |
| Accept | Standing tool rules. `permissions.source` is `detected`. |
| Strict | The same roles with no project commands. `permissions.source` is `strict`. |
| Keep | Permission rules stay as they are. The config block is not written. |

`--yes` means accept, and it sets the install scope to local when you did not pass `--scope`. `--permissions accept`, `--permissions strict`, and `--permissions keep` skip the form. `--no-ask` needs one of those three values. Without it, nothing is written.

A flagged run with no permission flag keeps the current rules and says to pass `--permissions accept`, `--permissions strict`, or `--yes`. If a wizard form cannot be shown, init writes nothing and names `/chief-init --no-ask --permissions keep --scope local`. `--ecosystem strict` with `--permissions accept` writes the strict rules.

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
      { "action": "shell", "resource": "*", "effect": "deny" },
      { "action": "shell", "resource": "npm *", "effect": "allow" }
    ],
    "pr-creator": [
      { "action": "shell", "resource": "git push *", "effect": "allow" }
    ]
  }
}
```

The real block written by init contains every rule for every role, not only the lines above.
