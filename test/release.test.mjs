import assert from "node:assert/strict"
import { test } from "node:test"
import {
  categoryForTitle,
  formatReleaseNotes,
  nextVersion,
  parseSemver,
  versionFromTag,
} from "../scripts/release.mjs"

test("nextVersion bumps patch, minor and major", () => {
  assert.equal(nextVersion("0.1.0", "patch"), "0.1.1")
  assert.equal(nextVersion("0.1.9", "minor"), "0.2.0")
  assert.equal(nextVersion("0.2.3", "major"), "1.0.0")
  assert.deepEqual(parseSemver("1.2.3"), { major: 1, minor: 2, patch: 3 })
  assert.equal(versionFromTag("v1.4.0"), "1.4.0")
  assert.throws(() => nextVersion("0.1.0", "build"), /patch, minor or major/)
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
