// Walks a project tree, finds language markers, and lists the build, test and lint commands init may offer.
// Does not write files. Init calls this, then asks before any permission rule is stored.
import { lstat, readdir, readFile, realpath, stat } from "node:fs/promises"
import path from "node:path"

export type DetectStatus = "found" | "strict" | "ambiguous"

export type CommandSet = {
  build: string[]
  test: string[]
  lint: string[]
}

export type ProjectDetection = {
  status: DetectStatus
  reason: string
  ecosystems: string[]
  markers: string[]
  commands: CommandSet
  install: string[]
  unclassified: string[]
  unclassifiedCommands: string[]
  skippedClones: string[]
  capped: boolean
  elapsedMs: number
}

export type DetectOptions = {
  clonePaths?: readonly string[]
  skipDirNames?: readonly string[]
  maxDirs?: number
}

const DEFAULT_SKIP = new Set([
  ".git",
  "node_modules",
  "target",
  "dist",
  "build",
  ".chief",
  "state",
  ".opencode",
  "vendor",
  ".venv",
  "venv",
  "__pycache__",
  ".tox",
  ".next",
  "coverage",
])

const NODE_LOCKS: readonly { file: string; manager: NodeManager; install: string }[] = [
  { file: "bun.lock", manager: "bun", install: "bun install" },
  { file: "bun.lockb", manager: "bun", install: "bun install" },
  { file: "pnpm-lock.yaml", manager: "pnpm", install: "pnpm install" },
  { file: "yarn.lock", manager: "yarn", install: "yarn install" },
  { file: "package-lock.json", manager: "npm", install: "npm ci" },
]

type NodeManager = "npm" | "pnpm" | "yarn" | "bun"

const SHELL_META = /(?:&&|\|\||[;|]|`|\$\(|\n|\r)/

type Found = {
  ecosystems: Set<string>
  markers: string[]
  commands: CommandSet
  install: string[]
  unclassified: string[]
  unclassifiedCommands: string[]
  conflicts: string[]
  unreadable: string[]
  seenPackages: Set<string>
}

function emptyFound(): Found {
  return {
    ecosystems: new Set(),
    markers: [],
    commands: { build: [], test: [], lint: [] },
    install: [],
    unclassified: [],
    unclassifiedCommands: [],
    conflicts: [],
    unreadable: [],
    seenPackages: new Set(),
  }
}

function unique(values: string[]) {
  return [...new Set(values)]
}

function addCommands(into: CommandSet, extra: CommandSet) {
  into.build.push(...extra.build)
  into.test.push(...extra.test)
  into.lint.push(...extra.lint)
}

function noteScript(found: Found, label: string, script: string) {
  if (SHELL_META.test(script)) found.unclassified.push(`${label}: ${script}`)
}

function managerFromField(raw: unknown): NodeManager | undefined {
  if (typeof raw !== "string" || !raw.trim()) return
  const name = raw.trim().split("@")[0]?.toLowerCase()
  if (name === "npm" || name === "pnpm" || name === "yarn" || name === "bun") return name
}

async function readText(file: string) {
  return readFile(file, "utf8")
}

async function existsFile(file: string) {
  try {
    const info = await stat(file)
    return info.isFile()
  } catch {
    return false
  }
}

function npmFamily(manager: NodeManager, script: "build" | "test" | "lint") {
  if (script === "test") return `${manager} test`
  return `${manager} run ${script}`
}

function workspaceRunner(manager: NodeManager, name: string, script: "build" | "test" | "lint") {
  switch (manager) {
    case "pnpm":
      return script === "test" ? `pnpm --filter ${name} test` : `pnpm --filter ${name} run ${script}`
    case "yarn":
      return `yarn workspace ${name} ${script}`
    case "npm":
      return script === "test" ? `npm test --workspace ${name}` : `npm run ${script} --workspace ${name}`
    case "bun":
      return script === "test" ? `bun run --filter ${name} test` : `bun run --filter ${name} ${script}`
    default: {
      const never: never = manager
      throw new Error(never)
    }
  }
}

async function nodeLocks(dir: string) {
  const hits: { manager: NodeManager; install: string; file: string }[] = []
  for (const lock of NODE_LOCKS) {
    if (await existsFile(path.join(dir, lock.file))) hits.push(lock)
  }
  return hits
}

function workspaceGlobs(pkg: Record<string, unknown>, pnpmYaml: string | undefined) {
  const globs: string[] = []
  const raw = pkg.workspaces
  if (Array.isArray(raw)) {
    for (const item of raw) if (typeof item === "string") globs.push(item)
  } else if (raw && typeof raw === "object" && Array.isArray((raw as { packages?: unknown }).packages)) {
    for (const item of (raw as { packages: unknown[] }).packages) if (typeof item === "string") globs.push(item)
  }
  if (pnpmYaml) {
    let inPackages = false
    for (const line of pnpmYaml.split(/\r?\n/)) {
      if (/^packages:\s*$/.test(line)) {
        inPackages = true
        continue
      }
      if (inPackages) {
        const match = /^\s+-\s+['"]?([^'"\s]+)['"]?\s*$/.exec(line)
        if (match) globs.push(match[1])
        else if (/^\S/.test(line) && line.trim()) inPackages = false
      }
    }
  }
  return unique(globs)
}

async function expandGlobs(root: string, globs: readonly string[]) {
  const dirs: string[] = []
  for (const glob of globs) {
    const cleaned = glob.replace(/\\/g, "/").replace(/\/$/, "")
    if (!cleaned || cleaned.includes("..")) continue
    if (cleaned.endsWith("/*")) {
      const parent = path.join(root, cleaned.slice(0, -2))
      let names: string[] = []
      try {
        names = await readdir(parent)
      } catch {
        continue
      }
      for (const name of names) {
        if (name.startsWith(".")) continue
        const full = path.join(parent, name)
        try {
          if ((await stat(full)).isDirectory()) dirs.push(full)
        } catch {
          // Skip a path that disappears during the walk.
        }
      }
      continue
    }
    if (!cleaned.includes("*")) {
      const full = path.join(root, cleaned)
      try {
        if ((await stat(full)).isDirectory()) dirs.push(full)
      } catch {
        // Skip a missing workspace entry.
      }
    }
  }
  return dirs
}

async function inspectNode(dir: string, found: Found, opts: { workspaceMember: boolean; rootManager?: NodeManager; scanRoot: string }) {
  const pkgPath = path.join(dir, "package.json")
  if (!(await existsFile(pkgPath))) return
  if (found.seenPackages.has(pkgPath)) return
  found.seenPackages.add(pkgPath)
  let pkg: Record<string, unknown>
  try {
    const parsed = JSON.parse(await readText(pkgPath))
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object")
    pkg = parsed as Record<string, unknown>
  } catch {
    found.unreadable.push(pkgPath)
    return
  }
  found.ecosystems.add("node")
  found.markers.push(pkgPath)
  const locks = await nodeLocks(dir)
  const managers = unique(locks.map((lock) => lock.manager))
  const field = managerFromField(pkg.packageManager)
  if (!field && managers.length > 1) {
    found.conflicts.push(`two Node lockfiles in ${dir} and no packageManager field`)
  }
  // A nested package with no lockfile is not the project being classified. Only the scan root needs a manager.
  const nestedWithoutManager = !field && !opts.rootManager && managers.length === 0 && path.resolve(dir) !== path.resolve(opts.scanRoot)
  if (!field && !opts.rootManager && managers.length === 0 && !nestedWithoutManager) {
    found.conflicts.push(`no Node lockfile and no packageManager field in ${dir}`)
  }
  if (nestedWithoutManager) return
  const manager: NodeManager = field ?? opts.rootManager ?? (managers[0] as NodeManager | undefined) ?? "npm"
  if (!opts.workspaceMember) {
    const install = locks.find((lock) => lock.manager === manager)?.install ?? locks[0]?.install
    if (install) found.install.push(install)
  }
  const scripts = pkg.scripts && typeof pkg.scripts === "object" && !Array.isArray(pkg.scripts)
    ? (pkg.scripts as Record<string, unknown>)
    : {}
  const name = typeof pkg.name === "string" && pkg.name.trim() ? pkg.name.trim() : path.basename(dir)
  const commands: CommandSet = { build: [], test: [], lint: [] }
  for (const script of ["build", "test", "lint"] as const) {
    const body = scripts[script]
    if (typeof body !== "string" || !body.trim()) continue
    noteScript(found, `${path.join(dir, "package.json")} scripts.${script}`, body)
    const command = opts.workspaceMember ? workspaceRunner(manager, name, script) : npmFamily(manager, script)
    if (SHELL_META.test(body)) {
      found.unclassifiedCommands.push(command)
      continue
    }
    commands[script].push(command)
  }
  addCommands(found.commands, commands)
  if (opts.workspaceMember) return
  const yamlPath = path.join(dir, "pnpm-workspace.yaml")
  const yaml = (await existsFile(yamlPath)) ? await readText(yamlPath) : undefined
  if (yaml) found.markers.push(yamlPath)
  const globs = workspaceGlobs(pkg, yaml)
  if (!globs.length) return
  for (const member of await expandGlobs(dir, globs)) {
    await inspectNode(member, found, { workspaceMember: true, rootManager: manager, scanRoot: opts.scanRoot })
  }
}

async function inspectCargo(dir: string, found: Found) {
  const file = path.join(dir, "Cargo.toml")
  if (!(await existsFile(file))) return
  let text = ""
  try {
    text = await readText(file)
  } catch {
    found.unreadable.push(file)
    return
  }
  found.ecosystems.add("rust")
  found.markers.push(file)
  found.install.push("cargo fetch")
  found.commands.build.push("cargo build")
  found.commands.test.push("cargo test")
  const clippyFile = path.join(dir, "clippy.toml")
  const hasClippyFile = await existsFile(clippyFile)
  if (hasClippyFile) found.markers.push(clippyFile)
  if (hasClippyFile || /\[lints\.clippy\]/.test(text)) found.commands.lint.push("cargo clippy")
}

async function inspectGo(dir: string, found: Found, skipWorkspaceDirs: boolean) {
  const work = path.join(dir, "go.work")
  const mod = path.join(dir, "go.mod")
  const hasWork = await existsFile(work)
  const hasMod = await existsFile(mod)
  if (!hasWork && !hasMod) return
  found.ecosystems.add("go")
  if (hasMod) {
    found.markers.push(mod)
    found.install.push("go mod download")
  }
  if (hasWork) {
    found.markers.push(work)
    let text = ""
    try {
      text = await readText(work)
    } catch {
      found.unreadable.push(work)
      return
    }
    const uses: string[] = []
    let inUse = false
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim()
      if (trimmed === "use (" || trimmed === "use(") {
        inUse = true
        continue
      }
      if (inUse && trimmed === ")") {
        inUse = false
        continue
      }
      const use = /^use\s+(\S+)/.exec(trimmed) ?? (inUse ? /^(\S+)$/.exec(trimmed) : null)
      if (use && use[1] && use[1] !== "(") uses.push(use[1].replace(/"/g, ""))
    }
    if (uses.length) {
      for (const use of uses) {
        const member = path.resolve(dir, use)
        if (!(await existsFile(path.join(member, "go.mod")))) continue
        found.commands.build.push(`go build -C ${use} ./...`)
        found.commands.test.push(`go test -C ${use} ./...`)
        found.commands.lint.push(`go vet -C ${use} ./...`)
      }
      return
    }
  }
  if (hasMod && !skipWorkspaceDirs) {
    found.commands.build.push("go build ./...")
    found.commands.test.push("go test ./...")
    found.commands.lint.push("go vet ./...")
  }
}

type PyRunner = "uv" | "poetry" | "python"

async function pyRunner(dir: string, text: string): Promise<PyRunner> {
  if (await existsFile(path.join(dir, "uv.lock"))) return "uv"
  if (/\[tool\.poetry\]/.test(text)) return "poetry"
  return "python"
}

function pyCommand(runner: PyRunner, tool: "pytest" | "ruff" | "mypy" | "build") {
  switch (runner) {
    case "uv":
      if (tool === "pytest") return "uv run pytest"
      if (tool === "ruff") return "uv run ruff check ."
      if (tool === "mypy") return "uv run mypy ."
      return "uv run python -m build"
    case "poetry":
      if (tool === "pytest") return "poetry run pytest"
      if (tool === "ruff") return "poetry run ruff check ."
      if (tool === "mypy") return "poetry run mypy ."
      return "poetry run python -m build"
    case "python":
      if (tool === "pytest") return "python -m pytest"
      if (tool === "ruff") return "ruff check ."
      if (tool === "mypy") return "python -m mypy ."
      return "python -m build"
    default: {
      const never: never = runner
      throw new Error(never)
    }
  }
}

async function inspectPython(dir: string, found: Found) {
  const pyproject = path.join(dir, "pyproject.toml")
  const requirements = path.join(dir, "requirements.txt")
  const pytestIni = path.join(dir, "pytest.ini")
  const hasProject = await existsFile(pyproject)
  const hasReq = await existsFile(requirements)
  const hasPytest = await existsFile(pytestIni)
  if (!hasProject && !hasReq && !hasPytest) return
  found.ecosystems.add("python")
  let text = ""
  if (hasProject) {
    try {
      text = await readText(pyproject)
    } catch {
      found.unreadable.push(pyproject)
      return
    }
    found.markers.push(pyproject)
  }
  if (hasReq) {
    found.markers.push(requirements)
    if (!hasProject) found.install.push("pip install -r requirements.txt")
  }
  if (hasPytest) found.markers.push(pytestIni)
  if (hasProject) {
    const runner = await pyRunner(dir, text)
    if (runner === "uv") found.install.push("uv sync")
    else if (runner === "poetry") found.install.push("poetry install")
    else found.install.push("pip install -e .")
    if (/\[build-system\]/.test(text)) found.commands.build.push(pyCommand(runner, "build"))
    if (hasPytest || /\[tool\.pytest\.ini_options\]/.test(text) || /pytest/.test(text))
      found.commands.test.push(pyCommand(runner, "pytest"))
    if (/\[tool\.ruff/.test(text) || (await existsFile(path.join(dir, "ruff.toml"))))
      found.commands.lint.push(pyCommand(runner, "ruff"))
    if (/\[tool\.mypy\]/.test(text)) found.commands.lint.push(pyCommand(runner, "mypy"))
    return
  }
  if (hasReq) {
    const req = await readText(requirements)
    if (/pytest/.test(req)) found.commands.test.push("pytest")
  } else if (hasPytest) found.commands.test.push("pytest")
}

async function inspectMake(dir: string, found: Found) {
  for (const name of ["Makefile", "makefile", "GNUmakefile"]) {
    const file = path.join(dir, name)
    if (!(await existsFile(file))) continue
    let text = ""
    try {
      text = await readText(file)
    } catch {
      found.unreadable.push(file)
      continue
    }
    found.ecosystems.add("make")
    found.markers.push(file)
    if (/^build\s*:/m.test(text)) found.commands.build.push("make build")
    if (/^test\s*:/m.test(text)) found.commands.test.push("make test")
    if (/^lint\s*:/m.test(text)) found.commands.lint.push("make lint")
    return
  }
}

async function inspectMaven(dir: string, found: Found) {
  const file = path.join(dir, "pom.xml")
  if (!(await existsFile(file))) return
  let text = ""
  try {
    text = await readText(file)
  } catch {
    found.unreadable.push(file)
    return
  }
  found.ecosystems.add("maven")
  found.markers.push(file)
  found.commands.build.push("mvn -q -DskipTests package")
  found.commands.test.push("mvn test")
  if (/maven-checkstyle-plugin|spotless-maven-plugin/.test(text)) found.commands.lint.push("mvn -q verify")
}

async function inspectGradle(dir: string, found: Found) {
  const wrapper = (await existsFile(path.join(dir, "gradlew"))) ? "./gradlew" : "gradle"
  const files = ["build.gradle", "build.gradle.kts", "settings.gradle", "settings.gradle.kts"]
  let hit = ""
  let text = ""
  for (const name of files) {
    const file = path.join(dir, name)
    if (!(await existsFile(file))) continue
    hit = file
    try {
      text += await readText(file)
    } catch {
      found.unreadable.push(file)
    }
  }
  if (!hit) return
  found.ecosystems.add("gradle")
  found.markers.push(hit)
  found.commands.build.push(`${wrapper} build`)
  found.commands.test.push(`${wrapper} test`)
  if (/checkstyle|spotless|ktlint/.test(text)) found.commands.lint.push(`${wrapper} check`)
}

async function inspectDotnet(dir: string, names: readonly string[], found: Found) {
  const project = names.find((name) => name.endsWith(".csproj") || name.endsWith(".sln") || name.endsWith(".fsproj"))
  if (!project) return
  found.ecosystems.add("dotnet")
  found.markers.push(path.join(dir, project))
  found.commands.build.push("dotnet build")
  found.commands.test.push("dotnet test")
}

async function inspectDir(dir: string, found: Found, names: readonly string[], scanRoot: string) {
  await inspectNode(dir, found, { workspaceMember: false, scanRoot })
  await inspectCargo(dir, found)
  const goWorkHere = names.includes("go.work")
  await inspectGo(dir, found, false)
  await inspectPython(dir, found)
  await inspectMake(dir, found)
  await inspectMaven(dir, found)
  await inspectGradle(dir, found)
  await inspectDotnet(dir, names, found)
  return goWorkHere
}

function inside(root: string, candidate: string) {
  const rel = path.relative(root, candidate)
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel))
}

async function walk(root: string, found: Found, skip: Set<string>, maxDirs: number) {
  const rootReal = await realpath(root)
  const queue = [rootReal]
  let seen = 0
  let capped = false
  while (queue.length) {
    const dir = queue.shift()
    if (!dir) break
    seen += 1
    if (seen > maxDirs) {
      capped = true
      break
    }
    let names: string[] = []
    try {
      names = await readdir(dir)
    } catch {
      continue
    }
    const goWorkHere = await inspectDir(dir, found, names, rootReal)
    for (const name of names) {
      if (skip.has(name) || name === "." || name === "..") continue
      const full = path.join(dir, name)
      let info
      try {
        info = await lstat(full)
      } catch {
        continue
      }
      if (info.isSymbolicLink()) {
        let real = ""
        try {
          real = await realpath(full)
        } catch {
          continue
        }
        if (!inside(rootReal, real)) continue
        try {
          info = await stat(full)
        } catch {
          continue
        }
      }
      if (!info.isDirectory()) continue
      if (goWorkHere && (await existsFile(path.join(full, "go.mod")))) continue
      queue.push(full)
    }
  }
  return capped
}

function finish(found: Found, skippedClones: string[], capped: boolean, elapsedMs: number): ProjectDetection {
  const commands = {
    build: unique(found.commands.build),
    test: unique(found.commands.test),
    lint: unique(found.commands.lint),
  }
  const markers = unique(found.markers)
  if (found.unreadable.length || found.conflicts.length) {
    const bits = [...found.conflicts, ...found.unreadable.map((file) => `could not read ${file}`)]
    return {
      status: "ambiguous",
      reason: `Detection was ambiguous, so the strict default is used. ${bits.join(". ")}.`,
      ecosystems: [...found.ecosystems],
      markers,
      commands: { build: [], test: [], lint: [] },
      install: unique(found.install),
      unclassified: unique(found.unclassified),
      unclassifiedCommands: unique(found.unclassifiedCommands),
      skippedClones,
      capped,
      elapsedMs,
    }
  }
  if (!markers.length) {
    return {
      status: "strict",
      reason: "No project markers were found, so the strict default is used.",
      ecosystems: [],
      markers: [],
      commands: { build: [], test: [], lint: [] },
      install: [],
      unclassified: [],
      unclassifiedCommands: [],
      skippedClones,
      capped,
      elapsedMs,
    }
  }
  return {
    status: "found",
    reason: `Found ${[...found.ecosystems].sort().join(", ")}.`,
    ecosystems: [...found.ecosystems].sort(),
    markers,
    commands,
    install: unique(found.install),
    unclassified: unique(found.unclassified),
    unclassifiedCommands: unique(found.unclassifiedCommands),
    skippedClones,
    capped,
    elapsedMs,
  }
}

/** Detect project type under root. Clone paths that already exist are scanned; missing ones are listed and skipped. */
export async function detectProject(root: string, opts: DetectOptions = {}): Promise<ProjectDetection> {
  const started = Date.now()
  const skip = new Set([...(opts.skipDirNames ?? []), ...DEFAULT_SKIP])
  const maxDirs = opts.maxDirs && opts.maxDirs > 0 ? opts.maxDirs : 2000
  const found = emptyFound()
  const skippedClones: string[] = []
  let rootReal = root
  try {
    rootReal = await realpath(root)
  } catch {
    return finish(found, opts.clonePaths ? [...opts.clonePaths] : [], false, Date.now() - started)
  }
  let capped = await walk(rootReal, found, skip, maxDirs)
  for (const clone of opts.clonePaths ?? []) {
    let cloneReal = ""
    try {
      cloneReal = await realpath(clone)
      if (!(await stat(cloneReal)).isDirectory()) throw new Error("not a directory")
    } catch {
      skippedClones.push(clone)
      continue
    }
    if (await walk(cloneReal, found, skip, maxDirs)) capped = true
  }
  return finish(found, skippedClones, capped, Date.now() - started)
}
