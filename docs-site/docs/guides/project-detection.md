---
title: "Standing tools"
description: "The shell tools /chief-init can grant a reviewer (the worker uses broad shell instead)."
keywords: ["tools", "permissions", "chief-init", "strict", "worker", "reviewer"]
---

`/chief-init` does not walk the repo or the clones. The permission proposal uses one fixed list of shell tools for the reviewer. The worker does not use that list: accept gives it broad shell access, matching OpenCode's default `build` agent. Init does not install packages, and it does not write the permission block by itself. [Role-permission confirmation](role-permissions.md) is the step that asks whether to keep the proposal.

The list lives in `src/agents/permissions.ts`.

## Tools

Accept allows these shell prefixes for the reviewer:

`npm *`, `pnpm *`, `yarn *`, `bun *`, `npx *`, `cargo *`, `go *`, `python *`, `python3 *`, `pytest *`, `uv *`, `poetry *`, `pip *`, `ruff *`, `mypy *`, `make *`, `mvn *`, `gradle *`, `./gradlew *`, and `dotnet *`.

A rule ending in ` *` also matches the command with no extra arguments. `npm *` matches `npm`, `npm test`, and `npm publish`. For the reviewer, `sudo`, `rm`, and paths outside the worktree stay denied, because those denies come after the tool allows.

The accepted worker allows shell broadly (`shell` `*`), with the same env read asks as the scout. It allows `external_directory *` so OpenCode does not ask for paths outside the worktree (worktree lockdown still scopes product edits). It still denies `git push *` when `git.push` is `deny`, and it denies `sudo *` and `rm *`. The proposal still denies edit for the reviewer. At runtime an axis reviewer may write only its report file. The scout and `pr-creator` do not get the standing tools.

Strict writes the same roles with no standing tools. The worker keeps inspect, `git add`, and `git commit` only (no broad shell). The worker can still edit.

## What you see

A bare `/chief-init` asks in chat. Keep is the recommended permission choice, and local is the recommended scope. Nothing is written until you confirm and the model runs `/chief-init --no-ask` with those choices. `/chief-init --dry-run` prints the proposal, then the file plan, and writes nothing. The plan lists files that would be created, updated, backed up, or left alone, and it names wiki, area, and brief files as untouched. Pass a mode, `--scope`, `--permissions`, `--agents`, or `--area` with `--dry-run` to plan that choice. `--dry-run --ask` is the same plan and writes nothing.

The proposal is the input to [role-permission confirmation](role-permissions.md). Accept writes `permissions.source` as `detected` and stores the standing tool list (used by the reviewer). Strict writes `strict` and stores no standing tools.
