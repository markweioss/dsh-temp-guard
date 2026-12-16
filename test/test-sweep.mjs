/**
 * Quarantine-sweep test for dsh-temp-guard (temporary, not shipped).
 * Run: node _tmp/temp-guard-fork/test-sweep.mjs
 */
import assert from 'node:assert/strict'
import { mkdirSync, rmSync, writeFileSync, existsSync, readdirSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'

const plugin = await import('../../dsh-temp-guard/index.js')

const root = path.join(os.tmpdir(), `dsh-temp-guard-sweep-${process.pid}`)
mkdirSync(root, { recursive: true })

const listeners = new Map()
const session = { id: 'sess-sweep', header: { cwd: root } }
const events = []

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
    if (key === 'sessionTitle') return { get: () => ({ title: '清扫测试' }) }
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

// Baseline: nothing yet.
emit({ type: 'turn/start' })
await new Promise(resolve => setTimeout(resolve, 50))

// A shell bypass drops a temp file straight into the workspace root.
writeFileSync(path.join(root, 'debug.log'), 'x')
writeFileSync(path.join(root, 'notes.md'), 'deliverable')

emit({ type: 'turn/end' })
await new Promise(resolve => setTimeout(resolve, 300))

assert.equal(existsSync(path.join(root, 'debug.log')), false, 'the swept file must leave the root')
assert.equal(existsSync(path.join(root, 'notes.md')), true, 'deliverables must stay')

const taskDirs = readdirSync(path.join(root, '_tmp'))
assert.equal(taskDirs.length, 1, `one task dir expected, got ${taskDirs.join(',')}`)
assert.match(taskDirs[0], /^20261216_清扫测试$/)
assert.equal(existsSync(path.join(root, '_tmp', taskDirs[0], 'debug.log')), true, 'the file must land in the task dir')

rmSync(root, { recursive: true, force: true })
console.log('OK — dsh-temp-guard sweep test passed')
