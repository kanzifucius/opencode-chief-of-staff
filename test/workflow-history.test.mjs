import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { independentStores } from './harness.mjs'
import { appendEvent, workflowEvents } from '../src/store/events.ts'
import { resolveConfig } from '../src/config/resolve.ts'
import { openStore } from '../src/store/paths.ts'
import { archiveTask } from '../src/store/history.ts'
import { upsertTask } from '../src/store/tasks.ts'
import { routeRun, bindRun, observeRun, submitRun } from '../src/store/runs.ts'

const entry = { actor: 'chief', task: 'demo', kind: 'lifecycle', action: 'created', reasons: ['queued'] }

test('independent writers publish once per identity and ignore interrupted staging files', async () => {
  const { left, right, reopen } = await independentStores()
  const writes = await Promise.all(Array.from({ length: 30 }, (_, i) =>
    appendEvent(i % 2 ? left : right, entry, String(i % 15))))
  assert.equal(writes.filter(write => write.duplicate).length, 15)
  // Leftover interrupted staging beside SQLite must not break event listing.
  await mkdir(left.file('events'), { recursive: true })
  await writeFile(left.file('events', '.interrupted.tmp'), '{')
  await appendEvent(right, entry)
  const events = await workflowEvents(reopen())
  assert.equal(new Set(events.map(event => event.eventId)).size, 16)
  assert.ok(events.every(event => Number.isFinite(Date.parse(event.timestamp))))
})

test('task, route, review and closure survive retries with reasons and identities', async () => {
  const { left: store, reopen } = await independentStores()
  const ref = 'cos-12345678'
  await upsertTask(store, 'demo', { status: 'queued' })
  await routeRun(store, ref, { parent: 'parent', task: 'demo', label: 'review/spec' }, 'reviewer', 'a/model', 'independent reviewer')
  await bindRun(store, ref, 'child')
  const task = await upsertTask(store, 'demo', { reviewSpec: 'passed' }, { event: { actor: 'child', runId: ref } })
  for (let i = 0; i < 2; i++) {
    await observeRun(store, ref, 'child', { outcome: 'passed' })
    await archiveTask(store, task, 'cancelled', 'Scope changed')
  }
  const events = await workflowEvents(reopen(), 'demo')
  assert.ok(events.every(event => /^[a-f0-9]{64}$/.test(event.eventId) && Number.isFinite(Date.parse(event.timestamp))
    && event.actor && event.task === 'demo' && event.reasons.length))
  assert.deepEqual([...new Set(events.map(event => event.kind))].sort(), ['lifecycle', 'review', 'routing'])
  assert.equal(events.filter(e => e.action === 'finished').length, 1)
  assert.equal(events.filter(e => e.action === 'cancelled').length, 1)
  assert.ok(events.some(e => e.kind === 'routing' && e.actor === 'parent' && e.runId === ref && e.reasons.includes('independent reviewer')))
  assert.ok(events.some(e => e.kind === 'lifecycle' && e.action === 'started' && e.actor === 'child' && e.runId === ref))
  assert.ok(events.some(e => e.actor === 'child' && e.runId === ref && e.kind === 'review' && e.reasons.join().includes('reviewSpec')))
  assert.ok(events.some(e => e.reasons.includes('Scope changed')))
})

test('a missing route, start, or submit event is republished once on retry', async () => {
  const { left: store } = await independentStores()
  const ref = 'cos-12345678'
  const job = { parent: 'parent', task: 'demo', label: 'impl' }
  const result = { status: 'done', summary: 'Shipped', evidence: [], changedFiles: [], issues: [] }
  await routeRun(store, ref, job, 'worker', 'a/model', 'first note')
  await bindRun(store, ref, 'child')
  await submitRun(store, 'child', 'demo', result, '# report\n')
  for (const event of await workflowEvents(store, 'demo')) await store.remove('events', event.eventId)
  await assert.rejects(routeRun(store, ref, job, 'worker', 'a/model', 'first note'), /already exists/)
  await bindRun(store, ref, 'child')
  assert.match(await submitRun(store, 'child', 'demo', result, '# report\n'), /Already submitted/)
  const events = await workflowEvents(store, 'demo')
  assert.equal(events.filter(event => event.action === 'routed' && event.reasons.includes('first note')).length, 1)
  assert.equal(events.filter(event => event.action === 'started' && event.actor === 'child').length, 1)
  assert.equal(events.filter(event => event.action === 'submitted' && event.reasons.includes('Shipped')).length, 1)
  assert.equal((await store.load('runs', ref)).duplicatePrompts, 1)
})

test('expiry is opt-in and leaves run records and terminal archives alone', async () => {
  const { left } = await independentStores()
  const old = { ...entry, eventId: 'a'.repeat(64), timestamp: '2000-01-01T00:00:00.000Z' }
  const run = { runId: 'cos-abcdef01', task: 'demo', outcome: 'passed' }
  await left.save('events', old.eventId, old)
  await left.save('history', 'archive', old)
  await left.save('runs', run.runId, run)
  await appendEvent(left, entry)
  assert.equal((await workflowEvents(left)).length, 2)
  const cfg = resolveConfig({ features: { historyDays: 7 } })
  await appendEvent(openStore(left.home, left.stateDir, cfg.historyDays), entry)
  assert.equal(await left.load('events', old.eventId), undefined)
  assert.deepEqual(await left.load('history', 'archive'), old)
  assert.deepEqual(await left.load('runs', run.runId), run)
  assert.equal((await workflowEvents(left)).length, 2)
})

test('a duplicate publish keeps the original event and still expires old ones', async () => {
  const { left } = await independentStores()
  const kept = await appendEvent(left, entry, 'same')
  const original = await left.load('events', kept.eventId)
  const old = { ...entry, eventId: 'b'.repeat(64), timestamp: '2000-01-01T00:00:00.000Z' }
  await left.save('events', old.eventId, old)
  const again = await appendEvent(openStore(left.home, left.stateDir, 7), { ...entry, reasons: ['replaced'] }, 'same')
  assert.equal(again.duplicate, true)
  assert.equal(again.eventId, kept.eventId)
  assert.deepEqual(await left.load('events', kept.eventId), original)
  assert.equal(await left.load('events', old.eventId), undefined)
})

test('historyDays stays off unless features sets a positive whole number', () => {
  assert.equal(resolveConfig({}).historyDays, 0)
  assert.equal(resolveConfig({ features: { historyDays: 0 } }).historyDays, 0)
  assert.equal(resolveConfig({ features: { historyDays: -2 } }).historyDays, 0)
  assert.equal(resolveConfig({ features: { historyDays: 2.5 } }).historyDays, 0)
  assert.equal(resolveConfig({ features: { historyDays: '6' } }).historyDays, 0)
  const warnings = []
  assert.equal(resolveConfig({ historyDays: 6 }, { warn: (message) => warnings.push(message) }).historyDays, 0)
  assert.equal(warnings.length, 1)
  assert.equal(resolveConfig({ features: { historyDays: 6 }, historyDays: 1 }, { warn: () => {} }).historyDays, 6)
})
