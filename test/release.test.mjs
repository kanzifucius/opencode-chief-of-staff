import assert from "node:assert/strict"
import { test } from "node:test"
import {
  categoryForTitle,
  formatReleaseNotes,
  isPrerelease,
  levelApplies,
  nextVersion,
  parseSemver,
  selectPreviousTag,
  staleRcTags,
  versionFromTag,
} from "../scripts/release.mjs"

test("nextVersion starts an rc line at the chosen level", () => {
  assert.equal(nextVersion("0.1.0", "rc"), "0.1.1-rc.1")
  assert.equal(nextVersion("0.1.9", "rc", "minor"), "0.2.0-rc.1")
  assert.equal(nextVersion("0.2.3", "rc", "major"), "1.0.0-rc.1")
  assert.deepEqual(parseSemver("1.2.3"), { major: 1, minor: 2, patch: 3, rc: null })
  assert.equal(versionFromTag("v1.4.0"), "1.4.0")
  assert.throws(() => nextVersion("0.1.0", "build"), /Bump must be one of/)
  assert.throws(() => nextVersion("0.1.0", "rc", "huge"), /Level must be one of/)
  assert.throws(() => versionFromTag("1.0.0"), /vX\.Y\.Z/)
})

test("categoryForTitle buckets this repo's PR title style", () => {
  assert.equal(categoryForTitle("Add grouped plugin options with flat aliases"), "Features")
  assert.equal(categoryForTitle("Document grouped options and flat-key migration"), "Documentation")
  assert.equal(categoryForTitle("Fix worktree push refusal on nested repos"), "Fixes")
  assert.equal(categoryForTitle("chore: quiet the release commit"), "Maintenance")
  assert.equal(categoryForTitle("BREAKING: rename stateDir default"), "Breaking changes")
  assert.equal(categoryForTitle("Tune narration copy"), "Other")
})

test("formatReleaseNotes groups pulls and keeps category order", () => {
  const notes = formatReleaseNotes(
    [
      { number: 42, title: "Document grouped options", url: "https://example.test/42" },
      { number: 40, title: "Add optional model pins" },
      { number: 7, title: "Fix sidebar spend line" },
      { number: 3, title: "BREAKING: drop denyPush alias" },
    ],
    "0.2.0",
  )
  assert.match(notes, /^## v0\.2\.0\n/)
  assert.ok(notes.indexOf("## Breaking changes") < notes.indexOf("## Features"))
  assert.ok(notes.indexOf("## Features") < notes.indexOf("## Fixes"))
  assert.ok(notes.indexOf("## Fixes") < notes.indexOf("## Documentation"))
  assert.match(notes, /\* Add optional model pins \(#40\)/)
  assert.match(notes, /\* Document grouped options \(\[#42\]\(https:\/\/example\.test\/42\)\)/)
  assert.equal(formatReleaseNotes([], "0.1.1").includes("No merged pull requests"), true)
})

test("parseSemver reads stable and rc versions and rejects the rest", () => {
  const ok = [
    ["0.8.0", { major: 0, minor: 8, patch: 0, rc: null }],
    ["0.8.0-rc.1", { major: 0, minor: 8, patch: 0, rc: 1 }],
    [" 1.2.3-rc.12 ", { major: 1, minor: 2, patch: 3, rc: 12 }],
  ]
  for (const [input, expected] of ok) assert.deepEqual(parseSemver(input), expected, input)
  for (const bad of ["1.2", "v1.2.3", "1.2.3-beta.1", "1.2.3-rc", "1.2.3-rc.0", "1.2.3-rc.1.2", "1.2.3+build", ""]) {
    assert.throws(() => parseSemver(bad), /semver|prerelease id/, bad)
  }
  assert.throws(() => parseSemver("1.2.3-beta.1"), /"rc" prerelease id/)
})

test("nextVersion covers rc and release", () => {
  const table = [
    ["0.7.3", "rc", "patch", "0.7.4-rc.1"],
    ["0.7.3", "rc", "minor", "0.8.0-rc.1"],
    ["0.7.3", "rc", "major", "1.0.0-rc.1"],
    ["0.8.0-rc.1", "rc", "patch", "0.8.0-rc.2"],
    ["0.8.0-rc.9", "rc", "patch", "0.8.0-rc.10"],
    ["0.8.0-rc.2", "rc", "major", "0.8.0-rc.3"],
    ["0.8.0-rc.2", "release", "patch", "0.8.0"],
    ["0.8.0-rc.2", "release", "minor", "0.8.0"],
  ]
  for (const [from, bump, level, to] of table) assert.equal(nextVersion(from, bump, level), to, `${from} ${bump} ${level}`)
  assert.throws(() => nextVersion("0.8.0", "release"), /already stable/)
  for (const bump of ["patch", "minor", "major", "prerelease", "preminor"]) {
    assert.throws(() => nextVersion("0.8.0", bump), /Bump must be one of/, bump)
  }
  assert.throws(() => nextVersion("0.8.0-beta.1", "rc"), /prerelease id/)
})

test("levelApplies only when rc starts from a stable version", () => {
  assert.equal(levelApplies("0.7.3", "rc"), true)
  assert.equal(levelApplies("0.8.0-rc.1", "rc"), false)
  assert.equal(levelApplies("0.8.0-rc.1", "release"), false)
})

test("staleRcTags keeps only the newest rc and clears every rc after a stable release", () => {
  const tags = ["v0.7.3", "v0.8.0-rc.1", "v0.8.0-rc.2", "latest", "v0.8.0-beta.1", "v0.7.4-rc.1"]
  assert.deepEqual(staleRcTags(tags, "0.8.0-rc.2"), ["v0.8.0-rc.1", "v0.7.4-rc.1"])
  assert.deepEqual(staleRcTags([...tags, "v0.8.0-rc.3"], "0.8.0-rc.3"), ["v0.8.0-rc.1", "v0.8.0-rc.2", "v0.7.4-rc.1"])
  assert.deepEqual(staleRcTags([...tags, "v0.8.0"], "0.8.0"), ["v0.8.0-rc.1", "v0.8.0-rc.2", "v0.7.4-rc.1"])
  assert.deepEqual(staleRcTags(["v0.7.3"], "0.7.3"), [])
  assert.throws(() => staleRcTags(tags, "0.8.0-beta.1"), /prerelease id/)
})

test("versionFromTag and isPrerelease handle rc tags", () => {
  assert.equal(versionFromTag("v0.8.0-rc.1"), "0.8.0-rc.1")
  assert.equal(versionFromTag("v0.8.0"), "0.8.0")
  for (const bad of ["0.8.0-rc.1", "v0.8.0-beta.1", "v0.8", "release-1", ""]) {
    assert.throws(() => versionFromTag(bad), /Expected|semver|prerelease/, bad)
  }
  assert.equal(isPrerelease("0.8.0-rc.1"), true)
  assert.equal(isPrerelease("0.8.0"), false)
  assert.throws(() => isPrerelease("0.8.0-beta.1"))
})

test("selectPreviousTag skips rcs for stable releases and non-release tags always", () => {
  const nearestFirst = ["v0.8.0-rc.2", "latest", "v0.8.0-rc.1", "v0.7.3", "v0.7.2"]
  assert.equal(selectPreviousTag(nearestFirst), "v0.8.0-rc.2")
  assert.equal(selectPreviousTag(nearestFirst, { stable: true }), "v0.7.3")
  assert.equal(selectPreviousTag(["v0.8.0-rc.1"], { stable: true }), "")
  assert.equal(selectPreviousTag([]), "")
})
