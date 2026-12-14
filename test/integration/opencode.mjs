import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline'

const root = realpathSync(mkdtempSync(resolve(tmpdir(), 'chief-')))
const cwd = `${root}/home-repo`
const tree = `${cwd}/.chief/worktrees/worker`
const env = { PATH: process.env.PATH, HOME: root, TMPDIR: root }
const run = (cmd, ...args) => execFileSync(cmd, args, { cwd, env, encoding: 'utf8' }).trim()
let server
try {
  mkdirSync(cwd)
  console.log(run('opencode', '--version'))
  const archive = execFileSync('npm', ['pack', '--silent', '--ignore-scripts', '--pack-destination', root], { encoding: 'utf8' }).trim()
  run('tar', '-xf', `${root}/${archive}`, '-C', root)
  symlinkSync(resolve('node_modules'), `${root}/node_modules`)
  // Observe the host registry after the packaged transform, without replacing the SDK.
  mkdirSync(`${root}/probe`)
  writeFileSync(`${root}/probe/index.ts`, `
    import { Plugin } from '@opencode/plugin'
    import { writeFileSync } from 'node:fs'
    export default Plugin.define({ id: 'chief-probe', async setup(ctx) {
      const timer = setInterval(async () => {
        const tools = await ctx.tool.list()
        if (!tools.some(t => t.id === 'task_pr')) return
        clearInterval(timer)
        writeFileSync(ctx.location.directory + '/tools.json', JSON.stringify(tools.map(t => t.id)))
      }, 100)
      return () => clearInterval(timer)
    } })`)
  writeFileSync(`${cwd}/opencode.json`, JSON.stringify({ plugins: [`${root}/package`, `${root}/probe`] }))
  run('git', 'init', '-q')
  run('git', '-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-qm', 'fixture')
  run('git', 'worktree', 'add', '--detach', tree)
  server = spawn('opencode', ['serve', '--hostname', '127.0.0.1', '--port', '0'], { cwd, env, timeout: 60000, stdio: ['ignore', 'pipe', 'inherit'] })
  let url, password
  for await (const line of createInterface({ input: server.stdout })) {
    if (line.startsWith('server listening on ')) url = line.split(' ').at(-1)
    if (line.startsWith('server password ')) password = line.split(' ').at(-1)
    if (url && password) break
  }
  assert.ok(url && password, 'private server failed to start')
  async function api(path, body, directory = cwd) {
    const query = new URLSearchParams({ 'location[directory]': directory })
    const response = await fetch(`${url}/api/${path}?${query}`, {
      method: body ? 'POST' : 'GET', body: JSON.stringify(body),
      headers: { Authorization: `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}`, 'Content-Type': 'application/json' },
    })
    const text = await response.text()
    assert.ok(response.ok, `${path}: ${response.status} ${text.slice(0, 300)}`)
    return text && JSON.parse(text).data
  }
  const session = await api('session', {})
  assert.equal(session.location.directory, cwd)
  for (const directory of [cwd, tree]) {
    if (directory === tree) await api(`session/${session.id}/move`, { directory })
    await api('plugin', undefined, directory)
    for (let i = 0; i < 150 && !existsSync(`${directory}/tools.json`); i++) {
      await new Promise(r => setTimeout(r, 100))
    }
    const plugins = await api('plugin', undefined, directory)
    const plugin = plugins.find(p => p.id === 'opencode-chief-of-staff')
    assert.equal(plugin?.source.path, `${root}/package`)
    assert.equal(plugin?.features.tui, true)
    assert.equal(plugin?.state.status, 'active')
    const agents = await api('agent', undefined, directory)
    for (const id of ['chief', 'worker', 'reviewer']) assert.ok(agents.some(a => a.id === id), id)
    assert.ok(existsSync(`${directory}/tools.json`), `task_pr registry probe timed out in ${directory}`)
    const tools = JSON.parse(readFileSync(`${directory}/tools.json`))
    for (const id of ['task_open', 'task_pr']) assert.ok(tools.includes(id), `${id}: ${tools}`)
    const current = await api(`session/${session.id}`, undefined, directory)
    assert.equal(current.location.directory, directory)
    assert.equal(current.cost, 0)
  }
} finally {
  if (server?.kill()) await once(server, 'exit')
  rmSync(root, { recursive: true, force: true })
}
