import { git } from "./paths.ts"

async function treeOf(clone: string, ref: string) {
  return git(clone, "rev-parse", "--verify", "--quiet", `${ref}^{tree}`).catch(() => "")
}

async function historyHasTree(clone: string, ref: string, tree: string, branch: string) {
  const tip = await git(clone, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`).catch(() => "")
  if (!tip) return false
  const branchTip = await git(clone, "rev-parse", "--verify", "--quiet", `${branch}^{commit}`).catch(() => "")
  // Do not treat the task branch's own history as the landed base.
  if (branchTip && tip === branchTip) return false
  const trees = await git(clone, "log", "--format=%T", ref).catch(() => "")
  return trees.split("\n").includes(tree)
}

// True when git already counts the branch as merged, or when a squash merge left that tree on the base.
// `git branch --merged` only sees ancestor commits, so a squash-merged branch fails that check even after main is pulled.
export async function branchLanded(clone: string, branch: string, base?: string) {
  const merged = (await git(clone, "branch", "--merged").catch(() => ""))
    .split("\n")
    .map((line) => line.replace(/^[*+]?\s+/, "").trim())
    .includes(branch)
  if (merged) return true
  const branchTree = await treeOf(clone, branch)
  if (!branchTree) return false
  const refs: string[] = []
  if (base) refs.push(base)
  const origin = await git(clone, "symbolic-ref", "--short", "refs/remotes/origin/HEAD").catch(() => "")
  if (origin) refs.push(origin)
  refs.push("origin/main", "origin/master", "main", "master")
  const seen = new Set<string>()
  for (const ref of refs) {
    if (seen.has(ref)) continue
    seen.add(ref)
    if (await historyHasTree(clone, ref, branchTree, branch)) return true
  }
  return false
}

// A deleted local branch counts as landed, matching task_close. A missing clone does not.
export async function branchGoneOrLanded(clone: string, branch: string, base?: string) {
  if (!(await git(clone, "rev-parse", "--git-dir").then(() => true, () => false))) return false
  const hasBranch = await git(clone, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`).then(() => true, () => false)
  return !hasBranch || branchLanded(clone, branch, base)
}
