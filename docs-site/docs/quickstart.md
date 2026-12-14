---
title: "Quick start"
description: "Install the plugin, add a minimal config, and start OpenCode as chief."
keywords: ["install", "setup", "chief-init", "opencode.jsonc"]
---

## Requirements

- OpenCode V2. Developed on 2.4.5. V1 is a different plugin API.
- `git` on the path.
- Node 22.18 or later if you run the tests.

## Install

The package is not on npm. Install from git or from a local copy.

=== "From git"

    ```bash
    opencode plugin add github:kanzifucius/opencode-chief-of-staff
    ```

    This installs the plugin and adds it to your global OpenCode configuration.

=== "From a local copy"

    ```bash
    git clone https://github.com/kanzifucius/opencode-chief-of-staff.git
    ```

    List the directory in the home repo `opencode.jsonc`:

    ```jsonc
    {
      "plugins": ["/path/to/opencode-chief-of-staff"]
    }
    ```

    A relative path such as `"./tools/opencode-chief-of-staff"` also works.

## Minimal config

Profile routing is the default. A config with no `models` block uses the built-in `economy`, `balanced`, and `careful` profiles. Those profiles name the four Copilot aliases below. Point each alias at a model you have. Start the chief session on `github-copilot/tier-strong`, the balanced chief model. These aliases have not been exercised on GitHub Copilot. Set `"routing": "tiers"` only if you want the older label-to-tier router.

```jsonc
{
  "default_agent": "chief",
  "providers": {
    "github-copilot": {
      "models": {
        "tier-cheap":  { "modelID": "<small, fast model>",     "name": "Tier: cheap" },
        "tier-wide":   { "modelID": "<large-context model>",   "name": "Tier: wide" },
        "tier-mid":    { "modelID": "<everyday coding model>", "name": "Tier: mid" },
        "tier-strong": { "modelID": "<strongest model>",       "name": "Tier: strong" }
      }
    }
  },
  "plugins": [{
    "package": "opencode-chief-of-staff",
    "options": {}
  }]
}
```

A full example lives in `examples/opencode.jsonc`. Prefer grouped keys (`features`, `models`, `git`) over the old flat names.

At startup the plugin checks those names against the live model list. With `models.strictTiers` at `"refuse"` (the default), setup aborts if a required profile model is missing and a profile provider is already in the live list. An empty or still-loading list stays a warning.

## First run

1. **Open the home repo.** Start OpenCode in the home repo. Pick the `chief` agent.
2. **Initialise.** Run `/chief-init`. The timeline shows `Starting /chief-init.` straight away. A bare run detects the project, asks you to confirm it and the permissions, asks where and what to install, shows the file plan, and writes only after you confirm. Cancel writes nothing. It creates `.chief/` (or keeps legacy `state/` if that folder already exists), the wiki at `paths.wiki` (default `wiki/`), and gitignore entries for the state folder and `repos/`. Scope defaults to this repo. Permission rules stay as they are unless you accept the proposal. `--yes`, `--permissions`, `--scope`, and `--no-ask` keep the formless install path. The other headless choices are `--ecosystem`, `--agents`, `--profile`, `--area`, `--repos`, and `--worktree`. If a form cannot be shown, nothing is written. The command palette action **Install chief of staff** asks the same choices with TUI dialogs and writes only after you confirm. The last notice is the full report. See [project type detection](guides/project-detection.md) and [role-permission confirmation](guides/role-permissions.md).
3. **Fill area files.** Put YAML front matter under `areas/*.md` with `repos:` entries (`name`, `path`, optional `clone`, `branch`, `notes`, `settings`). Clone product repos under `repos/`, or leave `features.cloneMissing` on (default) so `task_worktree` clones from the recorded URL only.
4. **Start a session.** Ask the chief for the work. It calls `brief_ensure`, grills or skips with `brief_grill`, opens tasks with `task_open`, and delegates with labelled `subagent` calls. The default path is in [How a task flows](guides/how-a-task-flows.md).

## Preview these docs

```bash
cd docs-site
python3 -m pip install -r requirements.txt
python3 -m mkdocs serve
```

The npm package does not ship `docs-site/`. `package.json` `files` lists `src`, `examples`, `README.md`, and `LICENSE` only.
