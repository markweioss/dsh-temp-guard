/**
 * Temp-directory sweep test for dsh-temp-guard: a folder the model invented
 * under the unified temp directory (`_tmp/scratch/`) is moved into the
 * session's task directory at the end of the turn, so `_tmp/` only ever holds
 * task directories.
 * Run: node test/test-tmpsweep.mjs
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'

import { localDateStamp } from '../lib/taskDir.mjs'

const plugin = await import('../index.js')

const root = path.join(os.tmpdir(), `dsh-temp-guard-tmpsweep-${process.pid}`)
mkdirSync(path.join(root, '_tmp'), { recursive: true })

const listeners = new Map()
const session = { id: 'sess-tmpsweep', header: { cwd: root } }
const TITLE = '归位测试'

const ctx = {
  tools: { guard: () => () => {} },
  on: (event, fn) => {
    if (!listeners.has(event)) listeners.set(event, [])
    listeners.get(event).push(fn)
    return () => {}
  },
  effect: fn => {
    fn()
  },
  get: key => {
    if (key === 'sessionTitle') return { get: () => ({ title: TITLE }) }
    if (key === 'sandboxPolicy') return { resolve: () => ({ workspaceRoot: root }) }
    if (key === 'workingDirectory') return { get: () => root }
    return undefined
  },
  logger: { warn: () => {} },
}

plugin.apply(ctx, { get: () => ({}) })

const emit = event => {
  for (const fn of listeners.get('session/event') ?? []) fn(session, event)
}

emit({ type: 'turn/start' })
await new Promise(resolve => setTimeout(resolve, 50))

// The model invents its own folder under the unified temp directory.
mkdirSync(path.join(root, '_tmp', 'scratch'), { recursive: true })
writeFileSync(path.join(root, '_tmp', 'scratch', 'notes.txt'), 'x')
// A directory the user keeps on purpose must stay.
mkdirSync(path.join(root, '_tmp', 'archive-2026'), { recursive: true })
// A conforming task directory of another session must stay.
mkdirSync(path.join(root, '_tmp', '20260101_别人的任务'), { recursive: true })

emit({ type: 'turn/end' })
await new Promise(resolve => setTimeout(resolve, 300))

const taskDir = path.join(root, '_tmp', `${localDateStamp()}_${TITLE}`)
assert.equal(existsSync(path.join(root, '_tmp', 'scratch')), false, 'the invented folder must leave _tmp')
assert.equal(
  existsSync(path.join(taskDir, 'scratch', 'notes.txt')),
  true,
  'the files must land in the task directory',
)
assert.equal(existsSync(path.join(root, '_tmp', 'archive-2026')), true, 'kept names must stay')
assert.equal(
  existsSync(path.join(root, '_tmp', '20260101_别人的任务')),
  true,
  'other task directories must stay',
)

const entries = readdirSync(path.join(root, '_tmp'))
assert.deepEqual(
  entries.sort(),
  ['20260101_别人的任务', 'archive-2026', `${localDateStamp()}_${TITLE}`].sort(),
  `unexpected entries in _tmp: ${entries.join(',')}`,
)

rmSync(root, { recursive: true, force: true })
console.log('OK — dsh-temp-guard temp sweep test passed')
