/**
 * Command test for dsh-temp-guard: the optional `/task-dir` slash command
 * shows the task directory of the current session and pins a task name.
 * Run: node test/test-command.mjs
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'

import { localDateStamp } from '../lib/taskDir.mjs'

const plugin = await import('../index.js')

const root = path.join(os.tmpdir(), `dsh-temp-guard-command-${process.pid}`)
mkdirSync(path.join(root, '_tmp'), { recursive: true })

const registered = []
const commandCtx = {
  commands: {
    register: definition => {
      registered.push(definition)
      return () => {
        const index = registered.indexOf(definition)
        if (index >= 0) registered.splice(index, 1)
      }
    },
  },
  effect: fn => {
    fn()
  },
}

const session = { id: 'sess-command', header: { cwd: root } }
const TITLE = '命令测试'

const ctx = {
  tools: { guard: () => () => {} },
  on: () => () => {},
  effect: fn => {
    fn()
  },
  inject: (deps, callback) => {
    assert.deepEqual(deps, ['commands'])
    callback(commandCtx)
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

assert.equal(registered.length, 1, 'the /task-dir command must be registered')
const command = registered[0]
assert.equal(command.name, 'task-dir')
assert.ok(command.description.length > 0)
assert.equal(typeof command.handler, 'function')

const invoke = rawInput => command.handler({ agent: { session }, rawInput })

// --- 1. no argument: show the current task directory --------------------------
const shown = await invoke('')
assert.equal(shown.kind, 'success', shown.text)
assert.ok(shown.text.includes(path.join(root, '_tmp', `${localDateStamp()}_${TITLE}`)), shown.text)
assert.ok(shown.text.includes('会话标题'), shown.text)

// The directory is not created just because it was displayed.
assert.equal(existsSync(path.join(root, '_tmp', `${localDateStamp()}_${TITLE}`)), false)

// --- 2. pin a task name: the directory is renamed, the files come along -------
const oldDir = path.join(root, '_tmp', `${localDateStamp()}_${TITLE}`)
mkdirSync(oldDir, { recursive: true })
writeFileSync(path.join(oldDir, 'keep.txt'), 'keep')

const pinned = await invoke('桩检合同核对')
assert.equal(pinned.kind, 'success', pinned.text)
const newDir = path.join(root, '_tmp', `${localDateStamp()}_桩检合同核对`)
assert.ok(pinned.text.includes(newDir), pinned.text)
assert.equal(existsSync(oldDir), false, 'the old directory must be renamed away')
assert.equal(existsSync(path.join(newDir, 'keep.txt')), true, 'the files must come along')
assert.equal(existsSync(newDir), true, 'the new directory must exist')

// --- 3. the pinned name wins over the session title --------------------------
const shownPinned = await invoke('')
assert.ok(shownPinned.text.includes('桩检合同核对'), shownPinned.text)
assert.ok(shownPinned.text.includes('手动指定'), shownPinned.text)

// --- 4. reset: the session title takes over again ----------------------------
const reset = await invoke('reset')
assert.equal(reset.kind, 'success', reset.text)
assert.ok(reset.text.includes(`${localDateStamp()}_${TITLE}`), reset.text)
assert.equal(existsSync(path.join(root, '_tmp', `${localDateStamp()}_${TITLE}`)), true)
assert.equal(existsSync(newDir), false, 'the pinned directory must be renamed away')

// --- 5. a name with forbidden characters is sanitized ------------------------
const sanitized = await invoke('a/b:c')
assert.equal(sanitized.kind, 'success', sanitized.text)
assert.ok(sanitized.text.includes(`${localDateStamp()}_a-b-c`), sanitized.text)

// --- 6. the plugin still mounts without the command service -------------------
const bareCtx = {
  tools: { guard: () => () => {} },
  on: () => () => {},
  effect: fn => {
    fn()
  },
  get: key => (key === 'sandboxPolicy' ? { resolve: () => ({ workspaceRoot: root }) } : undefined),
  logger: { warn: () => {} },
}
plugin.apply(bareCtx, { get: () => ({}) })

const entries = readdirSync(path.join(root, '_tmp'))
assert.ok(entries.length >= 1, 'the guard must work without the command service')

rmSync(root, { recursive: true, force: true })
console.log('OK — dsh-temp-guard command test passed')
