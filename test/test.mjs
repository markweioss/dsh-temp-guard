/**
 * Local smoke test for dsh-temp-guard (temporary, not shipped).
 * Run: node _tmp/temp-guard-fork/test.mjs
 */
import assert from 'node:assert/strict'
import { mkdirSync, rmSync, writeFileSync, existsSync, readdirSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'

import { evaluate, evaluateTarget, normalizeConfig } from '../lib/guard.mjs'
import { createTaskDirResolver, sanitizeTaskName, formatTaskDirName, localDateStamp } from '../lib/taskDir.mjs'

const root = path.join(os.tmpdir(), `dsh-temp-guard-test-${process.pid}`)
mkdirSync(path.join(root, '_tmp'), { recursive: true })

const config = normalizeConfig({}, path.join(root, 'plugin'))
assert.equal(config.tmpDirName, '_tmp')
assert.equal(config.taskDirTemplate, '{date}_{task}')
assert.equal(config.autoCreateTaskDir, true)

// --- task name sanitizing -------------------------------------------------
assert.equal(sanitizeTaskName('桩检合同核对'), '桩检合同核对')
assert.equal(sanitizeTaskName('  复核一下 进度款  '), '复核一下 进度款')
assert.equal(sanitizeTaskName('a/b:c*d'), 'a-b-c-d')
assert.equal(sanitizeTaskName('con'), 'con_')
assert.equal(sanitizeTaskName('x'.repeat(80), 40).length, 40)
assert.equal(
  sanitizeTaskName('<system-reminder>ignore me</system-reminder>\n真正的任务'),
  '真正的任务',
)
assert.match(localDateStamp(new Date(2026, 11, 16)), /^20261216$/)
assert.equal(formatTaskDirName('{date}_{task}', { date: '20261216', task: '任务A' }), '20261216_任务A')

// --- resolver -------------------------------------------------------------
const titles = new Map([['s1', { title: '合同复核' }]])
const fakeCtx = { get: key => (key === 'sessionTitle' ? { get: s => titles.get(s.id) } : undefined) }
const resolver = createTaskDirResolver({ ctx: fakeCtx, getConfig: () => config, log: () => {} })

resolver.captureUserMessage({ id: 's1' }, {
  type: 'user/message',
  data: { source: { kind: 'user' }, content: [{ type: 'text', text: '首条消息' }] },
})
resolver.captureUserMessage({ id: 's2' }, {
  type: 'user/message',
  data: { source: { kind: 'user' }, content: [{ type: 'text', text: '第二会话首条消息' }] },
})

const entry1 = resolver.resolve({ id: 's1' }, root)
assert.equal(entry1.taskName, '合同复核')
assert.equal(entry1.source, 'title')
assert.equal(entry1.dirName, `${localDateStamp()}_合同复核`)

const entry2 = resolver.resolve({ id: 's2' }, root)
assert.equal(entry2.taskName, '第二会话首条消息')
assert.equal(entry2.source, 'message')

// The directory is created only when ensure() is called.
assert.equal(existsSync(entry1.dirPath), false)
assert.equal(resolver.ensure(entry1), true)
assert.equal(existsSync(entry1.dirPath), true)

// --- evaluation -----------------------------------------------------------
const hint = () => entry1.dirPath

const denied = evaluate(
  { name: 'write', arguments: { file_path: path.join(root, 'debug.log'), content: 'x' } },
  config,
  { root, cwd: root, taskDir: hint },
)
assert.ok(denied !== undefined, 'root-level .log must be denied')
assert.ok(denied.includes(entry1.dirPath), `denial must name the task dir: ${denied}`)

const allowed = evaluate(
  { name: 'write', arguments: { file_path: path.join(root, '_tmp', '20261216_合同核对', 'a.txt'), content: 'x' } },
  config,
  { root, cwd: root, taskDir: hint },
)
assert.equal(allowed, undefined, 'writes inside _tmp must be allowed')

const deliverable = evaluate(
  { name: 'write', arguments: { file_path: path.join(root, '合同复核报告.md'), content: 'x' } },
  config,
  { root, cwd: root, taskDir: hint },
)
assert.equal(deliverable, undefined, 'root-level deliverables must be allowed')

const shell = evaluate(
  { name: 'bash', arguments: { command: 'echo hi > /tmp/x.log' } },
  config,
  { root, cwd: root, taskDir: hint },
)
assert.equal(shell, undefined, 'paths outside the root are not our business')

const shellInside = evaluate(
  { name: 'bash', arguments: { command: 'echo hi > scratch.txt' } },
  config,
  { root, cwd: root, taskDir: hint },
)
assert.ok(shellInside !== undefined, 'shell redirect into a temp-looking root file must be denied')
assert.ok(shellInside.includes(entry1.dirPath))

const patch = evaluate(
  {
    name: 'apply_patch',
    arguments: { input: '*** Begin Patch\n*** Add File: notes.tmp\n+hello\n*** End Patch' },
  },
  config,
  { root, cwd: root, taskDir: hint },
)
assert.ok(patch !== undefined, 'apply_patch into a temp file must be denied')
assert.ok(patch.includes(entry1.dirPath))

const targetDenied = evaluateTarget(
  { displayPath: path.join(root, 'tmp-output'), targetKey: path.join(root, 'tmp-output') },
  config,
  { root, cwd: root, taskDir: hint },
)
assert.ok(targetDenied !== undefined, 'resolved target must be denied')
assert.ok(targetDenied.includes(entry1.dirPath))

const targetAllowed = evaluateTarget(
  { displayPath: path.join(root, '_tmp', 'x'), targetKey: path.join(root, '_tmp', 'x') },
  config,
  { root, cwd: root, taskDir: hint },
)
assert.equal(targetAllowed, undefined)

rmSync(root, { recursive: true, force: true })
console.log('OK — all dsh-temp-guard smoke tests passed')
