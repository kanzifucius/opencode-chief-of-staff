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

Profile routing is the default. The config below sets the two profiles explicitly, using models that were tested on GitHub Copilot. Start the chief session on `github-copilot/claude-opus-5.5`. A config with no `models` block falls back to the code's built-in `economy`, `balanced` and `careful` profiles, which name `github-copilot/tier-*` aliases you would have to define yourself.

```jsonc
{
  "default_agent": "chief",
  "plugins": [
    {
      "package": "opencode-chief-of-staff",
      "options": {
        "models": {
          "profile": "balanced",
          "profileOrder": ["economy", "balanced"],
          "profiles": {
            "balanced": {
              "chief": "github-copilot/claude-opus-5.5",
              "scout": "github-copilot/claude-haiku-5.5",
              "worker": "github-copilot/claude-sonnet-5.5",
              "reviewer": "github-copilot/claude-opus-5.5",
              "prCreator": "github-copilot/claude-haiku-5.5",
            },
            "economy": {
              "chief": "github-copilot/claude-opus-5.5",
              "scout": "github-copilot/claude-haiku-5.5",
              "worker": "github-copilot/claude-sonnet-5.5",
              "reviewer": "github-copilot/claude-sonnet-5.5",
              "prCreator": "github-copilot/claude-haiku-5.5",
            },
          },
        },
      },
    },
  ],
}
```

A full example lives in `examples/opencode.jsonc`. Options are grouped (`features`, `models`, `git`); flat top-level keys are ignored.

At startup the plugin checks those names against the live model list. With `models.strictTiers` at `"refuse"` (the default), setup aborts if a required profile model is missing and a profile provider is already in the live list. An empty or still-loading list stays a warning.

## First run

1. **Open the home repo.** Start OpenCode in the home repo. Pick the `chief` agent.
2. **Initialise.** Run `/chief-init`. It takes no arguments and writes straight away: `.chief/` (or `paths.stateDir`), the wiki at `paths.wiki` (default `wiki/`), the worktrees folder (`paths.worktrees`, default `worktrees/`), gitignore entries, a `watcher.ignore` entry for that folder in your OpenCode config (edited in place, comments kept), an `AGENTS.md` section, `default_agent` when your config has none, the agent files in `.opencode/agents/`, and the starter skills `to-spec` and `to-tickets` in `.agents/skills/` (existing skills are never overwritten; it warns when `grilling`, `tdd`, `code-review`, `pr` or `domain-modeling` are not installed). Run it again after upgrading the plugin to bring those files up to date. It lists what it created, updated, and left unchanged.
3. **Fill area files.** Put YAML front matter under `areas/*.md` with an optional `summary:` (one line on what the area covers; it goes into the `## Areas` list in `AGENTS.md`) and `repos:` entries (`name`, `path`, optional `clone`, `branch`, `purpose`, `notes`, `settings`). `purpose` is one line on what the repo is for, shown by `repo_index`; `notes` says how to work in it. `path` is required and says where the clone lives (relative to the home repo, or absolute, even outside it): clones are found only through it, never by scanning a folder. Clone the repo there yourself, or give a `clone` URL so `repo_clone` and `task_worktree` clone it there from the recorded URL only. Area-level `keywords` (comma list) and `environments` (`env=cluster` pairs, comma separated) and repo-level `deployedBy`, `checks` (a shell command, `&&` joined), `setup` (prerequisites) and `release` (how a version is cut) are optional; `notes` is for caveats only. Every value is a single line: a list or block scalar for these keys is reported as an invalid value and ignored. An unknown key is reported as a warning naming the file and key, and the rest of the file still loads. Areas are always on; `features.areas` is no longer read.

   The chief follows an areas-first rule: for any request that touches a sub-repo, it picks the area from `AGENTS.md`, reads the area file, and only then looks inside the repo. It does not search the clones first, and proposes a one-line area note when the areas lack the answer.
4. **Start a session.** Ask the chief for the work. It calls `session_start`, grills or skips with `session_decide`, opens tasks with `task_open`, and delegates with labelled `subagent` calls. The default path is in [How a task flows](guides/how-a-task-flows.md).

## Preview these docs

```bash
cd docs-site
python3 -m pip install -r requirements.txt
python3 -m mkdocs serve
```

The npm package does not ship `docs-site/`. `package.json` `files` lists `src`, `examples`, `README.md`, and `LICENSE` only.
