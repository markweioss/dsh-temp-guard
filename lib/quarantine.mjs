/**
 * Turn-end quarantine sweep.
 *
 * Guard denials cover tool calls; a shell command that bypasses the heuristic
 * can still drop a root-level temp entry. This watcher snapshots the workspace
 * root when the FIRST concurrent turn on that root starts, and sweeps at the
 * END of the LAST concurrent turn:
 *   - entries that did not exist at that baseline and look like temp artifacts
 *     are moved into `<tmpDir>/<quarantineDirName>/<timestamp>-<name>`;
 *   - pre-existing entries are never touched;
 *   - leftovers that exceeded the per-sweep cap (or whose rename failed) are
 *     remembered per root and retried by the next sweep.
 *
 * Concurrency: Agent Teams / workflow can run several sessions in the same
 * workspace root. Sweeping at the end of one session while another is mid-turn
 * would move that other session's files, so the sweep is deferred until no
 * session has an active turn on the root (logged as `quarantine.deferred`).
 *
 * Safety:
 *   - baseline readdir failure => the sweep is skipped for that root;
 *   - `mode: warn` only logs `would-move`;
 *   - failures are logged and never thrown into the session event loop.
 *
 * @module dsh-temp-guard/quarantine
 */

import { mkdir, readdir, rename, rmdir, stat } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { isAllowlistedRootName, isTempRootEntry } from './guard.mjs'

/** Upper bound on entries moved per sweep (a runaway sweep is worse than a mess). */
const MAX_MOVES_PER_TURN = 50

/** Upper bound on remembered leftovers per root (bounded memory; oldest dropped). */
const MAX_PENDING = 500

/** Upper bound on entries moved out of the unified temp dir per sweep. */
const MAX_TMP_MOVES_PER_TURN = 50

/** Depth limit of the recursive directory merge used by the temp-dir sweep. */
const MAX_MERGE_DEPTH = 6

/**
 * Create the turn-end quarantine watcher.
 *
 * @param {object} options
 * @param {() => object} options.getConfig - current compiled config (live, so
 *   enabling/disabling or changing `quarantine` from the settings page applies
 *   without remounting the plugin).
 * @param {(line: string) => void} options.log - audit logger.
 * @param {(session: any) => string | undefined} options.resolveRoot - workspace root for a session.
 * @param {(session: any, root: string) => string | undefined} [options.resolveTargetDir] - directory that
 *   receives the swept entries (the session's task directory). When it returns
 *   undefined the sweep falls back to `<root>/<tmpDir>/<quarantineDirName>`.
 * @param {string} [options.platform] - platform override (tests).
 * @returns {{ onSessionEvent: (session: any, event: any) => Promise<void> | undefined, dispose: () => void }}
 */
export function createQuarantineWatcher({
  getConfig,
  log,
  resolveRoot,
  resolveTargetDir,
  platform = process.platform,
}) {
  /** root -> { baseline: Promise<Set<string>>, active: number, broken: boolean } */
  const roots = new Map()
  /** session id -> root */
  const sessionRoots = new Map()
  /** root -> names that were candidates but not moved yet (truncated / failed). */
  const pendingByRoot = new Map()

  const safeRoot = session => {
    try {
      const root = resolveRoot(session)
      return typeof root === 'string' && root.length > 0 ? root : undefined
    } catch (error) {
      log(`quarantine.root-failed error=${safeText(error?.message ?? error)}`)
      return undefined
    }
  }

  const sessionKey = session => String(session?.id ?? '')

  /**
   * Directory that receives the swept entries: the session's task directory when
   * one is available, otherwise the shared quarantine folder.
   * @param {any} session
   * @param {string} root
   * @param {object} config
   * @returns {string}
   */
  const resolveSweepTarget = (session, root, config) => {
    if (typeof resolveTargetDir === 'function') {
      try {
        const dir = resolveTargetDir(session, root)
        if (typeof dir === 'string' && dir.length > 0) return dir
      } catch (error) {
        log(`quarantine.target-failed error=${safeText(error?.message ?? error)}`)
      }
    }
    return path.join(root, config.tmpDirName, config.quarantineDirName)
  }

  const snapshot = root =>
    readdir(root)
      .then(names => new Set(names))
      .catch(error => {
        log(`quarantine.baseline-failed root=${safeText(root)} error=${safeText(error?.message ?? error)}`)
        throw error
      })

  const start = session => {
    const config = getConfig()
    if (!config || config.enabled !== true || config.quarantine !== 'strict') return undefined
    const root = safeRoot(session)
    const key = sessionKey(session)
    if (root === undefined || key.length === 0) return undefined
    if (sessionRoots.has(key)) return undefined // duplicate turn/start

    sessionRoots.set(key, root)
    let state = roots.get(root)
    if (state === undefined) {
      const baseline = snapshot(root)
      state = { baseline, active: 0, broken: false }
      baseline.catch(() => {
        state.broken = true
      })
      roots.set(root, state)
    }
    state.active += 1
    return state.baseline.then(
      () => undefined,
      () => undefined,
    )
  }

  const finish = session => {
    const key = sessionKey(session)
    const root = sessionRoots.get(key)
    if (root === undefined) return undefined // no matching turn/start
    sessionRoots.delete(key)

    const state = roots.get(root)
    if (state === undefined) return undefined
    state.active = Math.max(0, state.active - 1)
    if (state.active > 0) {
      // Another session still owns this workspace root: do not sweep its files.
      log(`quarantine.deferred root=${safeText(root)} active=${state.active}`)
      return undefined
    }
    roots.delete(root)
    const config = getConfig()
    if (!config || config.enabled !== true || config.quarantine !== 'strict') {
      log(`quarantine.skipped root=${safeText(root)}`)
      return undefined
    }
    return sweep(root, state, config, session).catch(error => {
      log(`quarantine.failed error=${safeText(error?.message ?? error)}`)
    })
  }

  const sweep = async (root, state, config, session) => {
    let baseline
    try {
      baseline = await state.baseline
    } catch {
      return // baseline unavailable: skip rather than sweep everything
    }
    if (state.broken) return

    // The unified temp dir must hold task directories only. A folder the model
    // invented there (`_tmp/scratch/`) is an intermediate artifact with the
    // wrong home, so it moves into the session's task directory. Conforming
    // task directories (other sessions included) and explicitly kept names
    // are left alone. This pass runs first and always: the root sweep below
    // returns early when the root itself is clean.
    const targetDir = resolveSweepTarget(session, root, config)
    await sweepTmpDir(root, config, targetDir, log)

    let entries
    try {
      entries = await readdir(root)
    } catch (error) {
      log(`quarantine.scan-failed root=${safeText(root)} error=${safeText(error?.message ?? error)}`)
      return
    }

    const present = new Set(entries)
    const pending = pendingByRoot.get(root) ?? new Set()
    for (const name of [...pending]) if (!present.has(name)) pending.delete(name)

    const candidates = entries.filter(
      name =>
        (pending.has(name) || !baseline.has(name)) &&
        !isAllowlistedRootName(name, config, platform) &&
        isTempRootEntry(name, config, platform),
    )
    if (candidates.length === 0) {
      pendingByRoot.delete(root)
      return
    }

    if (config.mode === 'warn') {
      log(`quarantine.would-move count=${candidates.length} names=${candidates.slice(0, 10).map(safeText).join(',')}`)
      return
    }

    try {
      await mkdir(targetDir, { recursive: true })
    } catch (error) {
      log(`quarantine.mkdir-failed dir=${safeText(targetDir)} error=${safeText(error?.message ?? error)}`)
      return
    }

    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    const batch = candidates.slice(0, MAX_MOVES_PER_TURN)
    let moved = 0
    for (const name of batch) {
      const from = path.join(root, name)
      let to = path.join(targetDir, name)
      try {
        await rename(from, to)
      } catch (error) {
        // The target name already exists (or the move was refused): keep the
        // entry but make the name unique so nothing is overwritten.
        to = path.join(targetDir, `${stamp}-${name}`)
        try {
          await rename(from, to)
        } catch (retryError) {
          pending.add(name)
          log(
            `quarantine.move-failed name=${safeText(name)} error=${safeText(retryError?.message ?? retryError)}`,
          )
          continue
        }
      }
      moved += 1
      pending.delete(name)
      log(`quarantine.moved name=${safeText(name)} -> ${safeText(to)}`)
    }

    for (const name of candidates.slice(MAX_MOVES_PER_TURN)) pending.add(name)

    if (pending.size > MAX_PENDING) {
      // Drop the oldest overflow instead of growing without bound; they stay in
      // the root and the next baseline will treat them like pre-existing files.
      const overflow = pending.size - MAX_PENDING
      const iterator = pending.values()
      for (let index = 0; index < overflow; index += 1) pending.delete(iterator.next().value)
      log(`quarantine.pending-truncated size=${pending.size}`)
    }
    if (pending.size > 0) pendingByRoot.set(root, pending)
    else pendingByRoot.delete(root)

    if (candidates.length > MAX_MOVES_PER_TURN) {
      log(`quarantine.truncated count=${candidates.length} moved=${moved} pending=${pending.size}`)
    }
    log(`quarantine.done moved=${moved} pending=${pending.size} dir=${safeText(targetDir)}`)
  }

  /**
   * Move non-conforming entries of the unified temp directory into the task
   * directory.
   *
   * Skipped: the quarantine folder, every conforming task-directory name,
   * and every name matching `tmpKeepPatterns` (e.g. an `archive-*` folder the
   * user keeps on purpose).
   *
   * @param {string} root - workspace root.
   * @param {object} config - compiled config.
   * @param {string} targetDir - directory that receives the entries.
   * @param {(line: string) => void} log - audit logger.
   */
  const sweepTmpDir = async (root, config, targetDir, log) => {
    if (config.sweepTmpEntries !== true) return
    const tmpRoot = path.join(root, config.tmpDirName)
    let entries
    try {
      entries = await readdir(tmpRoot)
    } catch {
      return // the unified temp dir does not exist yet: nothing to sweep
    }

    const candidates = entries.filter(
      name =>
        name !== config.quarantineDirName &&
        !isConformingTaskDir(name, config) &&
        !isKeptTmpName(name, config),
    )
    if (candidates.length === 0) return

    if (config.mode === 'warn') {
      log(
        `tmp-sweep.would-move count=${candidates.length} names=${candidates.slice(0, 10).map(safeText).join(',')}`,
      )
      return
    }

    try {
      await mkdir(targetDir, { recursive: true })
    } catch (error) {
      log(`tmp-sweep.mkdir-failed dir=${safeText(targetDir)} error=${safeText(error?.message ?? error)}`)
      return
    }

    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    const batch = candidates.slice(0, MAX_TMP_MOVES_PER_TURN)
    let moved = 0
    for (const name of batch) {
      const from = path.join(tmpRoot, name)
      const to = path.join(targetDir, name)
      try {
        if (await isDirectory(from)) {
          if (await exists(to)) {
            await mergeDirectory(from, to, MAX_MERGE_DEPTH, stamp, log)
            await rmdir(from).catch(() => {})
          } else {
            await rename(from, to)
          }
        } else if (await exists(to)) {
          await rename(from, path.join(targetDir, `${stamp}-${name}`))
        } else {
          await rename(from, to)
        }
        moved += 1
        log(`tmp-sweep.moved name=${safeText(name)} -> ${safeText(to)}`)
      } catch (error) {
        log(`tmp-sweep.move-failed name=${safeText(name)} error=${safeText(error?.message ?? error)}`)
      }
    }
    if (candidates.length > MAX_TMP_MOVES_PER_TURN) {
      log(`tmp-sweep.truncated count=${candidates.length} moved=${moved}`)
    }
    log(`tmp-sweep.done moved=${moved} dir=${safeText(targetDir)}`)
  }

  return {
    onSessionEvent(session, event) {
      try {
        if (event?.type === 'turn/start') return start(session)
        if (event?.type === 'turn/end') return finish(session)
        return undefined
      } catch (error) {
        log(`quarantine.event-failed error=${safeText(error?.message ?? error)}`)
        return undefined
      }
    },
    dispose() {
      roots.clear()
      sessionRoots.clear()
      pendingByRoot.clear()
    },
  }
}

/** One-line log-safe text. */
function safeText(value) {
  return String(value ?? '')
    .replace(/[\r\n\u0000-\u001f\u007f]+/g, ' ')
    .slice(0, 300)
}

/**
 * Whether a directory name under the unified temp dir has the shape of a
 * task directory (`<YYYYMMDD>_<task>` by default).
 * @param {string} name
 * @param {object} config
 * @returns {boolean}
 */
function isConformingTaskDir(name, config) {
  const pattern = config?.taskDirPattern
  if (pattern === undefined || pattern === null) return false
  try {
    return pattern.test(String(name ?? ''))
  } catch {
    return false
  }
}

/**
 * Whether a name under the unified temp dir is explicitly kept (e.g. the
 * user's `archive-*` folder).
 * @param {string} name
 * @param {object} config
 * @returns {boolean}
 */
function isKeptTmpName(name, config) {
  const patterns = Array.isArray(config?.tmpKeepRes) ? config.tmpKeepRes : []
  for (const pattern of patterns) {
    try {
      if (pattern.test(String(name ?? ''))) return true
    } catch {
      /* an invalid pattern simply does not match */
    }
  }
  return false
}

/**
 * Whether a path exists.
 * @param {string} target
 * @returns {Promise<boolean>}
 */
async function exists(target) {
  try {
    await stat(target)
    return true
  } catch {
    return false
  }
}

/**
 * Whether a path is a directory.
 * @param {string} target
 * @returns {Promise<boolean>}
 */
async function isDirectory(target) {
  try {
    return (await stat(target)).isDirectory()
  } catch {
    return false
  }
}

/**
 * Merge the contents of `src` into `dest`, keeping both sets of files.
 *
 * A name collision on a file becomes `<stamp>-<name>` so nothing is
 * overwritten; a collision on a directory is merged recursively.
 *
 * @param {string} src - directory whose contents move.
 * @param {string} dest - directory that receives them.
 * @param {number} depth - remaining recursion depth.
 * @param {string} stamp - timestamp suffix for colliding names.
 * @param {(line: string) => void} log - audit logger.
 */
async function mergeDirectory(src, dest, depth, stamp, log) {
  let entries
  try {
    entries = await readdir(src, { withFileTypes: true })
  } catch (error) {
    log(`tmp-sweep.merge-failed dir=${safeText(src)} error=${safeText(error?.message ?? error)}`)
    return
  }
  for (const entry of entries) {
    const from = path.join(src, entry.name)
    let to = path.join(dest, entry.name)
    try {
      if (await exists(to)) {
        if (entry.isDirectory() && depth > 0) {
          await mergeDirectory(from, to, depth - 1, stamp, log)
          await rmdir(from).catch(() => {})
          continue
        }
        to = path.join(dest, `${stamp}-${entry.name}`)
        if (await exists(to)) {
          log(`tmp-sweep.merge-skip name=${safeText(entry.name)}`)
          continue
        }
      }
      await rename(from, to)
    } catch (error) {
      log(`tmp-sweep.merge-failed name=${safeText(entry.name)} error=${safeText(error?.message ?? error)}`)
    }
  }
}
