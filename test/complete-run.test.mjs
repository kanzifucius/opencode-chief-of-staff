import { resolveConfig } from '../src/config/resolve.ts'
import { completionBlock, recordCompletion } from '../src/policy/completion.ts'
import { completionEvidence, missingEvidence } from '../src/policy/evidence.ts'
import test from 'node:test'
import { readFile, writeFile } from 'node:fs/promises'
import { submitTool } from '../src/tools/submit.ts'
import { findingsTool } from '../src/tools/findings.ts'
import { transition } from '../src/policy/workflow.ts'
import assert from 'node:assert/strict'
import { independentStores } from './harness.mjs'
import { completeRun } from '../src/application/complete-run.ts'
import { routeRun, bindRun, runForSession } from '../src/store/runs.ts'
import { loadTask, upsertTask } from '../src/store/tasks.ts'
import { reportPath } from '../src/store/layout.ts'

async function fixture(label) {
  const { left: store } = await independentStores()
  await upsertTask(store, 'demo', { status: 'running' })
  await routeRun(store, 'cos-12345678', { task: 'demo', label }, 'agent', 'a/one')
  const job = await bindRun(store, 'cos-12345678', 'child')
  return { store, job, here: store.home, sessionID: 'child', steersSoFar: 0,
    listed: [{ providerID: 'a', id: 'one' }, { providerID: 'b', id: 'two' }],
    cfg: { continuation: true, continuationRetries: 2, strictActual: 'flag' } }
}

const payload = { task: 'demo', status: 'done', summary: 'Fixed', evidence: ['Tests passed'], changedFiles: ['a.ts'], issues: [] }

test('checks belong to the bound run and cannot impersonate host observations', async () => {
  const input = await fixture('review/spec')
  const submit = checks => submitTool(input.store).execute({ ...payload, checks }, input)
  const checks = ['tests', 'types', 'criterion', 'manual', 'revision', 'review'].map(kind => ({ kind, name: 'spec', outcome: 'passed' }))
  await assert.rejects(submit([{ ...checks[0], source: 'observed' }]), /Invalid/)
  await submit([...checks, { ...checks[0], outcome: 'failed' }])
  await completeRun(input)
  const run = await runForSession(input.store, 'child')
  const required = checks.map(({ kind, name }) => ({ kind, name, source: 'reported' }))
  const observed = kind => ({ kind, name: 'spec', source: 'observed' })
  assert.deepEqual(missingEvidence(run, [...required, observed('review'), observed('tests')]), [
    'demo/cos-12345678: reported tests (spec) failed.', 'demo/cos-12345678: observed tests (spec) missing.',
  ])
  assert.deepEqual(completionEvidence({ ...run, result: payload, reviewRevision: 'abc', outcome: undefined }), [
    { task: 'demo', runId: run.runId, source: 'observed', kind: 'revision', name: 'abc', outcome: 'passed' },
  ])
})

test('parallel reviews retain separate findings and replay preserves resolutions', async () => {
  const first = await fixture('review/spec')
  const { store } = first
  await routeRun(store, 'cos-87654321', { task: 'demo', label: 'review/standards' }, 'agent', 'a/one')
  const second = { ...first, sessionID: 'other', job: await bindRun(store, 'cos-87654321', 'other') }
  await Promise.all([first, second].map(async input => {
    await submitTool(store).execute({ ...payload, issues: ['mandatory | input | a.ts:2 | Empty value'] }, input)
    await completeRun(input)
  }))
  const tool = findingsTool({ reviewAxes: true }, store)
  const list = async () => JSON.parse((await tool.execute({ task: 'demo' })).content)
  const [one, two] = await list()
  assert.notEqual(one.id, two.id)
  assert.equal(one.location, 'a.ts:2')
  assert.equal(one.category, 'input')
  const resolve = (findingId, resolution, reason) => tool.execute({ task: 'demo', findingId, resolution, reason })
  await resolve(one.id, 'fixed')
  await assert.rejects(resolve(two.id, 'exception', '  '), /reason/)
  const close = async () => transition(await loadTask(store, 'demo'), { type: 'close', force: false }, { reviewAxes: true })
  assert.match((await close()).refusal, /mandatory|finished review|not done/)
  await resolve(two.id, 'exception', 'Excluded by scope')
  await Promise.all([completeRun(first), completeRun(second)])
  assert.deepEqual((await list()).map(f => [f.resolution, f.reason]), [['fixed', undefined], ['exception', 'Excluded by scope']])
  assert.match((await close()).refusal, /finished review|not done/)
})

test('aggregate clearance cannot complete a review with an open mandatory issue', async () => {
  const input = await fixture('review')
  await submitTool(input.store).execute({ ...payload, issues: ['Missing check', 'advisory | style | a:3 | Rename'] }, input)
  await completeRun(input)
  const tool = findingsTool({}, input.store)
  await tool.execute({ task: 'demo', findings: 'none' })
  const task = await loadTask(input.store, 'demo')
  assert.equal(task.status, 'in-review')
  await tool.execute({ task: 'demo', findingId: task.reviewFindings[0].id, resolution: 'fixed' })
  assert.equal((await loadTask(input.store, 'demo')).status, 'done')
})

test('submission validates fields and binds only the calling child to its task', async () => {
  const input = await fixture('impl')
  const tool = submitTool(input.store)
  await assert.rejects(tool.execute(payload, { sessionID: 'other' }), /routed/)
  for (const bad of [{ task: 'other' }, { status: 'ok' }, { summary: ' ' }, { evidence: [2] },
    { changedFiles: ['a\nb'] }, { issues: 'none' }, { runId: 'cos-12345678' }]) {
    await assert.rejects(tool.execute({ ...payload, ...bad }, input))
  }
  assert.equal((await runForSession(input.store, 'child')).result, undefined)
})

test('concurrent retries preserve one result and idle applies review policy despite later Markdown', async () => {
  const input = await fixture('impl')
  const tool = submitTool(input.store)
  const replies = await Promise.all([tool.execute(payload, input), tool.execute(payload, input)])
  assert.equal(replies.filter(r => r.content.startsWith('Already')).length, 1)
  await assert.rejects(tool.execute({ ...payload, status: 'blocked' }, input), /Conflicting/)
  const path = await reportPath(input.store, 'demo')
  assert.match(await readFile(path, 'utf8'), /status: done.*Fixed.*Tests passed.*a\.ts/s)
  await writeFile(path, 'status: blocked')
  await completeRun(input)
  assert.equal((await loadTask(input.store, 'demo')).status, 'in-review')
  assert.equal((await runForSession(input.store, 'child')).result.status, 'done')
})

test('Markdown fallback completes a run and refuses late submission', async () => {
  const input = await fixture('impl')
  const { mkdir } = await import('node:fs/promises')
  const path = await reportPath(input.store, 'demo')
  await mkdir(input.store.file('sessions', '_unbound', 'reports'), { recursive: true })
  await writeFile(path, 'status: blocked')
  await completeRun(input)
  assert.equal((await loadTask(input.store, 'demo')).status, 'blocked')
  await assert.rejects(submitTool(input.store).execute(payload, input), /finished/)
})

test('strict certification stops continuation from the committed intervention', async () => {
  const input = await fixture('impl')
  const { decision } = await completeRun({ ...input, actual: 'b/two' })
  assert.equal(decision.action, 'skip')
  assert.equal((await loadTask(input.store, 'demo')).status, 'needs-decision')
  assert.equal((await runForSession(input.store, 'child')).outcome, 'needs-decision')
})

test('replayed review updates spend without reopening findings or changing certification', async () => {
  const input = await fixture('review')
  input.cfg.continuation = false
  await completeRun({ ...input, actual: 'a/one', info: { cost: 1 } })
  await upsertTask(input.store, 'demo', { findings: 'none' })
  await completeRun({ ...input, actual: 'b/two', info: { cost: 3 } })
  const task = await loadTask(input.store, 'demo')
  assert.equal(task.findings, 'none')
  assert.equal(task.modelActual, 'a/one')
  assert.equal(task.spend.cost, 3)
  const run = await runForSession(input.store, 'child')
  assert.equal(run.duplicateIdles, 1)
  assert.equal(run.spend.cost, 3)
})

const baseline = { kind: 'criterion', name: 'acceptance' }
const extra = { kind: 'manual', name: 'risk assessment' }

test('category policies add high stakes checks and retain independent review evidence', () => {
  for (const [label, category] of Object.entries({ 'impl/normal': 'implementation', escalate: 'bug',
    lookup: 'research', docs: 'documentation', design: 'design', 'review/spec': 'review' })) {
    const requirements = { [category]: { low: [baseline], high: [extra] } }
    const rules = resolveConfig({ completion: { requirements } }).completionRequirements
    const job = { label, runId: 'cos-12345678' }
    const task = { task: 'demo', kind: category === 'bug' ? 'bug' : undefined }
    assert.equal(completionBlock(task, rules), undefined)
    task.completionRuns = recordCompletion(undefined, job, [{ ...baseline, outcome: 'passed' }])
    assert.equal(completionBlock(task, rules), undefined)
    task.stakes = 'high'
    assert.match(completionBlock(task, rules), /risk assessment.*missing.*task_submit/)
    task.completionRuns = recordCompletion(task.completionRuns, { label: 'review/standards', runId: 'cos-87654321' }, [])
    assert.match(completionBlock(task, rules), /cos-12345678/)
  }
})

test('a passing spec report fills criterion checks when task_submit omits them', async () => {
  const input = await fixture('review/spec')
  await upsertTask(input.store, 'demo', { ac: '@criteria: A: saves | B: loads', status: 'in-review' })
  await completeRun({ ...input, output: 'Verdict: passed\n- A: saves — passed\n- B: loads — passed (saved the form)\n' })
  const task = await loadTask(input.store, 'demo')
  assert.deepEqual(task.completionRuns.spec.result.checks, [
    { kind: 'criterion', name: 'A: saves', outcome: 'passed' },
    { kind: 'criterion', name: 'B: loads', outcome: 'passed' },
  ])
  assert.equal(completionBlock(task), undefined)
})

test('a non-passing spec report does not copy criterion marks', async () => {
  const input = await fixture('review/spec')
  await upsertTask(input.store, 'demo', { ac: '@criteria: A: saves', status: 'in-review' })
  await completeRun({ ...input, output: 'Verdict: changes-requested\n- A: saves — passed\n' })
  const task = await loadTask(input.store, 'demo')
  assert.equal(task.completionRuns.spec.result.checks, undefined)
  assert.match(completionBlock(task), /Pending criteria: A/)
})

test('task_submit checks win when the spec report disagrees', async () => {
  const input = await fixture('review/spec')
  await upsertTask(input.store, 'demo', { ac: '@criteria: A: saves', status: 'in-review' })
  await submitTool(input.store).execute({
    ...payload, checks: [{ kind: 'criterion', name: 'A: saves', outcome: 'failed' }],
  }, input)
  await completeRun({ ...input, output: 'Verdict: passed\n- A: saves — passed\n' })
  const task = await loadTask(input.store, 'demo')
  assert.equal(task.completionRuns.spec.result.checks[0].outcome, 'failed')
  assert.match(completionBlock(task), /Pending criteria: A/)
})

test('a failed requirement survives reload and prevents an otherwise finished run', async () => {
  const input = await fixture('impl/low')
  input.cfg.completionRequirements = { implementation: { low: [baseline] } }
  await upsertTask(input.store, 'demo', { review: 'finished' })
  await submitTool(input.store).execute({ ...payload, checks: [{ ...baseline, outcome: 'failed' }] }, input)
  const { activity } = await completeRun(input)
  const saved = await loadTask(input.store, 'demo')
  assert.notEqual(saved.status, 'done')
  const reason = completionBlock(saved, input.cfg.completionRequirements)
  assert.match(reason, /acceptance.*failed.*impl\/low/)
  assert.ok(activity.includes(reason))
  assert.equal(completionBlock(saved), undefined)
})
