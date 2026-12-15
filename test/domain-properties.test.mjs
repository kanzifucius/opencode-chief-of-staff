import assert from 'node:assert/strict'
import test from 'node:test'
import { transition } from '../src/policy/workflow.ts'
import { blockedByCycle } from '../src/store/task-domain.ts'
import { upsertSessionSpend } from '../src/store/cost.ts'

function generated(name, check) {
  test(name, () => {
    for (let seed = 1; seed <= 64; seed++) {
      let state = Math.imul(seed, 0x9e3779b9)
      const pick = n => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0
        return Math.floor(n * state / 2 ** 32)
      }
      try { check(pick) } catch (error) {
        throw new Error(`${name}: seed ${seed}: ${error.message}`, { cause: error })
      }
    }
  })
}

generated('replacement edges detect any reachable dependency cycle', pick => {
  const ids = Array.from({ length: 2 + pick(8) }, (_, i) => `t-${i}`)
  const edges = () => ids.filter(() => !pick(4))
  const files = ids.map(task => ({ task, blockedBy: edges() }))
  const target = pick(ids.length)
  const replacement = edges()
  // Transitive closure includes unrelated cycles but no implicit self edges.
  const reach = files.map(({ blockedBy }, i) => ids.map(id => (i === target ? replacement : blockedBy).includes(id)))
  for (const k of ids.keys()) for (const row of reach) {
    if (row[k]) for (const j of ids.keys()) row[j] ||= reach[k][j]
  }
  const cyclic = reach[target].some((reachable, i) => reachable && reach[i][i])
  assert.equal(blockedByCycle(ids[target], replacement, files), cyclic)
})

generated('duplicate cumulative spend snapshots count only the latest per child', pick => {
  const latest = new Map()
  let spend
  for (let step = 0; step < 16; step++) {
    const id = `child-${pick(4)}`
    const cost = pick(32)
    const input = pick(1000)
    const observation = { cost, tokens: { input, output: 0, reasoning: 0, cache: { read: 0, write: 0 } } }
    latest.set(id, { cost, input })
    spend = upsertSessionSpend(spend, id, observation)
    assert.deepEqual(upsertSessionSpend(spend, id, observation), spend)
    const sum = key => [...latest.values()].reduce((total, child) => total + child[key], 0)
    assert.equal(spend.cost, sum('cost'))
    assert.equal(spend.tokens.input, sum('input'))
  }
})

generated('run histories cannot bypass closure gates or force completion', pick => {
  let task = { task: 'demo', updated: 'fixed', body: '', status: 'running' }
  for (let step = 0; step < 12; step++) {
    const reviewed = !!pick(2)
    const pending = !pick(3)
    const verified = !!pick(2)
    const patch = { review: reviewed ? 'finished' : undefined, findings: pending ? 'pending' : 'none', verify: verified ? 'pass' : 'fail' }
    task = transition(task, { type: 'patch', patch }, {}).state
    const claimed = pick(3) ? 'done' : 'blocked'
    task = transition(task, { type: 'run-finished', label: 'impl', claimed, reviewNow: false }, {}).state
    const done = reviewed && claimed === 'done'
    assert.equal(task.status, claimed === 'blocked' ? 'blocked' : done ? 'done' : 'in-review')
    const force = !!pick(2)
    const terminal = pick(2) ? 'completed' : undefined
    const result = transition(Object.freeze(task), { type: 'close', force, terminal }, {})
    // Force without a terminal abandons and skips finish gates. Completed still needs them.
    const abandoned = force && !terminal
    const invalid = force && terminal === 'completed'
    const allowed = invalid ? false : abandoned ? true : reviewed && !pending && done && verified
    assert.equal(result.ok, allowed)
    assert.equal(result.state, task)
    assert.deepEqual(
      result.effects,
      allowed ? [{ type: 'close', terminal: abandoned ? 'abandoned' : 'completed' }] : [],
    )
    if (allowed) break
  }
})
