import assert from "node:assert/strict"
import { mkdir, mkdtemp, realpath, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { test } from "node:test"
import { detectProject } from "../src/detect/project.ts"
import { proposalText } from "../src/init/permissions-write.ts"
import { detectionSummary } from "../src/init/wizard.ts"

async function tree() {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "project-detect-")))
  const put = async (rel, body) => {
    const file = path.join(root, rel)
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, body)
    return file
  }
  return { root, put }
}

test("node package with a test script lists the runner test command", async () => {
  const { root, put } = await tree()
  await put("package.json", JSON.stringify({ name: "app", scripts: { test: "node --test", lint: "eslint ." } }))
  await put("package-lock.json", "{}\n")
  const found = await detectProject(root)
  assert.equal(found.status, "found")
  assert.deepEqual(found.commands.test, ["npm test"])
  assert.deepEqual(found.commands.lint, ["npm run lint"])
  assert.deepEqual(found.install, ["npm ci"])
  assert.equal(found.capped, false)
})

test("packageManager wins over a lockfile", async () => {
  const { root, put } = await tree()
  await put("package.json", JSON.stringify({ name: "app", packageManager: "pnpm@9.0.0", scripts: { test: "vitest" } }))
  await put("package-lock.json", "{}\n")
  const found = await detectProject(root)
  assert.equal(found.status, "found")
  assert.deepEqual(found.commands.test, ["pnpm test"])
})

test("two node lockfiles and no packageManager are ambiguous", async () => {
  const { root, put } = await tree()
  await put("package.json", JSON.stringify({ name: "app", scripts: { test: "node --test" } }))
  await put("package-lock.json", "{}\n")
  await put("yarn.lock", "")
  const found = await detectProject(root)
  assert.equal(found.status, "ambiguous")
  assert.match(found.reason, /strict default/)
  assert.deepEqual(found.commands.test, [])
})

test("unreadable package.json is ambiguous", async () => {
  const { root, put } = await tree()
  await put("package.json", "{ not json")
  const found = await detectProject(root)
  assert.equal(found.status, "ambiguous")
  assert.match(found.reason, /could not read/)
})

test("a compound script is listed as unclassified and not offered as a command", async () => {
  const { root, put } = await tree()
  await put("package.json", JSON.stringify({ name: "app", scripts: { test: "node --test && npm run lint" } }))
  await put("package-lock.json", "{}\n")
  const found = await detectProject(root)
  assert.equal(found.status, "found")
  assert.deepEqual(found.commands.test, [])
  assert.equal(found.unclassified.length, 1)
  assert.match(found.unclassified[0], /node --test && npm run lint/)
  assert.deepEqual(found.unclassifiedCommands, ["npm test"])
})

test("pnpm workspace prefixes member scripts with the package filter", async () => {
  const { root, put } = await tree()
  await put("package.json", JSON.stringify({ name: "root", private: true, packageManager: "pnpm@9.0.0" }))
  await put("pnpm-lock.yaml", "lockfileVersion: '9.0'\n")
  await put("pnpm-workspace.yaml", "packages:\n  - packages/*\n")
  await put("packages/api/package.json", JSON.stringify({ name: "@acme/api", scripts: { test: "node --test" } }))
  const found = await detectProject(root)
  assert.equal(found.status, "found")
  assert.deepEqual(found.commands.test, ["pnpm --filter @acme/api test"])
  assert.deepEqual(found.install, ["pnpm install"])
})

test("cargo, go, python, make, maven and gradle markers merge", async () => {
  const { root, put } = await tree()
  await put("Cargo.toml", "[package]\nname = \"app\"\n[lints.clippy]\nall = \"warn\"\n")
  await put("go.mod", "module example.com/app\n")
  await put(".golangci.yml", "linters: {}\n")
  await put("pyproject.toml", "[project]\nname = \"app\"\n[tool.ruff]\nline-length = 100\n[tool.pytest.ini_options]\n")
  await put("Makefile", "test:\n\ttrue\nlint:\n\ttrue\n")
  await put("pom.xml", "<project><build><plugins><plugin><artifactId>maven-checkstyle-plugin</artifactId></plugin></plugins></build></project>\n")
  await put("build.gradle", "plugins { id 'checkstyle' }\n")
  const found = await detectProject(root)
  assert.equal(found.status, "found")
  assert.ok(found.commands.build.includes("cargo build"))
  assert.ok(found.commands.test.includes("cargo test"))
  assert.ok(found.commands.lint.includes("cargo clippy"))
  assert.ok(found.commands.test.includes("go test ./..."))
  assert.ok(found.commands.lint.includes("go vet ./..."))
  assert.ok(found.commands.test.includes("python -m pytest"))
  assert.ok(found.commands.lint.includes("ruff check ."))
  assert.ok(found.commands.test.includes("make test"))
  assert.ok(found.commands.test.includes("mvn test"))
  assert.ok(found.commands.lint.includes("mvn -q verify"))
  assert.ok(found.commands.test.includes("gradle test"))
  assert.ok(found.commands.lint.includes("gradle check"))
})

test("go.work uses each listed module", async () => {
  const { root, put } = await tree()
  await put("go.work", "go 1.22\n\nuse (\n\t./svc\n\t./lib\n)\n")
  await put("svc/go.mod", "module example.com/svc\n")
  await put("lib/go.mod", "module example.com/lib\n")
  const found = await detectProject(root)
  assert.equal(found.status, "found")
  assert.ok(found.commands.test.includes("go test -C ./svc ./..."))
  assert.ok(found.commands.test.includes("go test -C ./lib ./..."))
  assert.equal(found.commands.test.includes("go test ./..."), false)
})

test("a node package with no lockfile and no packageManager is ambiguous", async () => {
  const { root, put } = await tree()
  await put("package.json", JSON.stringify({ name: "app", scripts: { test: "node --test" } }))
  const found = await detectProject(root)
  assert.equal(found.status, "ambiguous")
  assert.match(found.reason, /no Node lockfile/)
})

test("nothing found uses the strict default", async () => {
  const { root, put } = await tree()
  await put("README.md", "hello\n")
  const found = await detectProject(root)
  assert.equal(found.status, "strict")
  assert.match(found.reason, /No project markers/)
  assert.deepEqual(found.commands, { build: [], test: [], lint: [] })
})

test("node_modules and a symlink that leaves the root are not scanned", async () => {
  const { root, put } = await tree()
  await put("package.json", JSON.stringify({ name: "app", scripts: { test: "node --test" } }))
  await put("package-lock.json", "{}\n")
  await put("node_modules/hidden/package.json", JSON.stringify({ name: "hidden", scripts: { test: "node --test" } }))
  await put("node_modules/hidden/package-lock.json", "{}\n")
  const outside = await realpath(await mkdtemp(path.join(tmpdir(), "project-detect-out-")))
  await writeFile(path.join(outside, "Cargo.toml"), "[package]\nname = \"out\"\n")
  await symlink(outside, path.join(root, "escape"))
  const found = await detectProject(root)
  assert.equal(found.status, "found")
  assert.equal(found.markers.some((marker) => marker.includes("node_modules")), false)
  assert.equal(found.ecosystems.includes("rust"), false)
})

test("a missing clone path is skipped and an existing clone is scanned", async () => {
  const { root, put } = await tree()
  await put("README.md", "home\n")
  const clone = await realpath(await mkdtemp(path.join(tmpdir(), "project-detect-clone-")))
  await writeFile(path.join(clone, "go.mod"), "module example.com/clone\n")
  const missing = path.join(root, "repos", "missing")
  const found = await detectProject(root, { clonePaths: [clone, missing], skipDirNames: ["repos"] })
  assert.equal(found.status, "found")
  assert.ok(found.commands.test.includes("go test ./..."))
  assert.deepEqual(found.skippedClones, [missing])
})

test("the directory cap stops the walk and is reported", async () => {
  const { root, put } = await tree()
  await put("a/package.json", JSON.stringify({ name: "a" }))
  await put("b/c/d/package.json", JSON.stringify({ name: "d", scripts: { test: "node --test" } }))
  const found = await detectProject(root, { maxDirs: 1 })
  assert.equal(found.capped, true)
})

test("a nested package.json with no lockfile does not make a clone ambiguous", async () => {
  const { root, put } = await tree()
  await put("README.md", "home\n")
  await put("repos/app/package.json", JSON.stringify({ name: "app", scripts: { test: "node --test" } }))
  await put("repos/app/package-lock.json", "{}\n")
  await put("repos/app/scripts/tool/package.json", JSON.stringify({ name: "tool" }))
  await put("repos/other/go.mod", "module example.com/other\n")
  const found = await detectProject(root, {
    skipDirNames: ["repos"],
    clonePaths: [path.join(root, "repos/app"), path.join(root, "repos/other")],
  })
  assert.equal(found.status, "found")
  assert.deepEqual(found.commands.test, ["npm test", "go test ./..."])
  assert.ok(found.markers.some((marker) => marker.endsWith(path.join("scripts", "tool", "package.json"))))
})

test("the init summary counts markers and does not list every path", async () => {
  const detection = {
    status: "found",
    reason: "Found node.",
    ecosystems: ["node"],
    markers: ["/tmp/home/repos/app/package.json", "/tmp/home/repos/app/scripts/tool/package.json", "/tmp/home/repos/other/go.mod"],
    commands: { build: [], test: ["npm test"], lint: [] },
    install: [],
    unclassified: [],
    unclassifiedCommands: [],
    skippedClones: [],
    capped: false,
    elapsedMs: 1,
  }
  const summary = detectionSummary(detection)
  assert.match(summary, /Markers: 3 \(package\.json, go\.mod\)\./)
  assert.equal(summary.includes("/tmp/home"), false)
  const proposal = proposalText(detection, {})
  assert.match(proposal, /Markers: 3 \(package\.json, go\.mod\)\./)
  assert.equal(proposal.includes("/tmp/home"), false)
})

test("detecting this repository stays under 500 ms", async () => {
  const root = path.resolve(new URL("..", import.meta.url).pathname)
  const found = await detectProject(root)
  assert.equal(found.status, "found")
  assert.ok(found.markers.some((marker) => marker.endsWith("package.json")))
  assert.ok(found.elapsedMs < 500, `detection took ${found.elapsedMs} ms`)
})
