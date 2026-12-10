// Semver helpers for the release workflow: bump package.json / lockfile, re-render
// README.md, and build categorised release notes from merged pull-request titles.
//   node scripts/release.mjs next <patch|minor|major>
//   node scripts/release.mjs bump <patch|minor|major> [--dry-run]
//   node scripts/release.mjs notes [--since <tag>] [--version <x.y.z>]
import { readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { spawnSync } from "node:child_process"

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))

const BUMPS = new Set(["patch", "minor", "major"])

/** @param {string} version */
export function parseSemver(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(version).trim())
  if (!match) throw new Error(`Expected x.y.z semver, got ${JSON.stringify(version)}`)
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]) }
}

/** @param {string} version @param {"patch"|"minor"|"major"} bump */
export function nextVersion(version, bump) {
  if (!BUMPS.has(bump)) throw new Error(`Bump must be patch, minor or major, got ${JSON.stringify(bump)}`)
  const current = parseSemver(version)
  if (bump === "major") return `${current.major + 1}.0.0`
  if (bump === "minor") return `${current.major}.${current.minor + 1}.0`
  return `${current.major}.${current.minor}.${current.patch + 1}`
}

/** @param {string} tag */
export function versionFromTag(tag) {
  const match = /^v(\d+\.\d+\.\d+)$/.exec(String(tag).trim())
  if (!match) throw new Error(`Expected annotated release tag vX.Y.Z, got ${JSON.stringify(tag)}`)
  return match[1]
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
export async function bumpPackage(bump, { dryRun = false } = {}) {
  const current = await readPackageVersion()
  const version = nextVersion(current, bump)
  if (dryRun) {
    return { current, version, dryRun: true, files: [] }
  }
  run("npm", ["version", version, "--no-git-tag-version", "--no-commit-hooks"])
  run("npm", ["run", "render"])
  return {
    current,
    version,
    dryRun: false,
    files: ["package.json", "package-lock.json", "README.md"],
  }
}

function previousTag() {
  const describe = spawnSync("git", ["describe", "--tags", "--abbrev=0"], {
    cwd: root,
    encoding: "utf8",
  })
  if (describe.status !== 0) return ""
  return describe.stdout.trim()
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
  if (command === "next") {
    const bump = rest[0]
    const current = await readPackageVersion()
    process.stdout.write(`${nextVersion(current, bump)}\n`)
    return
  }
  if (command === "bump") {
    const bump = rest[0]
    const dryRun = rest.includes("--dry-run")
    const result = await bumpPackage(bump, { dryRun })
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
    if (!since) since = previousTag()
    const notes = formatReleaseNotes(mergedPullsSince(since), version)
    process.stdout.write(notes)
    return
  }
  throw new Error("Usage: node scripts/release.mjs <next|bump|notes> ...")
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  })
}
