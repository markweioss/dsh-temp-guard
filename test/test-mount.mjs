/**
 * Mount test for dsh-temp-guard (temporary, not shipped).
 * Run: node _tmp/temp-guard-fork/test-mount.mjs
 */
import assert from 'node:assert/strict'
import { mkdirSync, rmSync, existsSync, readdirSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'

const plugin = await import('../../dsh-temp-guard/index.js')

const root = path.join(os.tmpdir(), `dsh-temp-guard-mount-${process.pid}`)
mkdirSync(root, { recursive: true })

const listeners = new Map()
const guards = []
const session = { id: 'sess-1', header: { cwd: root } }

const ctx = {
  tools: {
    guard: fn => {
      guards.push(fn)
      return () => {}
    },
  },
  on: (event, fn) => {
    if (!listeners.has(event)) listeners.set(event, [])
    listeners.get(event).push(fn)
    return () => {}
  },
  effect: fn => {
    fn()
  },
  get: key => {
    if (key === 'sessionTitle') return { get: () => ({ title: '桩检合同核对' }) }
    if (key === 'sandboxPolicy') return { resolve: () => ({ workspaceRoot: root }) }
    if (key === 'workingDirectory') return { get: () => root }
    return undefined
  },
  logger: { warn: () => {} },
}

plugin.apply(ctx, { get: () => ({}) })

assert.equal(guards.length, 1, 'the tool guard must be registered')
assert.ok(listeners.has('tools/pre-execute'), 'pre-execute gate must be registered')
assert.ok(listeners.has('fs/write-intent'), 'fs waterfall must be registered')
assert.ok(listeners.has('session/event'), 'session listener must be registered')

const exec = {
  name: 'write',
  arguments: { file_path: path.join(root, 'debug.log'), content: 'x' },
  agent: { session },
}

// Layer 1: the monotonic tool guard denies and names the task directory.
const reason = guards[0](exec)
assert.ok(typeof reason === 'string' && reason.length > 0, 'the tool guard must deny')
assert.ok(reason.includes('20261216_桩检合同核对') || reason.includes('桩检合同核对'), reason)
assert.ok(reason.includes(root), `the reason must carry the absolute path: ${reason}`)

// The task directory exists now (created on the denial path only).
const tmpRoot = path.join(root, '_tmp')
const dirs = readdirSync(tmpRoot)
assert.equal(dirs.length, 1, `exactly one task dir expected, got ${dirs.join(',')}`)
assert.match(dirs[0], /^20261216_桩检合同核对$/)
assert.equal(existsSync(path.join(tmpRoot, dirs[0])), true)

// Layer 0: the pre-execute gate short-circuits before the approval prompt.
const pre = listeners.get('tools/pre-execute')[0]
const preResult = await pre(exec, () => 'advanced')
assert.equal(preResult.kind, 'deny')
assert.ok(preResult.reason.includes(dirs[0]), preResult.reason)

// An allowed call must not create anything new.
const allowedExec = {
  name: 'write',
  arguments: { file_path: path.join(root, '报告.md'), content: 'x' },
  agent: { session },
}
assert.equal(guards[0](allowedExec), undefined)
assert.equal(readdirSync(tmpRoot).length, 1)

// A write into the task directory is allowed.
const insideExec = {
  name: 'write',
  arguments: { file_path: path.join(tmpRoot, dirs[0], 'note.txt'), content: 'x' },
  agent: { session },
}
assert.equal(guards[0](insideExec), undefined)

rmSync(root, { recursive: true, force: true })
console.log('OK — dsh-temp-guard mount test passed')
