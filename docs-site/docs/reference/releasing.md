---
title: "Releasing"
description: "How to cut a release candidate and promote it with the GitHub release workflow."
keywords: ["release", "release candidate", "rc", "npm", "prerelease"]
---

# Releasing

Run the **Release** workflow (`workflow_dispatch`) on the default branch and pick a `bump`: `rc` or `release`. Versions are `x.y.z` or `x.y.z-rc.N`. No other prerelease id is accepted.

| Bump | From | To |
| --- | --- | --- |
| `rc` | `0.7.3` (stable) | `0.7.4-rc.1`, or `0.8.0-rc.1` / `1.0.0-rc.1` with `level` `minor` / `major` |
| `rc` | `0.8.0-rc.1` | `0.8.0-rc.2` |
| `release` | `0.8.0-rc.2` | `0.8.0` |

`level` (`patch`, `minor` or `major`, default `patch`) is only read when `rc` starts a new rc line from a stable version. Otherwise it is ignored and the log says so. `release` is refused on a stable version. There is no direct stable bump: every stable release goes through an rc first.

## Cut an rc, iterate, promote

1. Run `rc` (with `level` `minor` for a minor release) to get `v0.8.0-rc.1`.
2. Fix what the rc turned up, then run `rc` again for `v0.8.0-rc.2`, and so on.
3. Run `release` to promote the last rc to `v0.8.0`.

Each run commits `chore: release vX.Y.Z[-rc.N]`, tags it and creates the GitHub Release. Pushing a `v*.*.*` tag yourself also works, as long as `package.json` already carries that version. The glob matches `v0.8.0-rc.1` because `*` matches any character except `/`. A pushed stable tag with no rc before it is accepted, as an emergency route.

## Only one rc at a time

Once the new tag and GitHub Release exist, the workflow deletes every older `vX.Y.Z-rc.N` tag and its GitHub prerelease (`gh release delete --cleanup-tag`). A new rc replaces the previous one, and a stable release removes the last rc, so after `v0.8.0` ships no rc tag is left. A pushed tag gets the same clean-up. If the clean-up fails the job fails, but the new release stays.

## What differs for an rc

- The GitHub Release is created with `--prerelease`, so it is not shown as the latest release.
- With `publish` on, npm publishes with `--tag rc`, so `npm install` without a tag never picks it up. Install it with `@rc`. Older rc versions stay on npm; only the `rc` dist-tag moves. Stable releases keep the default `latest` tag.
- Release notes, for an rc and a stable release alike, cover the merged pull requests since the previous stable tag. Each rc lists everything in the upcoming release so far.

Use `dry_run` to see the next version, the notes and the rc tags that would be deleted, without committing, tagging or publishing.
