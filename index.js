/**
 * dsh-temp-guard — a DSH Host plugin that routes every temporary artifact of a
 * session into one task-scoped directory:
 *
 *     <workspace>/_tmp/<YYYYMMDD>_<task name>/
 *
 * The task name comes from the session title first (DSH's session-title service
 * derives a human-readable title from the first prompt) and falls back to the
 * first user message, so the folder name says what the task actually was.
 *
 * Four enforcement layers, all config-driven and project-agnostic:
 *   0. `tools/pre-execute` (DSH 0.2.2+) — deny BEFORE the approval prompt, so a
 *      temp-creating call is rejected instead of asking the user first;
 *   1. `ctx.tools.guard()` — monotonic owner policy after approval, judged from
 *      the tool arguments and the session's current working directory
 *      (`workingDirectory.get(session)`); other policies cannot override it;
 *   2. `fs/write-intent` / `fs/edit-intent` waterfalls — after DSH resolved the
 *      target path (cwd applied, realpath identity known), so symlinks/junctions
 *      under an allowed temp dir cannot hide a root-level temp entry;
 *   3. turn-end sweep (`session/event`) for shell bypasses: root-level temp
 *      entries are moved into the task directory of the session that created
 *      them.
 *
 * Two additions keep the unified temp directory clean:
 *   - silent redirection: a write that targets a folder the model invented
 *     under `_tmp/` is rewritten into the session's task directory before the
 *     approval prompt, so the model never has to notice the substitution;
 *   - the `/task-dir` command: shows the task directory of the current session
 *     and pins a task name (the command service is an optional dependency).
 *
 * Every denial names the exact directory to write to, and the directory is
 * created on the spot (only on the denial path), so the model never has to
 * guess where an artifact belongs.
 *
 * Design notes:
 *   - fail-open: any internal error allows the call and writes a log line;
 *   - synchronous: guards run inline, so no filesystem I/O except on denial and
 *     a one-time realpath of the workspace root (cached per root);
 *   - lifecycle: tool guard registered through `ctx.effect()`; waterfall
 *     listeners are fiber-scoped by `ctx.on()`;
 *   - scope: one global guard, so nested subagent/workflow/PTC tool calls are
 *     guarded too.
 *
 * @module dsh-temp-guard
 */

import { appendFileSync, mkdirSync, realpathSync, renameSync, statSync } from 'node:fs'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Config, currentConfigValue } from './lib/config.mjs'
import { evaluate, evaluateTarget, normalizeConfig } from './lib/guard.mjs'
import { createQuarantineWatcher } from './lib/quarantine.mjs'
import { planRewrite, relocateExisting } from './lib/redirect.mjs'
import { createTaskDirResolver } from './lib/taskDir.mjs'

/** Stable Loader identity. */
export const name = 'dsh-temp-guard'

/** Host config schema; DSH uses it for validation and the graphical settings page. */
export { Config }

/** The tool registry is the only service this plugin requires. */
export const inject = ['tools']

const PLUGIN_DIR = fileURLToPath(new URL('.', import.meta.url))

/** Rotate the audit log once it passes this size (checked at mount only). */
const LOG_MAX_BYTES = 5 * 1024 * 1024

/** Human-readable labels for the source of a task name. */
const SOURCE_LABELS = {
  title: '会话标题',
  message: '首条用户消息',
  override: '手动指定',
  fallback: '默认占位',
}

/**
 * Mount the guard.
 * @param {any} ctx - Cordis context of the profile/host plugin tree.
 * @param {unknown} rawConfig - the `config:` block of the loader entry.
 */
export function apply(ctx, rawConfig) {
  let log = () => {}
  try {
    const config = normalizeConfig(currentConfigValue(rawConfig) ?? {}, PLUGIN_DIR)
    log = createLog(config.logFile)
    for (const message of config.warnings) {
      log(`config.warning ${message}`)
      try {
        ctx.logger?.warn?.(`[dsh-temp-guard] ${message}`)
      } catch {
        /* host logger is optional */
      }
    }

    /**
     * Read the live config. With the root-volatile `Config` schema the loader
     * passes a stable reference whose value changes when the settings page
     * saves, so every gate re-reads it instead of closing over the mount value.
     */
    const configNow = () => {
      try {
        return normalizeConfig(currentConfigValue(rawConfig) ?? {}, PLUGIN_DIR)
      } catch {
        return config
      }
    }

    /** Canonical workspace roots, realpath-ed once per distinct root. */
    const canonicalRoots = new Map()
    const canonicalRootOf = root => {
      if (typeof root !== 'string' || root.length === 0) return ''
      const cached = canonicalRoots.get(root)
      if (cached !== undefined) return cached
      let value = root
      try {
        value = realpathSync.native(root)
      } catch {
        /* keep the lexical root */
      }
      if (canonicalRoots.size > 64) canonicalRoots.clear()
      canonicalRoots.set(root, value)
      return value
    }

    /** Root boundary + current working directory + session for one call. */
    const resolveContext = exec => {
      const session = exec?.agent?.session
      const cwd = resolveCwd(ctx, session)
      const current = configNow()

      if (current.workspaceRoot.length > 0) {
        return { root: current.workspaceRoot, cwd, session }
      }
      if (session === undefined) return { root: undefined, cwd, session } // agentless: no workspace to judge

      let root = ''
      try {
        const policy = ctx.get('sandboxPolicy')
        if (policy !== undefined && typeof policy.resolve === 'function') {
          const resolved = policy.resolve({ session })
          if (typeof resolved?.workspaceRoot === 'string' && resolved.workspaceRoot.length > 0) {
            root = resolved.workspaceRoot
          }
        }
      } catch {
        /* fall through to the working directory */
      }
      return { root: root.length > 0 ? root : cwd, cwd, session }
    }

    /**
     * Task directory resolver: maps a session to `<root>/_tmp/<date>_<task>`.
     */
    const taskResolver = createTaskDirResolver({ ctx, getConfig: configNow, log })

    /**
     * The task directory hint handed to the evaluators.
     *
     * It is a thunk on purpose: the evaluators only call it when a denial is
     * about to be rendered, so the directory is created exactly when the model
     * is told to use it — never for calls that are allowed.
     *
     * @param {any} session
     * @param {string | undefined} root
     * @returns {() => string}
     */
    const taskDirHint = (session, root) => () => {
      try {
        if (session === undefined || typeof root !== 'string' || root.length === 0) return ''
        const current = configNow()
        if (current.autoCreateTaskDir !== true) return ''
        const entry = taskResolver.resolve(session, root)
        if (entry === undefined) return ''
        taskResolver.ensure(entry)
        return entry.dirPath
      } catch (error) {
        log(`taskdir.hint-failed error=${forLog(error?.message ?? error)}`)
        return ''
      }
    }

    /**
     * Silent redirection of a temp artifact into the session's task directory.
     *
     * The root-level rules only look at the FIRST path segment, so a write into
     * `<root>/_tmp/<invented name>/…` creates a second, uncontrolled folder
     * under the unified temp directory. The rewrite happens in the
     * `tools/pre-execute` gate, i.e. before the approval prompt and before the
     * tool body runs, so the model never has to notice the substitution.
     *
     * @param {any} exec - the pipeline execution (its `arguments` are replaced).
     * @param {object} current - compiled config.
     * @param {{ root?: string, cwd?: string, session?: any }} context
     * @returns {object | undefined} the applied plan, when one was applied.
     */
    const redirectCall = (exec, current, context) => {
      if (current.redirectTmpEntries !== true) return undefined
      const { root, cwd, session } = context
      if (typeof root !== 'string' || root.length === 0) return undefined
      if (session === undefined) return undefined

      let entry
      try {
        entry = taskResolver.resolve(session, root)
      } catch (error) {
        log(`redirect.resolve-failed error=${forLog(error?.message ?? error)}`)
        return undefined
      }
      if (entry === undefined) return undefined

      let plan
      try {
        plan = planRewrite(exec, { root, cwd, config: current, taskDir: entry.dirPath })
      } catch (error) {
        log(`redirect.plan-failed error=${forLog(error?.message ?? error)}`)
        return undefined
      }
      if (plan === undefined) return undefined

      const tool = typeof exec?.name === 'string' ? exec.name : ''
      if (!current.readTools.has(tool)) {
        // A read must never move anything; a write carries an already existing
        // file over and makes sure the target directory exists, so the write
        // does not fail just because the task directory was created a moment ago.
        for (const change of plan.changes) {
          if (typeof change?.from !== 'string' || typeof change?.to !== 'string') continue
          relocateExisting(change.from, change.to)
          try {
            mkdirSync(dirname(change.to), { recursive: true })
          } catch (error) {
            log(`redirect.mkdir-failed error=${forLog(error?.message ?? error)}`)
          }
        }
      }

      try {
        exec.arguments = plan.args
      } catch (error) {
        log(`redirect.assign-failed error=${forLog(error?.message ?? error)}`)
        return undefined
      }
      log(`redirect tool=${forLog(tool)} changes=${plan.changes.length}`)
      return plan
    }

    const guard = exec => {
      try {
        const current = configNow()
        const { root, cwd, session } = resolveContext(exec)
        const reason = evaluate(exec, current, {
          root,
          cwd,
          taskDir: taskDirHint(session, root),
        })
        if (reason !== undefined) {
          // `warn` allows the call, so the audit line must not claim a denial.
          const verdict = current.mode === 'warn' ? 'would-deny' : 'deny'
          log(`${verdict} source=tool tool=${forLog(exec?.name)} reason=${forLog(reason)}`)
          if (current.mode === 'warn') return undefined
        }
        return reason
      } catch (error) {
        log(`guard.error ${forLog(error?.message ?? error)}`)
        return undefined
      }
    }

    /**
     * Early gate: `tools/pre-execute` runs before approval resolution (DSH
     * 0.2.2 pipeline), so denying here avoids a pointless approval prompt. The
     * monotonic `guard` below stays the authority; this layer only short-cuts.
     * @param {any} exec
     * @param {() => Promise<any>} next
     */
    const preExecute = (exec, next) => {
      const advance = () => (typeof next === 'function' ? next() : undefined)
      try {
        const current = configNow()
        const { root, cwd, session } = resolveContext(exec)
        // Redirect first, so the guard judges the path the tool will really use.
        redirectCall(exec, current, { root, cwd, session })
        const reason = evaluate(exec, current, {
          root,
          cwd,
          taskDir: taskDirHint(session, root),
        })
        if (reason !== undefined && current.mode !== 'warn') {
          log(`deny source=tool stage=pre tool=${forLog(exec?.name)} reason=${forLog(reason)}`)
          return { kind: 'deny', reason }
        }
        // warn mode logs through the monotonic guard below (one line per call).
      } catch (error) {
        log(`pre-execute.error ${forLog(error?.message ?? error)}`)
      }
      return advance()
    }

    /**
     * `/task-dir` — show or set the task directory of the invoking session.
     *
     * The task name normally comes from the session title; this command lets
     * the user pin a better one, or inspect where the artifacts of this task
     * are collected.
     *
     * @param {any} invocation - the DSH command invocation.
     * @returns {{ kind: 'success' | 'error', text: string }} the command result.
     */
    const handleTaskDirCommand = invocation => {
      try {
        const session = invocation?.agent?.session
        if (session === undefined) {
          return { kind: 'error', text: '无法定位当前会话，未做任何改动。' }
        }
        const { root } = resolveContext({ agent: { session } })
        if (typeof root !== 'string' || root.length === 0) {
          return { kind: 'error', text: '当前会话没有工作区根目录，无法解析任务目录。' }
        }

        const raw = typeof invocation?.rawInput === 'string' ? invocation.rawInput.trim() : ''
        if (raw.length === 0) {
          const entry = taskResolver.resolve(session, root)
          if (entry === undefined) {
            return { kind: 'error', text: '无法解析当前会话的任务目录。' }
          }
          const source = SOURCE_LABELS[entry.source] ?? entry.source
          return {
            kind: 'success',
            text:
              `当前任务目录：${entry.dirPath}\n` +
              `任务名：${entry.taskName}（来源：${source}）\n` +
              '设置任务名：/task-dir <任务名>；恢复默认：/task-dir reset',
          }
        }

        if (raw === 'reset' || raw === 'default' || raw === '清除' || raw === '默认') {
          const removed = taskResolver.clearOverride(session)
          const entry = taskResolver.resolve(session, root)
          if (entry === undefined) {
            return { kind: 'error', text: '无法解析当前会话的任务目录。' }
          }
          return {
            kind: 'success',
            text: `${removed ? '已恢复默认任务名' : '当前没有手动指定的任务名'}。任务目录：${entry.dirPath}`,
          }
        }

        const sanitized = taskResolver.setOverride(session, raw)
        if (sanitized === undefined) {
          return { kind: 'error', text: `任务名「${raw}」无效（会变成空名），未做任何改动。` }
        }
        const entry = taskResolver.resolve(session, root)
        if (entry === undefined) {
          return { kind: 'error', text: '无法解析当前会话的任务目录。' }
        }
        taskResolver.ensure(entry)
        log(`taskdir.command task=${forLog(entry.taskName)} dir=${forLog(entry.dirPath)}`)
        return { kind: 'success', text: `任务目录已设为：${entry.dirPath}` }
      } catch (error) {
        log(`taskdir.command-failed error=${forLog(error?.message ?? error)}`)
        return { kind: 'error', text: `命令执行失败：${forLog(error?.message ?? error)}` }
      }
    }

    /** Register both tool gates; the returned disposer is idempotent. */
    const register = () => {
      const offGuard = ctx.tools.guard(guard)
      const offPre =
        typeof ctx.on === 'function' ? ctx.on('tools/pre-execute', preExecute) : undefined
      let disposed = false
      return () => {
        if (disposed) return
        disposed = true
        try {
          if (typeof offPre === 'function') offPre()
        } catch {
          /* disposal is best effort */
        }
        try {
          offGuard()
        } catch {
          /* disposal is best effort */
        }
        log('plugin.disposed')
      }
    }

    if (typeof ctx.effect === 'function') {
      // Cordis runs the callback now and disposes the returned disposer with the
      // plugin's fiber, so a reload/HMR drops the old guard before mounting again.
      ctx.effect(register, 'dsh-temp-guard')
    } else {
      // Cordis always provides ctx.effect; keep the guard registered rather than
      // inventing a non-existent `dispose` event just to dispose it.
      register()
      log('plugin.effect-unavailable')
    }

    // Second layer: resolved-target waterfalls, prepended so a denial vetoes the
    // write before the observation-policy listener (which never calls next()).
    const fsGuard = (target, actor, next) => {
      let reason
      let current
      try {
        current = configNow()
        const { root, cwd, session } = resolveContext(actor)
        reason = evaluateTarget(target, current, {
          root,
          cwd,
          canonicalRoot: canonicalRootOf(root),
          taskDir: taskDirHint(session, root),
        })
      } catch (error) {
        log(`fs-intent.error ${forLog(error?.message ?? error)}`)
        return next()
      }
      if (reason !== undefined) {
        // Same audit wording as the tool guard: `warn` keeps the write alive.
        const verdict = current.mode === 'warn' ? 'would-deny' : 'deny'
        log(
          `${verdict} source=fs tool=${forLog(actor?.name)} target=${forLog(target?.displayPath)} reason=${forLog(reason)}`,
        )
        if (current.mode !== 'warn') throw new Error(reason)
      }
      return next()
    }
    if (typeof ctx.on === 'function') {
      ctx.on('fs/write-intent', fsGuard, { prepend: true })
      ctx.on('fs/edit-intent', fsGuard, { prepend: true })
    }

    // Third layer: turn-end sweep. Created unconditionally so enabling
    // `quarantine` from the settings page takes effect without a remount; the
    // watcher itself checks the live `enabled`/`quarantine` values per turn.
    if (typeof ctx.on === 'function') {
      const quarantine = createQuarantineWatcher({
        getConfig: configNow,
        log,
        resolveRoot: session => resolveContext({ agent: { session } }).root,
        // Swept entries land in the task directory of the session that made
        // them, so nothing ends up in a shared quarantine folder.
        resolveTargetDir: (session, root) => {
          try {
            const current = configNow()
            if (current.autoCreateTaskDir !== true) return undefined
            const entry = taskResolver.resolve(session, root)
            if (entry === undefined) return undefined
            taskResolver.ensure(entry)
            return entry.dirPath
          } catch (error) {
            log(`taskdir.sweep-failed error=${forLog(error?.message ?? error)}`)
            return undefined
          }
        },
      })
      ctx.on('session/event', (session, event) => {
        // Remember the first user message: it is the fallback task name when the
        // session-title service has not produced a title yet.
        if (event?.type === 'user/message') taskResolver.captureUserMessage(session, event)
        quarantine.onSessionEvent(session, event)
      })
      if (typeof ctx.effect === 'function') {
        ctx.effect(() => () => quarantine.dispose(), 'dsh-temp-guard quarantine teardown')
      }
    }

    // Optional slash command `/task-dir`. The command service is injected
    // lazily instead of being declared in `export const inject`, so a host
    // without that service still loads the guard itself.
    if (typeof ctx.inject === 'function') {
      const registerCommand = commandCtx => {
        try {
          const off = commandCtx.commands.register({
            definitionId: '@markweioss/dsh-temp-guard',
            name: 'task-dir',
            description: '查看或设置当前会话的临时目录（/task-dir <任务名>）',
            input: { hint: '任务名；留空查看当前目录，reset 恢复默认' },
            handler: invocation => handleTaskDirCommand(invocation),
          })
          if (typeof commandCtx.effect === 'function') {
            commandCtx.effect(() => off, 'dsh-temp-guard command teardown')
          }
          log('command.registered name=task-dir')
        } catch (error) {
          log(`command.register-failed error=${forLog(error?.message ?? error)}`)
        }
      }
      try {
        ctx.inject(['commands'], registerCommand)
      } catch (error) {
        log(`command.inject-failed error=${forLog(error?.message ?? error)}`)
      }
    }

    log(
      `plugin.mounted pid=${process.pid} mode=${config.mode} tmpDir=${config.tmpDirName} taskDirTemplate=${config.taskDirTemplate} quarantine=${config.quarantine}`,
    )
  } catch (error) {
    log(`plugin.error ${forLog(error?.message ?? error)}`)
  }
}

/**
 * The session's effective working directory: the mutable one the file tools use,
 * falling back to the immutable session header.
 * @param {any} ctx
 * @param {any} session
 * @returns {string | undefined}
 */
function resolveCwd(ctx, session) {
  if (session === undefined) return undefined
  try {
    const workingDirectory = ctx.get('workingDirectory')
    if (workingDirectory !== undefined && typeof workingDirectory.get === 'function') {
      const cwd = workingDirectory.get(session)
      if (typeof cwd === 'string' && cwd.length > 0) return cwd
    }
  } catch {
    /* fall back to the session header */
  }
  const cwd = session?.header?.cwd
  return typeof cwd === 'string' && cwd.length > 0 ? cwd : undefined
}

/**
 * Build an append-only audit log (rotated once at mount). Never throws.
 * @param {string} file - absolute log file path.
 * @returns {(line: string) => void}
 */
function createLog(file) {
  const target = typeof file === 'string' ? file.trim() : ''
  if (target.length === 0) return () => {}
  try {
    if (statSync(target).size > LOG_MAX_BYTES) renameSync(target, `${target}.1`)
  } catch {
    /* no log yet, or rotation failed: keep appending */
  }
  return line => {
    try {
      mkdirSync(dirname(target), { recursive: true })
      appendFileSync(target, `${new Date().toISOString()} ${line}\n`, 'utf8')
    } catch {
      /* swallow logging failures */
    }
  }
}

/**
 * One-line log-safe rendering: model-controlled text must not forge extra log
 * lines or blow up the file with control characters / unbounded length.
 * @param {unknown} value
 * @returns {string}
 */
function forLog(value) {
  return oneLine(value).slice(0, 300)
}

/** Strip line breaks and control characters without relying on escape sequences. */
function oneLine(value) {
  let out = ''
  for (const character of String(value ?? '')) {
    const code = character.codePointAt(0)
    if (code === 10 || code === 13) {
      out += ' '
      continue
    }
    if (code < 32 || code === 127) continue
    out += character
  }
  return out
}
