import assert from "node:assert/strict"
import test from "node:test"
import "./harness.mjs"
const { PUSH, protectedChiefPath } = await import("../src/hooks/before.ts")

test("push guard catches quoted, wrapped and option forms", () => {
  for (const c of ["git push", "git -C repo push", "git -C 'a b' push origin x", `sh -c 'git push'`, "echo hi && git push", "git --git-dir=x push", "$(git push)"])
    assert.ok(PUSH.test(c), c)
  for (const c of ["git stash push", "git status", "echo git pushed"]) assert.ok(!PUSH.test(c), c)
})

test("protected chief paths are normalised before matching", () => {
  const store = { stateDir: "/h/.chief" }
  const cfg = { wikiPath: "/h/wiki", areaRoot: "/h/areas" }
  assert.ok(protectedChiefPath(store, cfg, "/h/src/../.chief/x.md"))
  assert.ok(protectedChiefPath(store, cfg, "/h/wiki/a.md"))
  assert.ok(!protectedChiefPath(store, cfg, "/h/src/a.ts"))
})
