import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { fullHost } from './harness.mjs'
import { openStore } from '../src/store/paths.ts'
import { decideSessionBrief } from '../src/store/sessions.ts'

test('concurrent brief_decide calls from separate stores keep every decision', async () => {
  const h = await fullHost()
  const session = 'ses_lock'
  await h.briefEnsure({ title: 'Lock', session })
  const stores = [0, 1, 2, 3].map(() => openStore(h.home, h.stateDir))
  await Promise.all(stores.map((store, i) =>
    decideSessionBrief(store, session, { question: `Q${i}`, answer: `A${i}`, date: '2026-12-15' })))
  const text = await readFile(stores[0].file('sessions', session, 'brief.md'), 'utf8')
  for (let i = 0; i < 4; i++) assert.match(text, new RegExp(`Q${i}\\. A${i}\\.`))
  const numbers = [...text.matchAll(/^D(\d+):/gm)].map(m => m[1]).sort()
  assert.deepEqual(numbers, ['1', '2', '3', '4'])
})
