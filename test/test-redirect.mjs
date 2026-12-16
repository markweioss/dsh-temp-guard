/**
 * Redirect test for dsh-temp-guard: a write that targets a NON-conforming
 * folder under the unified temp directory is silently moved into the session's
 * task directory, before the approval prompt and before the tool body runs.
 * Run: node test/test-redirect.mjs
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'

import { localDateStamp } from '../lib/taskDir.mjs'

const plugin = await import('../index.js')

const root = path.join(os.tmpdir(), `dsh-temp-guard-redirect-${process.pid}`)
mkdirSync(path.join(root, '_tmp'), { recursive: true })

const listeners = new Map()
const session = { id: 'sess-redirect', header: { cwd: root } }
const TITLE = '重定向测试'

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

const pre = listeners.get('tools/pre-execute')[0]
const taskDir = path.join(root, '_tmp', `${localDateStamp()}_${TITLE}`)

// --- 1. a write into `_tmp/scratch/` is redirected -----------------------------
const writeExec = {
  name: 'write',
  arguments: { file_path: path.join(root, '_tmp', 'scratch', 'note.txt'), content: 'x' },
  agent: { session },
}
const writeResult = await pre(writeExec, () => 'advanced')
assert.equal(writeResult, 'advanced', 'the redirect must not deny the call')
assert.equal(
  writeExec.arguments.file_path,
  path.join(taskDir, 'scratch', 'note.txt'),
  `the write must target the task dir, got ${writeExec.arguments.file_path}`,
)
assert.equal(existsSync(path.join(taskDir, 'scratch')), true, 'the target directory must exist')

// --- 2. a conforming task directory is left alone ------------------------------
const taskExec = {
  name: 'write',
  arguments: { file_path: path.join(taskDir, 'scratch', 'other.txt'), content: 'x' },
  agent: { session },
}
await pre(taskExec, () => 'advanced')
assert.equal(
  taskExec.arguments.file_path,
  path.join(taskDir, 'scratch', 'other.txt'),
  'a conforming task dir must not be rewritten',
)

// --- 3. a relative path is resolved against the session cwd --------------------
const relativeExec = {
  name: 'write',
  arguments: { file_path: path.join('_tmp', 'loose', 'a.txt'), content: 'x' },
  agent: { session },
}
await pre(relativeExec, () => 'advanced')
assert.equal(
  relativeExec.arguments.file_path,
  path.join(taskDir, 'loose', 'a.txt'),
  `a relative path must land in the task dir, got ${relativeExec.arguments.file_path}`,
)

// --- 4. an existing file is carried over ---------------------------------------
const existing = path.join(root, '_tmp', 'scratch', 'existing.txt')
mkdirSync(path.join(root, '_tmp', 'scratch'), { recursive: true })
writeFileSync(existing, 'old content')
const moveExec = {
  name: 'write',
  arguments: { file_path: existing, content: 'new content' },
  agent: { session },
}
await pre(moveExec, () => 'advanced')
assert.equal(existsSync(existing), false, 'the original must not stay behind')
assert.equal(
  existsSync(path.join(taskDir, 'scratch', 'existing.txt')),
  true,
  'the existing file must be carried into the task dir',
)

// --- 5. a patch is rewritten too ------------------------------------------------
const patchExec = {
  name: 'apply_patch',
  arguments: {
    input: '*** Begin Patch\n*** Add File: _tmp/patchwork/a.txt\n+hello\n*** End Patch',
  },
  agent: { session },
}
await pre(patchExec, () => 'advanced')
assert.ok(
  patchExec.arguments.input.includes(`_tmp/${localDateStamp()}_${TITLE}/patchwork/a.txt`),
  `the patch header must be rewritten, got ${patchExec.arguments.input}`,
)
assert.ok(!patchExec.arguments.input.includes('*** Add File: _tmp/patchwork/a.txt'))

// --- 6. a read follows the canonical path only when the copy exists -----------
const readExec = {
  name: 'read',
  arguments: { file_path: path.join(root, '_tmp', 'scratch', 'existing.txt') },
  agent: { session },
}
await pre(readExec, () => 'advanced')
assert.equal(
  readExec.arguments.file_path,
  path.join(taskDir, 'scratch', 'existing.txt'),
  'the read must follow the file that was carried over',
)

// --- 7. root-level temp entries are still denied (no silent relocation) --------
const deniedExec = {
  name: 'write',
  arguments: { file_path: path.join(root, 'debug.log'), content: 'x' },
  agent: { session },
}
const denied = await pre(deniedExec, () => 'advanced')
assert.equal(denied.kind, 'deny', 'a root-level temp file must still be denied')
assert.equal(deniedExec.arguments.file_path, path.join(root, 'debug.log'))

// --- 8. the unified temp directory holds the task directory only ---------------
const tmpEntries = readdirSync(path.join(root, '_tmp'))
assert.deepEqual(
  tmpEntries.filter(name => name !== 'scratch' && name !== 'loose' && name !== 'patchwork'),
  [`${localDateStamp()}_${TITLE}`],
  `unexpected entries in _tmp: ${tmpEntries.join(',')}`,
)

rmSync(root, { recursive: true, force: true })
console.log('OK — dsh-temp-guard redirect test passed')
