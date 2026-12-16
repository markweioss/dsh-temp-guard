/**
 * Silent redirection of temporary artifacts into the session's task directory.
 *
 * The root-level rules only look at the FIRST path segment of a write, so a
 * model that writes into `<root>/_tmp/<some other name>/file.txt` leaves a
 * non-conforming directory behind: the unified temp directory is a free-for-all
 * zone. The task directory is supposed to be the single home of a session's
 * intermediate artifacts, so this module closes that gap:
 *
 *   1. `canonicalizeTmpPath` maps every path under `<root>/<tmpDir>/` whose
 *      first segment is not a conforming task-directory name onto
 *      `<taskDir>/<segment>/...`;
 *   2. `planRewrite` turns that mapping into a tool-argument rewrite (file
 *      tools, patch headers, read tools), so the call runs against the
 *      canonical path without the model having to notice anything;
 *   3. `relocateExisting` carries an already existing file over, so a write
 *      never leaves a stale copy behind.
 *
 * The rewrite happens in the `tools/pre-execute` gate: the pipeline deep-freezes
 * the parsed arguments, but the execution object itself is mutable, so the
 * plugin replaces `exec.arguments` before the tool body runs.
 *
 * Pure module: no cordis, no ctx, no side effects beyond the explicit
 * `relocateExisting` call.
 *
 * @module dsh-temp-guard/redirect
 */

import { existsSync, lstatSync, mkdirSync, renameSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { READ_TOOLS } from './guard.mjs'

export { READ_TOOLS }

/** Argument keys that may carry a filesystem path (same order as the guard). */
export const PATH_KEYS = ['file_path', 'path', 'filePath']

/** Patch header lines that name a path the patch creates or updates. */
const PATCH_HEADER_RE = /^(\s*\*\*\* (?:Add File|Update File):)(.*)$/
const PATCH_MOVE_RE = /^(\*\*\* Move to:)(.*)$/

/**
 * Case-insensitive filesystems (Windows, default macOS).
 * @param {string} platform
 * @returns {boolean}
 */
function isCaseInsensitivePlatform(platform) {
  return platform === 'win32' || platform === 'darwin'
}

/**
 * Compare two path segments under the platform's case rule.
 * @param {unknown} left
 * @param {unknown} right
 * @param {string} [platform]
 * @returns {boolean}
 */
export function sameName(left, right, platform = process.platform) {
  const a = String(left ?? '')
  const b = String(right ?? '')
  if (a.length === 0 || b.length === 0) return false
  return isCaseInsensitivePlatform(platform) ? a.toLowerCase() === b.toLowerCase() : a === b
}

/**
 * Whether a `path.relative` result escapes the base directory.
 *
 * Only a whole `..` segment means "outside"; a name like `.._tmp_x` is inside.
 * @param {string} rel
 * @returns {boolean}
 */
function isOutside(rel) {
  if (typeof rel !== 'string' || rel.length === 0) return true
  if (path.isAbsolute(rel)) return true
  return rel.split(/[\\/]+/, 1)[0] === '..'
}

/**
 * Map a path under `<root>/<tmpDir>/` onto the session's task directory.
 *
 * A path is redirected when
 *   - it lives under the unified temp directory, and
 *   - its first segment below that directory is NOT a conforming task
 *     directory name (see `taskDirNamePattern`), and
 *   - that segment is not the quarantine folder.
 *
 * @param {object} options
 * @param {string} options.root - workspace root.
 * @param {string} [options.cwd] - base for relative paths (defaults to root).
 * @param {string} options.rawPath - the path as the model wrote it.
 * @param {object} options.config - compiled config (needs `tmpDirName`,
 *   `quarantineDirName`, `taskDirPattern`).
 * @param {string} options.taskDir - absolute path of the session's task dir.
 * @param {string} [options.platform]
 * @returns {{ original: string, canonical: string, segment: string } | undefined}
 */
export function canonicalizeTmpPath({
  root,
  cwd,
  rawPath,
  config,
  taskDir,
  platform = process.platform,
}) {
  if (typeof rawPath !== 'string' || rawPath.trim().length === 0) return undefined
  if (typeof root !== 'string' || root.length === 0) return undefined
  if (typeof taskDir !== 'string' || taskDir.length === 0) return undefined
  if (config === null || typeof config !== 'object') return undefined

  const base = typeof cwd === 'string' && cwd.length > 0 ? cwd : root
  const absoluteRoot = path.resolve(root)
  const absolute = path.resolve(base, rawPath.trim())
  const rel = path.relative(absoluteRoot, absolute)
  if (isOutside(rel)) return undefined

  const parts = rel.split(/[\\/]+/).filter(Boolean)
  // parts[0] = the unified temp dir; parts[1] = the first segment below it.
  if (parts.length < 2) return undefined
  if (!sameName(parts[0], config.tmpDirName, platform)) return undefined

  const segment = parts[1]
  if (sameName(segment, config.quarantineDirName, platform)) return undefined
  if (isConformingTaskDirName(segment, config.taskDirPattern)) return undefined

  return { original: absolute, canonical: path.join(taskDir, segment, ...parts.slice(2)), segment }
}

/**
 * Whether a directory name has the shape the task-directory template produces.
 * @param {string} name
 * @param {RegExp} pattern - compiled task-directory name pattern.
 * @returns {boolean}
 */
export function isConformingTaskDirName(name, pattern) {
  if (typeof name !== 'string' || name.length === 0) return false
  if (pattern === undefined || pattern === null) return false
  try {
    return pattern.test(name)
  } catch {
    return false
  }
}

/**
 * Plan the argument rewrite of one tool call.
 *
 * Only the tools that carry a real path are touched: the file tools
 * (`write` / `edit` / `str_replace_editor`), the patch tool (`apply_patch`) and
 * the read tools. Shell commands are opaque text and are left to the turn-end
 * sweep.
 *
 * @param {{ name?: string, arguments?: Record<string, unknown> }} exec
 * @param {object} context - `{ root, cwd, config, taskDir, platform }`.
 * @returns {{ args: Record<string, unknown>, changes: Array<{ from: string, to: string }> } | undefined}
 */
export function planRewrite(exec, context) {
  const args = exec?.arguments
  if (args === null || typeof args !== 'object') return undefined
  const tool = typeof exec.name === 'string' ? exec.name : ''
  if (tool.length === 0) return undefined
  const config = context?.config
  if (config === null || typeof config !== 'object') return undefined

  if (config.patchTools.has(tool)) {
    const patch = args.input
    if (typeof patch !== 'string' || patch.length === 0) return undefined
    const rewritten = rewritePatch(patch, context)
    if (rewritten === undefined) return undefined
    return { args: { ...args, input: rewritten.text }, changes: rewritten.changes }
  }

  const isRead = config.readTools.has(tool)
  if (!config.fsTools.has(tool) && !isRead) return undefined

  const key = pickPathKey(args)
  if (key === undefined) return undefined
  const mapped = canonicalizeTmpPath({
    root: context.root,
    cwd: context.cwd,
    rawPath: args[key],
    config,
    taskDir: context.taskDir,
    platform: context.platform,
  })
  if (mapped === undefined) return undefined
  if (isRead && !shouldRedirectRead(mapped)) return undefined
  // One change shape for every branch: `{ from, to }` (the absolute original
  // path and its canonical home).
  return { args: { ...args, [key]: mapped.canonical }, changes: [{ from: mapped.original, to: mapped.canonical }] }
}

/**
 * Carry an already existing file to its canonical home.
 *
 * Only plain files move; directories are merged by the turn-end sweep. A file
 * that already exists at the canonical path is left alone (the sweep merges it
 * later with a unique name).
 *
 * @param {string} from
 * @param {string} to
 * @returns {boolean} whether the file was moved.
 */
export function relocateExisting(from, to) {
  try {
    if (!existsSync(from)) return false
    if (existsSync(to)) return false
    const stats = lstatSync(from)
    if (!stats.isFile()) return false
    mkdirSync(path.dirname(to), { recursive: true })
    renameSync(from, to)
    return true
  } catch {
    return false
  }
}

/**
 * Read tools follow the mapping only when the canonical copy is the real file:
 * an existing original wins when the canonical path does not exist, so files
 * that were placed under `_tmp/` by hand stay readable.
 * @param {{ original: string, canonical: string }} mapped
 * @returns {boolean}
 */
function shouldRedirectRead(mapped) {
  try {
    if (existsSync(mapped.canonical)) return true
    if (existsSync(mapped.original)) return false
  } catch {
    /* fall through to the canonical path */
  }
  return true
}

/**
 * Rewrite the paths a Codex-style patch creates or updates.
 *
 * The rewritten path is relative to the session working directory (the DSH
 * patch parser resolves patch paths that way) and uses forward slashes.
 *
 * @param {string} patch
 * @param {object} context
 * @returns {{ text: string, changes: Array<{ from: string, to: string }> } | undefined}
 */
function rewritePatch(patch, context) {
  const changes = []
  const lines = patch.split(/\r?\n/)
  let changed = false
  const out = lines.map(line => {
    const match = PATCH_HEADER_RE.exec(line) ?? PATCH_MOVE_RE.exec(line)
    if (match === null) return line
    const prefix = match[1]
    const rawPath = match[2].trim()
    if (rawPath.length === 0) return line
    const mapped = canonicalizeTmpPath({
      root: context.root,
      cwd: context.cwd,
      rawPath,
      config: context.config,
      taskDir: context.taskDir,
      platform: context.platform,
    })
    if (mapped === undefined) return line
    changed = true
    changes.push({ from: mapped.original, to: mapped.canonical })
    return `${prefix} ${toPatchPath(context.cwd, mapped.canonical)}`
  })
  if (!changed) return undefined
  return { text: out.join('\n'), changes }
}

/**
 * Render a canonical path the way a patch header expects it.
 * @param {string | undefined} cwd
 * @param {string} canonical
 * @returns {string}
 */
function toPatchPath(cwd, canonical) {
  const base = typeof cwd === 'string' && cwd.length > 0 ? cwd : undefined
  let value = canonical
  if (base !== undefined) {
    const relative = path.relative(base, canonical)
    if (relative.length > 0 && !isOutside(relative)) value = relative
  }
  return value.split(path.sep).join('/')
}

/**
 * First string-valued filesystem argument key.
 * @param {Record<string, unknown>} args
 * @returns {string | undefined}
 */
function pickPathKey(args) {
  for (const key of PATH_KEYS) {
    const value = args[key]
    if (typeof value === 'string' && value.trim().length > 0) return key
  }
  return undefined
}
