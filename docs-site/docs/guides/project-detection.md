---
title: "Project type detection"
description: "How /chief-init walks the tree and chooses build, test, and lint commands."
keywords: ["detect", "markers", "ecosystems", "chief-init", "strict"]
---

`/chief-init` walks the home repo before it proposes agent permissions. Detection only reads files. It does not install packages, and it does not write the permission block by itself. [Role-permission confirmation](role-permissions.md) is the step that asks whether to keep the proposal.

Detection is in `src/detect/project.ts`. Init calls it from `src/init/permissions-write.ts`.

## What the walk covers

The walk starts at the directory where OpenCode is running. It also scans clone paths recorded on area files, when areas are on. A clone path that is missing is listed and skipped.

These directory names are skipped: `.git`, `node_modules`, `target`, `dist`, `build`, `.chief`, `state`, `.opencode`, `vendor`, `.venv`, `venv`, `__pycache__`, `.tox`, `.next`, and `coverage`. The basename of each `paths.repos` folder is skipped as well, so a clone under `repos/` is not treated as part of the home-repo tree. The clone paths from area files are scanned separately.

The walk stops after 2,000 directories. Init then says the walk stopped at the cap. A symbolic link is followed only when its real path stays inside the root being scanned.

## Markers

A directory can match more than one ecosystem. Each match adds markers and commands.

| Ecosystem | Markers | Commands detection may offer |
| --- | --- | --- |
| Node | `package.json` | Package-manager `build`, `test`, and `lint` scripts that exist. Workspace members use the filter form for that manager. |
| Rust | `Cargo.toml` | `cargo build` and `cargo test`. `cargo clippy` only when `clippy.toml` or `[lints.clippy]` is present. |
| Go | `go.mod` or `go.work` | `go build`, `go test`, and `go vet` for the module, or one `-C` command per `go.work` member that has a `go.mod`. |
| Python | `pyproject.toml`, `requirements.txt`, or `pytest.ini` | Build, pytest, ruff, and mypy, using `uv`, Poetry, or plain Python according to the lock and the project file. |
| Make | `Makefile`, `makefile`, or `GNUmakefile` | `make build`, `make test`, and `make lint` when those targets exist. |
| Maven | `pom.xml` | `mvn -q -DskipTests package` and `mvn test`. `mvn -q verify` when Checkstyle or Spotless is named. |
| Gradle | Gradle or settings files | `./gradlew` when the wrapper exists, otherwise `gradle`, for `build` and `test`. `check` when Checkstyle, Spotless, or ktlint is named. |
| .NET | `.csproj`, `.sln`, or `.fsproj` | `dotnet build` and `dotnet test`. |

Node chooses the manager from `packageManager`, then from a lockfile, in this order: `bun.lock` or `bun.lockb`, `pnpm-lock.yaml`, `yarn.lock`, `package-lock.json`. Two lockfiles and no `packageManager` field make the result ambiguous. The scan root is ambiguous when it has a `package.json` and neither a lockfile nor a `packageManager` field. A nested `package.json` with no lockfile and no `packageManager` field is recorded as a marker and does not make the result ambiguous. An ambiguous result drops the project commands, so the fallback name `npm` is not granted.

Workspace globs come from `package.json` `workspaces`, or from the `packages` list in `pnpm-workspace.yaml`. A glob may be a plain path or a `dir/*` pattern. Other `*` patterns are ignored.

## Status

| Status | When | Commands used in the proposal |
| --- | --- | --- |
| `found` | At least one marker, and no unreadable file and no conflict. | The build, test, and lint commands that were classified. |
| `strict` | No markers were found. | None. The worker can still edit and commit. |
| `ambiguous` | A marker file could not be read, or a Node lockfile conflict was found. | None. Init says the strict default is used. |

Install commands are recorded on the proposal and are not granted. Examples are `npm ci`, `pnpm install`, `cargo fetch`, `go mod download`, `uv sync`, and `pip install -e .`.

A script whose body contains `&&`, `||`, `;`, `|`, backticks, `$(`, or a line break is unclassified. The command is kept as an ask rule if you accept the proposal. Other unclassified notes are printed with the proposal.

Rust without Clippy prints that `cargo clippy` is not allowed.

## What you see

A bare `/chief-init` posts the detection summary before the first form. The summary names the status, the ecosystems, the marker count and the distinct marker file names, and the commands. It does not list every marker path. A flagged run posts a notice while detection reads the tree for the permission proposal. `/chief-init --dry-run` prints the proposal, then the file plan, and writes nothing. The plan lists files that would be created, updated, backed up, or left alone, and it names wiki, area, and brief files as untouched. Pass a mode, `--scope`, `--permissions`, `--agents`, or `--area` with `--dry-run` to plan that choice. `--dry-run --ask` opens the wizard, prints the plan from those answers, and writes nothing. The proposal text is also part of a normal init reply: the reason, ecosystems, marker file names, build, test, lint, install commands that were not granted, unclassified scripts, skipped clones, and the directory cap when it was hit.

The proposal is the input to [role-permission confirmation](role-permissions.md). Accept writes `permissions.source` as `detected`. Strict writes `strict` and clears the project commands.
