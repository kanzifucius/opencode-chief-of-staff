import test from 'node:test'
import assert from 'node:assert/strict'
import { completionBlock, recordCompletion } from '../src/policy/completion.ts'

test('only independent current review checks cover stable IDs alongside policy', () => {
  const task = { task: 'demo', ac: '@criteria: A: saves | B: loads' }
  const checks = ['A: saves', 'B: loads'].map(name => ({ kind: 'criterion', name, outcome: 'passed' }))
  function submit(label, items = checks) {
    task.completionRuns = recordCompletion(task.completionRuns, { label, runId: label }, items)
  }
  submit('impl')
  submit('review/standards')
  assert.match(completionBlock(task), /A, B/)
  submit('review/spec', [...checks, { ...checks[1], outcome: 'failed' }])
  assert.match(completionBlock(task), /Pending criteria: B\./)
  submit('review/spec')
  task.ac = '@criteria: B: loads | A: saves'
  assert.equal(completionBlock(task), undefined)
  assert.match(completionBlock(task, { implementation: { low: [{ kind: 'tests', name: 'suite' }] } }), /suite/)
  task.ac = '@criteria: B: reloads | A: saves'
  assert.match(completionBlock(task), /Pending criteria: B\./)
  task.ac = '@criteria: A: saves | A: loads'
  assert.match(completionBlock(task), /unique/)
  task.ac = '@criteria: A: saves'
  submit('impl')
  assert.match(completionBlock(task), /Pending criteria: A/)
  submit('review')
  assert.equal(completionBlock(task), undefined)
  assert.equal(completionBlock({ task: 'legacy', ac: 'WHEN saved SHALL persist' }), undefined)
})
