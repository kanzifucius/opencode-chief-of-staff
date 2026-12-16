---
title: "Releasing"
description: "How to cut a release or a release candidate with the GitHub release workflow."
keywords: ["release", "release candidate", "rc", "npm", "prerelease"]
---

# Releasing

Run the **Release** workflow (`workflow_dispatch`) on the default branch and pick a `bump`. Versions are `x.y.z` or `x.y.z-rc.N`. No other prerelease id is accepted.

| Bump | From | To |
| --- | --- | --- |
| `patch`, `minor`, `major` | `0.7.3` | `0.7.4`, `0.8.0`, `1.0.0` |
| `prepatch`, `preminor`, `premajor` | `0.7.3` | `0.7.4-rc.1`, `0.8.0-rc.1`, `1.0.0-rc.1` |
| `prerelease` | `0.8.0-rc.1` | `0.8.0-rc.2` |
| `prerelease` | `0.7.3` (stable) | `0.7.4-rc.1` |
| `release` | `0.8.0-rc.2` | `0.8.0` |

`patch`, `minor` and `major` are refused on an rc, and `release` is refused on a stable version.

## Cut an rc, iterate, promote

1. Run the workflow with `preminor` (or `prepatch` / `premajor`) to get `v0.8.0-rc.1`.
2. Fix what the rc turned up, then run `prerelease` for `v0.8.0-rc.2`, and so on.
3. Run `release` to promote the last rc to `v0.8.0`.

Each run commits `chore: release vX.Y.Z[-rc.N]`, tags it and creates the GitHub Release. Pushing a `v*.*.*` tag yourself also works, as long as `package.json` already carries that version. The glob matches `v0.8.0-rc.1` because `*` matches any character except `/`.

## What differs for an rc

- The GitHub Release is created with `--prerelease`, so it is not shown as the latest release.
- With `publish` on, npm publishes with `--tag rc`, so `npm install` without a tag never picks it up. Install it with `@rc`. Stable releases keep the default `latest` tag.
- Release notes cover the merged pull requests since the previous tag of any kind. A final release covers everything since the previous stable tag, so it lists the work from every rc.

Use `dry_run` to see the next version and notes without committing, tagging or publishing.
