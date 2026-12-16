/**
 * Task-scoped temporary directory resolution.
 *
 * The guard must tell the model WHERE a temporary artifact belongs, not just
 * that the write was refused. This module owns that answer:
 *
 *   1. task name  — the session title first (DSH's session-title service
 *      generates a human-readable title from the first prompt), falling back to
 *      the first user message captured from the session event stream, and
 *      finally to a neutral placeholder;
 *   2. directory  — `<workspaceRoot>/<tmpDirName>/<YYYYMMDD>_<taskName>`, so a
 *      task directory is self-describing and time-ordered (the convention used
 *      by openclaw-style workspaces);
 *   3. creation   — the directory is created on demand, i.e. exactly when a
 *      denial points the model at it, so a workspace never collects empty
 *      folders for sessions that did not need one.
 *
 * Nothing here touches the filesystem except `ensure()`, which is called only
 * on the denial path.
 *
 * @module dsh-temp-guard/task-dir
 */

import { existsSync, mkdirSync, renameSync } from 'node:fs'
import path from 'node:path'

/** Characters Windows forbids in a file name. */
const INVALID_FILENAME_CHARS = /[<>:"/\\|?*]/g

/** Harness-injected context blocks that are not part of the user's task. */
const SYSTEM_REMINDER = /<system-reminder>[\s\S]*?<\/system-reminder>/gi

/** Windows device names that cannot be used as a directory name. */
const RESERVED_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i

/** Longest task name kept in a directory name. */
const DEFAULT_MAX_TASK_NAME_LENGTH = 40

/** Whether a code point is a control character. */
function isControlCode(code) {
  return code < 32 || code === 127
}

/**
 * Remove control characters without relying on escape sequences in source.
 * @param {string} text
 * @returns {string}
 */
function stripControlChars(text) {
  let out = ''
  for (const character of String(text)) {
    const code = character.codePointAt(0)
    if (!isControlCode(code)) out += character
  }
  return out
}

/**
 * Turn arbitrary text into a safe, readable directory-name fragment.
 *
 * The first meaningful line wins (a task is usually described in one line),
 * harness reminders are dropped, forbidden characters become `-`, and the
 * result is trimmed to a sane length.
 *
 * @param {unknown} raw - candidate task name.
 * @param {number} [maxLength] - maximum number of characters kept.
 * @returns {string} a safe fragment, possibly empty.
 */
export function sanitizeTaskName(raw, maxLength = DEFAULT_MAX_TASK_NAME_LENGTH) {
  if (typeof raw !== 'string') return ''
  const limit =
    Number.isFinite(maxLength) && maxLength > 0 ? Math.floor(maxLength) : DEFAULT_MAX_TASK_NAME_LENGTH

  let text = stripControlChars(raw.replace(SYSTEM_REMINDER, ' '))
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (trimmed.length > 0) {
      text = trimmed
      break
    }
  }

  text = text.replace(INVALID_FILENAME_CHARS, '-')
  text = text.replace(/\s+/g, ' ').trim()
  // Windows silently strips trailing dots and spaces, so drop them ourselves.
  text = text.replace(/[. ]+$/g, '')
  if (text.length > limit) text = text.slice(0, limit).trim().replace(/[. ]+$/g, '')
  if (RESERVED_NAMES.test(text)) text = `${text}_`
  return text
}

/**
 * Local calendar date as `YYYYMMDD` (the directory prefix).
 * @param {Date} [now]
 * @returns {string}
 */
export function localDateStamp(now = new Date()) {
  const year = String(now.getFullYear())
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${year}${month}${day}`
}

/**
 * Render the task directory name from a template.
 *
 * Supported placeholders: `{date}` (local `YYYYMMDD`) and `{task}` (the
 * sanitized task name). A template without placeholders is used verbatim.
 *
 * @param {string} template
 * @param {{ date: string, task: string }} parts
 * @returns {string}
 */
export function formatTaskDirName(template, parts) {
  const text =
    typeof template === 'string' && template.trim().length > 0 ? template.trim() : '{date}_{task}'
  return text.split('{date}').join(parts.date).split('{task}').join(parts.task)
}

/**
 * Compile the shape a task-directory name must have.
 *
 * The pattern is derived from the configured template: `{date}` becomes the
 * local `YYYYMMDD` stamp, `{task}` becomes "any name without a path
 * separator", and every other character is matched literally. A directory
 * under the unified temp dir whose name does not match is therefore not a
 * task directory — the redirect uses this to tell "somebody else's task
 * folder" apart from "a folder the model invented".
 *
 * @param {string} template
 * @returns {RegExp}
 */
export function taskDirNamePattern(template) {
  const text =
    typeof template === 'string' && template.trim().length > 0 ? template.trim() : '{date}_{task}'
  const escaped = text
    .split('{date}')
    .join('\u0001')
    .split('{task}')
    .join('\u0002')
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .split('\u0001')
    .join('\\d{8}')
    .split('\u0002')
    .join('[^\\\\/]+')
  try {
    return new RegExp(`^${escaped}$`)
  } catch {
    return /^\d{8}_[^\\/]+$/
  }
}

/**
 * Create the resolver that maps a session to its task directory.
 *
 * @param {object} options
 * @param {any} options.ctx - Cordis context (used to read the session-title service).
 * @param {() => object} options.getConfig - live compiled config.
 * @param {(line: string) => void} [options.log] - audit logger.
 * @returns {{
 *   captureUserMessage: (session: any, event: any) => void,
 *   resolve: (session: any, root: string) => object | undefined,
 *   ensure: (entry: object) => boolean,
 *   forget: (session: any) => void,
 * }}
 */
export function createTaskDirResolver({ ctx, getConfig, log = () => {} }) {
  /** session id -> { taskName, source, dirName, root, dirPath } */
  const entries = new Map()
  /** session id -> first user message text */
  const firstMessages = new Map()
  /** session id -> task name pinned by the user (overrides title and message) */
  const overrides = new Map()

  const sessionIdOf = session => {
    const id = session?.id
    return typeof id === 'string' && id.length > 0 ? id : ''
  }

  /** Current session title, or an empty string when unavailable. */
  const titleOf = session => {
    try {
      const service = ctx.get('sessionTitle')
      if (service === undefined || service === null || typeof service.get !== 'function') return ''
      const snapshot = service.get(session)
      const title = snapshot?.title
      return typeof title === 'string' ? title : ''
    } catch (error) {
      log(`taskdir.title-failed error=${safeText(error?.message ?? error)}`)
      return ''
    }
  }

  /**
   * Remember the first user message so the task name survives a session-title
   * service that has not produced a title yet.
   */
  const captureUserMessage = (session, event) => {
    try {
      const id = sessionIdOf(session)
      if (id.length === 0 || firstMessages.has(id)) return
      const data = event?.data
      if (data?.source?.kind !== undefined && data.source.kind !== 'user') return
      const content = Array.isArray(data?.content) ? data.content : []
      const parts = []
      for (const block of content) {
        if (block && block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
      }
      const text = parts.join('\n').trim()
      if (text.length === 0) return
      firstMessages.set(id, text)
    } catch (error) {
      log(`taskdir.capture-failed error=${safeText(error?.message ?? error)}`)
    }
  }

  /**
   * Resolve (and cache) the task directory of a session.
   *
   * The cached entry keeps the directory stable for the whole session. When
   * the name changes — a session title that arrives late, or an explicit
   * override — the directory is renamed to the new name as long as that name
   * is free, so one session always owns exactly one folder.
   *
   * @param {any} session
   * @param {string} root - workspace root.
   * @returns {object | undefined} the cached entry.
   */
  const resolve = (session, root) => {
    const id = sessionIdOf(session)
    if (id.length === 0 || typeof root !== 'string' || root.length === 0) return undefined
    const config = getConfig()
    const maxLength = config.taskNameMaxLength

    const title = sanitizeTaskName(titleOf(session), maxLength)
    const message = sanitizeTaskName(firstMessages.get(id) ?? '', maxLength)
    const override = overrides.get(id)
    const pinned = override !== undefined && override.length > 0
    const taskName = pinned
      ? override
      : title.length > 0
        ? title
        : message.length > 0
          ? message
          : 'task'
    const source = pinned
      ? 'override'
      : title.length > 0
        ? 'title'
        : message.length > 0
          ? 'message'
          : 'fallback'

    let entry = entries.get(id)
    const dirName = formatTaskDirName(config.taskDirTemplate, {
      date: localDateStamp(),
      task: taskName,
    })
    if (entry === undefined) {
      entry = { taskName, source, dirName, root }
      entries.set(id, entry)
    } else if (entry.dirName !== dirName) {
      // The name changed (late title or explicit override): rename the
      // directory when the new name is free, so the session keeps one folder.
      const oldPath = path.join(entry.root, config.tmpDirName, entry.dirName)
      const newPath = path.join(root, config.tmpDirName, dirName)
      if (oldPath !== newPath && !existsSync(newPath)) {
        try {
          if (existsSync(oldPath)) {
            renameSync(oldPath, newPath)
            log(`taskdir.renamed from=${safeText(oldPath)} to=${safeText(newPath)}`)
          }
          entry.taskName = taskName
          entry.source = source
          entry.dirName = dirName
        } catch (error) {
          log(`taskdir.rename-failed error=${safeText(error?.message ?? error)}`)
        }
      } else if (existsSync(newPath)) {
        log(`taskdir.rename-conflict dir=${safeText(newPath)}`)
      }
    }

    entry.root = root
    entry.dirPath = path.join(root, config.tmpDirName, entry.dirName)
    return entry
  }

  /**
   * Create the task directory on demand.
   * @param {object} entry
   * @returns {boolean} whether the directory exists afterwards.
   */
  const ensure = entry => {
    if (entry === undefined || typeof entry.dirPath !== 'string' || entry.dirPath.length === 0) {
      return false
    }
    try {
      mkdirSync(entry.dirPath, { recursive: true })
      return true
    } catch (error) {
      log(`taskdir.mkdir-failed dir=${safeText(entry.dirPath)} error=${safeText(error?.message ?? error)}`)
      return false
    }
  }

  const forget = session => {
    const id = sessionIdOf(session)
    if (id.length === 0) return
    entries.delete(id)
    firstMessages.delete(id)
    overrides.delete(id)
  }

  /**
   * Pin the task name of a session: the pinned name wins over the session
   * title and over the first user message.
   *
   * @param {any} session
   * @param {string} name - the requested task name.
   * @returns {string | undefined} the sanitized name, or undefined when the
   *   request is unusable (no session, empty name).
   */
  const setOverride = (session, name) => {
    const id = sessionIdOf(session)
    if (id.length === 0) return undefined
    const sanitized = sanitizeTaskName(name, getConfig().taskNameMaxLength)
    if (sanitized.length === 0) return undefined
    overrides.set(id, sanitized)
    return sanitized
  }

  /**
   * Drop the pinned task name; the session title takes over again.
   * @param {any} session
   * @returns {boolean} whether an override was removed.
   */
  const clearOverride = session => {
    const id = sessionIdOf(session)
    if (id.length === 0) return false
    return overrides.delete(id)
  }

  /**
   * The pinned task name of a session, if any.
   * @param {any} session
   * @returns {string | undefined}
   */
  const overrideOf = session => {
    const id = sessionIdOf(session)
    if (id.length === 0) return undefined
    return overrides.get(id)
  }

  return { captureUserMessage, resolve, ensure, forget, setOverride, clearOverride, overrideOf }
}

/** One-line log-safe text. */
function safeText(value) {
  return stripControlChars(String(value ?? '')).replace(/\r/g, ' ').replace(/\n/g, ' ').slice(0, 300)
}
