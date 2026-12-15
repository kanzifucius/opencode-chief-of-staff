import test from 'node:test'
import assert from 'node:assert/strict'
import { transition } from '../src/policy/workflow.ts'

const task = Object.freeze({ task: 'demo', status: 'running', updated: 'fixed', body: '# demo' })
const done = { type: 'run-finished', label: 'impl', claimed: 'done', reviewNow: false }
const close = { type: 'close', force: false }

test('review and interruption preserve execution, with repeatable decisions and no clock', () => {
  const review = transition(task, done, {})
  assert.deepEqual(review, transition(task, done, {}))
  assert.match(review.reasons[0], /review/)
  assert.equal(review.state.status, 'in-review')
  const paused = transition(review.state, { ...done, claimed: 'blocked' }, {})
  assert.equal(paused.state.execution, 'running')
  assert.equal(paused.state.status, 'blocked')
  const resumed = transition(paused.state, { type: 'patch', patch: { intervention: 'none' } }, {})
  assert.deepEqual(resumed.state, review.state)
  assert.equal(resumed.state.updated, task.updated)
  assert.deepEqual(resumed.effects, [{ type: 'persist' }])
  assert.deepEqual(transition(task, { ...done, label: 'pr' }, {}).effects, [])
})

test('close refusals preserve the input, explain recovery and schedule nothing', () => {
  const finished = { ...task, status: 'done', review: 'finished' }
  for (const [input, event, advice] of [
    [task, close, /Finish the work/],
    [{ ...task, reviewSpec: 'finished' }, close, /review\/standards|Finish the work/],
    [{ ...finished, findings: 'pending' }, close, /task_findings/],
    [finished, close, /task_verify/],
    [finished, { ...close, force: true, terminal: 'completed' }, /without force/],
  ]) {
    const result = transition(input, event, { reviewAxes: true })
    assert.equal(result.ok, false)
    assert.equal(result.state, input)
    assert.deepEqual(result.effects, [])
    assert.match(result.refusal, advice)
  }
  const verified = transition({ ...finished, verify: 'pass' }, close, {})
  assert.deepEqual(verified.effects, [{ type: 'close', terminal: 'completed' }])
  assert.equal(transition(finished, { ...close, force: true }, {}).effects[0].terminal, 'abandoned')
  const cancelled = transition(task, { type: 'close', force: true, terminal: 'cancelled' }, { reviewAxes: true })
  assert.equal(cancelled.ok, true)
  assert.deepEqual(cancelled.effects, [{ type: 'close', terminal: 'cancelled' }])
})
