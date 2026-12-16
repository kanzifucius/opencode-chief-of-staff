import { canLeaveActiveTasks, closureOutcome, delegationPatch, openingStatus } from '../src/policy/task-lifecycle.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { statusAfterRun, statusFromFacts } from '../src/store/task-domain.ts'

const clean = { exists: true, dirty: false, ahead: 1 }
const running = { status: 'running' }
test('delegation replaces waiting states; PR preserves them; force cannot complete', () => {
  assert.equal(openingStatus, 'queued')
  assert.deepEqual(delegationPatch(false, true), { status: 'in-review' })
  assert.deepEqual(delegationPatch(false, false), running)
  assert.deepEqual(delegationPatch(true, false), {})
  for (const status of ['queued', 'running', 'blocked', 'needs-decision', 'in-review']) {
    assert.equal(canLeaveActiveTasks(status, false), false)
    assert.equal(canLeaveActiveTasks(status, true), true)
  }
  assert.equal(canLeaveActiveTasks('done', false), true)
  assert.equal(closureOutcome(false), 'completed')
  assert.equal(closureOutcome(true), 'abandoned')
  assert.equal(closureOutcome(true, 'superseded'), 'superseded')
  assert.throws(() => closureOutcome(true, 'completed'))
  assert.throws(() => closureOutcome(false, 'done'))
})
test('requireReview cannot waive review or invalidate finished review', () => {
  for (const flag of [undefined, false, true]) {
    for (const review of [{}, { reviewStandards: 'finished' }, { review: 'finished' },
      { reviewStandards: 'finished', reviewSpec: 'finished' }]) {
      const task = { ...running, ...review }
      const expected = review.review || review.reviewSpec ? 'done' : 'in-review'
      assert.equal(statusAfterRun(task, 'done', 'impl', false, flag), expected)
      assert.equal(statusFromFacts(clean, { ...task, execution: 'done' }), expected)
    }
  }
})

test('review, decision, PR and refresh precedence', () => {
  const done = { status: 'done', review: 'finished' }
  assert.equal(statusAfterRun(running, 'done', 'review', true), 'done')
  assert.equal(statusAfterRun(running, 'needs-decision', 'impl', false), 'needs-decision')
  assert.equal(statusAfterRun(done, 'needs-decision', 'review', false), 'in-review')
  assert.equal(statusAfterRun(done, 'blocked', 'review', true), 'blocked')
  assert.equal(statusAfterRun(running, 'blocked', 'pr', false), 'running')
  assert.equal(statusFromFacts(clean, { ...done, label: 'pr', intervention: 'blocked' }), 'done')
  assert.equal(statusFromFacts({ ...clean, exists: false }, { ...done, intervention: 'blocked' }), 'queued')
  assert.equal(statusFromFacts({ ...clean, dirty: true }, { ...done, execution: 'done' }), 'running')
})
