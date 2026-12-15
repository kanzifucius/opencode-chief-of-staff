import assert from 'node:assert/strict'
import { appendFile, readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { fullHost } from './harness.mjs'
import { openStore } from '../src/store/paths.ts'
import { upsertTask } from '../src/store/tasks.ts'
import { syncSessionChecklist } from '../src/store/sessions.ts'

test('peer checklist writers retain completions, latest tasks and manual spacing', async () => {
  const h = await fullHost()
  const session = 'ses_peer'
  await h.briefEnsure({ title: 'Peer', session })
  const stores = [0, 1].map(() => openStore(h.home, h.stateDir))
  const path = stores[0].file('sessions', session, 'brief.md')
  const notes = '## Notes\nFirst\n\n\nLast\n'
  await appendFile(path, `\n${notes}`)
  await Promise.all(stores.flatMap((store, i) => [
    upsertTask(store, `live${i}`, { title: `Latest ${i}`, briefSession: session }),
    syncSessionChecklist(store, session, { closing: { id: `old${i}`, title: 'Done', open: false } }),
  ]))
  const first = await syncSessionChecklist(stores[0], session)
  assert.deepEqual(first.tasks.map(t => t.id).sort(), ['live0', 'live1', 'old0', 'old1'])
  assert.ok((await readFile(path, 'utf8')).endsWith(notes))
  assert.equal((await syncSessionChecklist(stores[1], session)).body, first.body)
})
