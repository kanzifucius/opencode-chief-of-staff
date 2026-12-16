// Semver helpers for the release workflow: bump package.json / lockfile, re-render
// README.md, and build categorised release notes from merged pull-request titles.
//   node scripts/release.mjs next <rc|release> [--level <patch|minor|major>]
//   node scripts/release.mjs bump <rc|release> [--level <patch|minor|major>] [--dry-run]
//        (JSON includes prerelease and levelUsed booleans)
//   node scripts/release.mjs notes [--since <tag>] [--version <x.y.z[-rc.N]>]   (since the last stable tag by default)
//   node scripts/release.mjs prev-tag [--stable] [--ref <ref>]
//   node scripts/release.mjs stale-rc-tags <version>          (rc tags to delete once <version> is out)
//   node scripts/release.mjs is-prerelease <version>          (prints true or false)
import { readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { spawnSync } from "node:child_process"

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))

const BUMPS = new Set(["rc", "release"])
const LEVELS = new Set(["patch", "minor", "major"])
const PRE_ID = "rc"
const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/

/**
 * Parse x.y.z or x.y.z-rc.N. Returns rc as the candidate number, or null for a stable version.
 * @param {string} version
 */
export function parseSemver(version) {
  const text = String(version).trim()
  const match = SEMVER.exec(text)
  if (!match) throw new Error(`Expected x.y.z or x.y.z-rc.N semver, got ${JSON.stringify(version)}`)
  let rc = null
  if (match[4] !== undefined) {
    const pre = /^rc\.([1-9]\d*)$/.exec(match[4])
    if (!pre) {
      throw new Error(`Only the "${PRE_ID}" prerelease id (x.y.z-rc.N) is supported, got ${JSON.stringify(version)}`)
    }
    rc = Number(pre[1])
  }
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]), rc }
}

/** @param {{ major: number, minor: number, patch: number, rc?: number | null }} v */
function format(v) {
  const core = `${v.major}.${v.minor}.${v.patch}`
  return v.rc ? `${core}-${PRE_ID}.${v.rc}` : core
}

/** @param {string} version */
export function isPrerelease(version) {
  return parseSemver(version).rc !== null
}

/**
 * Whether level picks the next version: only rc on a stable version starts a new rc line.
 * @param {string} version @param {"rc"|"release"} bump
 */
export function levelApplies(version, bump) {
  return bump === "rc" && !isPrerelease(version)
}

/**
 * rc on an rc goes to rc.N+1, rc on a stable version starts the next level at rc.1,
 * and release promotes an rc to stable. level is ignored unless levelApplies.
 * @param {string} version
 * @param {"rc"|"release"} bump
 * @param {"patch"|"minor"|"major"} [level]
 */
export function nextVersion(version, bump, level = "patch") {
  if (!BUMPS.has(bump)) {
    throw new Error(`Bump must be one of ${[...BUMPS].join(", ")}, got ${JSON.stringify(bump)}`)
  }
  if (!LEVELS.has(level)) {
    throw new Error(`Level must be one of ${[...LEVELS].join(", ")}, got ${JSON.stringify(level)}`)
  }
  const cur = parseSemver(version)
  const { major, minor, patch } = cur
  if (bump === "release") {
    if (cur.rc === null) throw new Error(`release promotes a release candidate, but ${version} is already stable`)
    return format({ major, minor, patch })
  }
  if (cur.rc !== null) return format({ major, minor, patch, rc: cur.rc + 1 })
  if (level === "major") return format({ major: major + 1, minor: 0, patch: 0, rc: 1 })
  if (level === "minor") return format({ major, minor: minor + 1, patch: 0, rc: 1 })
  return format({ major, minor, patch: patch + 1, rc: 1 })
}

/** @param {string} tag */
export function versionFromTag(tag) {
  const text = String(tag).trim()
  if (!text.startsWith("v")) {
    throw new Error(`Expected annotated release tag vX.Y.Z or vX.Y.Z-rc.N, got ${JSON.stringify(tag)}`)
  }
  const version = text.slice(1)
  parseSemver(version)
  return version
}

/**
 * Pick the previous tag from a list ordered nearest first. Non-release tags are skipped.
 * With stable, release candidates are skipped too (notes for a final release span every rc).
 * @param {string[]} tags @param {{ stable?: boolean }} [options]
 */
export function selectPreviousTag(tags, { stable = false } = {}) {
  for (const tag of tags) {
    let version
    try {
      version = versionFromTag(tag)
    } catch {
      continue
    }
    if (stable && isPrerelease(version)) continue
    return tag
  }
  return ""
}

/**
 * Release candidate tags to delete once version is out, so only one rc tag exists at a time:
 * every other rc tag for an rc, and every rc tag for a stable release. Non-release tags are skipped.
 * @param {string[]} tags @param {string} version
 */
export function staleRcTags(tags, version) {
  const keep = `v${format(parseSemver(version))}`
  const stale = []
  for (const raw of tags) {
    const tag = String(raw).trim()
    let tagVersion
    try {
      tagVersion = versionFromTag(tag)
    } catch {
      continue
    }
    if (isPrerelease(tagVersion) && tag !== keep) stale.push(tag)
  }
  return stale
}

/** Categorise a merged PR title for release notes. */
export function categoryForTitle(title) {
  const lower = String(title).trim().toLowerCase()
  if (/\bbreaking\b|!:/.test(lower)) return "Breaking changes"
  if (/^(fix|bugfix)\b/.test(lower) || /\bfixes\b|\bfixed\b|\bbug\b/.test(lower)) return "Fixes"
  if (/^(docs?|document)\b/.test(lower) || /\bdocumentation\b|\breadme\b/.test(lower)) return "Documentation"
  if (/^(chore|ci|build|test|refactor)\b/.test(lower)) return "Maintenance"
  if (/^(add|feat|feature|implement|support)\b/.test(lower)) return "Features"
  return "Other"
}

const CATEGORY_ORDER = ["Breaking changes", "Features", "Fixes", "Documentation", "Maintenance", "Other"]

/**
 * @param {{ number: number, title: string, url?: string }[]} pulls
 * @param {string} [version]
 */
export function formatReleaseNotes(pulls, version) {
  /** @type {Map<string, string[]>} */
  const buckets = new Map(CATEGORY_ORDER.map((name) => [name, []]))
  for (const pull of pulls) {
    const category = categoryForTitle(pull.title)
    const line = pull.url
      ? `* ${pull.title} ([#${pull.number}](${pull.url}))`
      : `* ${pull.title} (#${pull.number})`
    buckets.get(category).push(line)
  }
  const sections = []
  if (version) sections.push(`## v${version}`)
  for (const name of CATEGORY_ORDER) {
    const lines = buckets.get(name)
    if (!lines.length) continue
    sections.push(`## ${name}`, ...lines, "")
  }
  if (sections.length <= (version ? 1 : 0)) {
    sections.push("No merged pull requests since the previous release.", "")
  }
  return sections.join("\n").trim() + "\n"
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: root,
    encoding: "utf8",
    ...options,
  })
  if (result.status !== 0) {
    const detail = [result.stderr, result.stdout].filter(Boolean).join("\n").trim()
    throw new Error(`${command} ${args.join(" ")} failed${detail ? `:\n${detail}` : ""}`)
  }
  return (result.stdout || "").trim()
}

async function readPackageVersion() {
  const pkg = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"))
  return String(pkg.version)
}

/** Apply a semver bump to package.json and package-lock.json, then re-render README.md. */
export async function bumpPackage(bump, { level = "patch", dryRun = false } = {}) {
  const current = await readPackageVersion()
  const version = nextVersion(current, bump, level)
  const levelUsed = levelApplies(current, bump)
  if (dryRun) {
    return { current, version, prerelease: isPrerelease(version), levelUsed, dryRun: true, files: [] }
  }
  run("npm", ["version", version, "--no-git-tag-version", "--no-commit-hooks"])
  run("npm", ["run", "render"])
  return {
    current,
    version,
    prerelease: isPrerelease(version),
    levelUsed,
    dryRun: false,
    files: ["package.json", "package-lock.json", "README.md"],
  }
}

/** Nearest earlier release tag reachable from ref. With stable, skips release candidates. */
export function previousTag({ stable = false, ref = "HEAD" } = {}) {
  const log = spawnSync("git", ["log", ref, "--simplify-by-decoration", "--pretty=%D"], {
    cwd: root,
    encoding: "utf8",
  })
  if (log.status !== 0) return ""
  const tags = []
  for (const line of log.stdout.split("\n")) {
    for (const entry of line.split(",")) {
      const m = /tag: (\S+)/.exec(entry)
      if (m) tags.push(m[1])
    }
  }
  return selectPreviousTag(tags, { stable })
}

/**
 * Collect merged PR titles since a tag (or the start of history).
 * Prefers squash subjects ending in "(#N)" (this repo's style), then merge commits.
 * Enrich with `gh pr view` when available so notes can link to the pull request.
 */
export function mergedPullsSince(sinceTag = "") {
  const range = sinceTag ? `${sinceTag}..HEAD` : "HEAD"
  /** @type {{ number: number, title: string, url?: string }[]} */
  const pulls = []
  const seen = new Set()

  const subjects = run("git", ["log", range, "--pretty=%s"])
  for (const line of subjects.split("\n")) {
    if (!line) continue
    const squash = /^(.*) \(#(\d+)\)$/.exec(line)
    const merge = /^Merge pull request #(\d+) from /.exec(line)
    let number
    let title
    if (squash) {
      title = squash[1].trim()
      number = Number(squash[2])
    } else if (merge) {
      number = Number(merge[1])
      title = `Pull request #${number}`
    } else {
      continue
    }
    if (seen.has(number)) continue
    seen.add(number)
    const view = spawnSync(
      "gh",
      ["pr", "view", String(number), "--json", "number,title,url"],
      { cwd: root, encoding: "utf8" },
    )
    if (view.status === 0) {
      const data = JSON.parse(view.stdout)
      pulls.push({ number: data.number, title: data.title, url: data.url })
      continue
    }
    pulls.push({ number, title })
  }
  return pulls
}

async function main(argv) {
  const [command, ...rest] = argv
  const levelAt = rest.indexOf("--level")
  const level = levelAt >= 0 ? rest[levelAt + 1] || "" : "patch"
  if (command === "next") {
    const bump = rest[0]
    const current = await readPackageVersion()
    process.stdout.write(`${nextVersion(current, bump, level)}\n`)
    return
  }
  if (command === "bump") {
    const bump = rest[0]
    const dryRun = rest.includes("--dry-run")
    const result = await bumpPackage(bump, { level, dryRun })
    process.stdout.write(`${JSON.stringify(result)}\n`)
    return
  }
  if (command === "notes") {
    let since = ""
    let version = await readPackageVersion()
    for (let i = 0; i < rest.length; i++) {
      if (rest[i] === "--since") since = rest[++i] || ""
      else if (rest[i] === "--version") version = rest[++i] || version
    }
    if (!since) since = previousTag({ stable: true })
    const notes = formatReleaseNotes(mergedPullsSince(since), version)
    process.stdout.write(notes)
    return
  }
  if (command === "prev-tag") {
    let stable = false
    let ref = "HEAD"
    for (let i = 0; i < rest.length; i++) {
      if (rest[i] === "--stable") stable = true
      else if (rest[i] === "--ref") ref = rest[++i] || ref
    }
    process.stdout.write(`${previousTag({ stable, ref })}\n`)
    return
  }
  if (command === "stale-rc-tags") {
    const tags = run("git", ["tag", "--list", "v*"]).split("\n").filter(Boolean)
    const stale = staleRcTags(tags, rest[0])
    if (stale.length) process.stdout.write(`${stale.join("\n")}\n`)
    return
  }
  if (command === "is-prerelease") {
    process.stdout.write(`${isPrerelease(rest[0])}\n`)
    return
  }
  throw new Error("Usage: node scripts/release.mjs <next|bump|notes|prev-tag|stale-rc-tags|is-prerelease> ...")
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  })
}
