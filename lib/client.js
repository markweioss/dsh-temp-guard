/**
 * Browser half of dsh-temp-guard: the graphical settings page on the DSH
 * Web Plugins page (row configuration for `@markweioss/dsh-temp-guard#temp-file-guard`).
 *
 * It is hand-written in the DSH client bundle format (`__ModuleLoader__.load`)
 * so the package needs no client build step. The page reads the form that the
 * Plugins page hands over (`{ state, mutate }`) and writes the whole live config
 * through `form.mutate` with `{ op: 'set', path, value }` operations. The Host
 * Config schema is root-volatile, so saved values apply without a remount.
 */

window.__ModuleLoader__.load({
  id: '@markweioss/dsh-temp-guard',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

    const React = require('react')

    /** Locale namespace of this page's copy. */
    const NS = 'settings.dsh-temp-guard'
    /** Loader entry id (also the settings namespace of the row). */
    const ROW_ID = 'temp-file-guard'
    /** Package name; the row config slot key is `<package>#<row id>`. */
    const PACKAGE_NAME = '@markweioss/dsh-temp-guard'

    const zh = {
      summary: '把临时产物统一收进当前任务的临时目录 _tmp/<日期>_<任务名>/，根目录只留正式交付物。',
      title: '任务临时文件守卫',
      description: '临时目录名、任务目录命名规则、拦截规则、清扫策略与日志。保存后立即生效，无需重启。',
      loading: '正在读取配置…',
      unavailable: '当前部署未提供可编辑的配置（插件未加载或配置只读）。',
      readOnly: '当前配置只读。',
      save: '保存',
      saving: '保存中…',
      reset: '恢复默认',
      saved: '已保存，立即生效。',
      failed: '保存失败，请检查取值后重试。',
      invalid: '有字段格式不正确。',
      listHint: '每行一个值。',
      base: '默认值',
      field_enabled: '启用插件',
      field_enabled_hint: '关闭后所有拦截与清扫立即停止（无需重启）。',
      field_mode: '运行模式',
      field_mode_hint: 'deny = 直接拒绝并给出任务目录路径；warn = 只记录 would-deny，便于灰度。',
      field_tmpDirName: '统一临时目录名',
      field_tmpDirName_hint: '工作区根目录下的临时目录，默认 _tmp。',
      field_taskDirTemplate: '任务目录命名规则',
      field_taskDirTemplate_hint: '占位符 {date}=当天日期(YYYYMMDD)，{task}=任务名（取会话标题，回落首条用户消息）。默认 {date}_{task}。',
      field_taskNameMaxLength: '任务名最大长度',
      field_taskNameMaxLength_hint: '目录名里保留的任务名长度，默认 40。',
      field_autoCreateTaskDir: '自动创建任务目录',
      field_autoCreateTaskDir_hint: '开启后，拦截时会立刻建好任务目录并把绝对路径告诉模型。',
      field_allowRootNames: '额外放行的根目录名',
      field_allowRootNames_hint: '每行一个；在默认规则之上追加。',
      field_denyNamePatterns: '临时目录名规则（正则）',
      field_denyNamePatterns_hint: '每行一个正则，整体替换默认值；留空表示使用默认值。',
      field_denyFileExtensions: '临时文件扩展名',
      field_denyFileExtensions_hint: '每行一个，如 .log；留空关闭扩展名规则。',
      field_extraWriteTools: '额外的文件类工具',
      field_extraWriteTools_hint: '每行一个工具名（按 file_path/path 参数判定）。',
      field_extraShellTools: '额外的命令类工具',
      field_extraShellTools_hint: '每行一个工具名（按 command/text 参数判定）。',
      field_quarantine: '回合结束清扫',
      field_quarantine_hint: 'strict = 把本轮新增的根目录临时项移入任务目录；off = 关闭清扫。',
      field_quarantineDirName: '清扫兜底子目录',
      field_quarantineDirName_hint: '拿不到任务目录时的兜底位置，位于统一临时目录下，默认 _quarantine。',
      field_redirectTmpEntries: '临时目录内自动归位',
      field_redirectTmpEntries_hint: '开启后，写入统一临时目录下非任务目录的路径会被静默改写到当前任务目录（模型无感），已存在的文件一并搬过去。',
      field_sweepTmpEntries: '回合结束归位临时目录',
      field_sweepTmpEntries_hint: '开启后，回合结束时把统一临时目录下不合规的条目移入当前任务目录，使 _tmp/ 只存放任务目录。',
      field_tmpKeepPatterns: '临时目录内保留的名字（正则）',
      field_tmpKeepPatterns_hint: '每行一个正则；命中的条目在归位时保持原位，默认保留 archive 开头的目录。',
      field_workspaceRoot: '固定工作区根目录',
      field_workspaceRoot_hint: '留空表示跟随当前会话；仅多工作区部署需要固定。',
      field_logFile: '日志文件',
      field_logFile_hint: '留空表示不写日志；相对路径相对插件目录。',
      field_reasonTemplate: '拒绝文案',
      field_reasonTemplate_hint: '支持 {name}、{tmpDir}、{taskDir} 占位符；留空使用默认文案。',
      mode_deny: 'deny（拒绝）',
      mode_warn: 'warn（仅记录）',
      quarantine_strict: 'strict（清扫）',
      quarantine_off: 'off（关闭）',
    }

    const en = {
      summary: 'Routes temporary artifacts into the session task directory _tmp/<date>_<task>/ and keeps the workspace root for deliverables only.',
      title: 'Task temp guard',
      description: 'Temp directory, task directory naming, deny rules, sweep policy and logging. Saves apply immediately, no restart.',
      loading: 'Loading configuration…',
      unavailable: 'This deployment exposes no editable configuration (plugin not loaded, or configuration is read-only).',
      readOnly: 'Configuration is read-only.',
      save: 'Save',
      saving: 'Saving…',
      reset: 'Reset to defaults',
      saved: 'Saved; applies immediately.',
      failed: 'Save failed; check the values and retry.',
      invalid: 'Some fields are invalid.',
      listHint: 'One value per line.',
      base: 'Default',
      field_enabled: 'Enabled',
      field_enabled_hint: 'Turning it off immediately stops all enforcement and sweeping (no restart).',
      field_mode: 'Mode',
      field_mode_hint: 'deny = reject and point at the task directory; warn = only log would-deny (staged rollout).',
      field_tmpDirName: 'Unified temp directory',
      field_tmpDirName_hint: 'Temp directory at the workspace root; default _tmp.',
      field_taskDirTemplate: 'Task directory name template',
      field_taskDirTemplate_hint: 'Placeholders: {date}=today (YYYYMMDD), {task}=task name (session title, falling back to the first user message). Default {date}_{task}.',
      field_taskNameMaxLength: 'Maximum task name length',
      field_taskNameMaxLength_hint: 'How much of the task name is kept in the directory name; default 40.',
      field_autoCreateTaskDir: 'Create the task directory automatically',
      field_autoCreateTaskDir_hint: 'When on, a denial creates the task directory right away and hands the model its absolute path.',
      field_allowRootNames: 'Extra allowed root names',
      field_allowRootNames_hint: 'One per line; appended on top of the defaults.',
      field_denyNamePatterns: 'Temp directory name patterns (regex)',
      field_denyNamePatterns_hint: 'One regex per line, replacing the defaults; empty keeps the defaults.',
      field_denyFileExtensions: 'Temp file extensions',
      field_denyFileExtensions_hint: 'One per line, e.g. .log; empty disables the extension rule.',
      field_extraWriteTools: 'Extra file tools',
      field_extraWriteTools_hint: 'One tool name per line (judged by file_path/path arguments).',
      field_extraShellTools: 'Extra shell tools',
      field_extraShellTools_hint: 'One tool name per line (judged by command/text arguments).',
      field_quarantine: 'Turn-end sweep',
      field_quarantine_hint: 'strict = move new root temp entries into the task directory; off = disable the sweep.',
      field_quarantineDirName: 'Sweep fallback directory',
      field_quarantineDirName_hint: 'Used when no task directory is available; lives inside the unified temp dir, default _quarantine.',
      field_redirectTmpEntries: 'Redirect temp entries',
      field_redirectTmpEntries_hint: 'When on, a write into a non-task folder under the unified temp dir is silently rewritten into the current task directory; existing files are carried over.',
      field_sweepTmpEntries: 'Sweep the temp directory at turn end',
      field_sweepTmpEntries_hint: 'When on, entries under the unified temp dir that are not task directories move into the current task directory at the end of a turn.',
      field_tmpKeepPatterns: 'Kept temp entries (regex)',
      field_tmpKeepPatterns_hint: 'One regex per line; matching entries are left in place. By default archive-* folders are kept.',
      field_workspaceRoot: 'Pinned workspace root',
      field_workspaceRoot_hint: 'Leave empty to follow the session; pin it only for multi-workspace deployments.',
      field_logFile: 'Log file',
      field_logFile_hint: 'Empty disables logging; relative paths resolve against the plugin directory.',
      field_reasonTemplate: 'Denial text',
      field_reasonTemplate_hint: 'Supports {name}, {tmpDir} and {taskDir}; empty uses the default text.',
      mode_deny: 'deny (reject)',
      mode_warn: 'warn (log only)',
      quarantine_strict: 'strict (sweep)',
      quarantine_off: 'off (disabled)',
    }

    const FIELDS = [
      { key: 'enabled', kind: 'boolean' },
      { key: 'mode', kind: 'select', options: ['deny', 'warn'] },
      { key: 'quarantine', kind: 'select', options: ['strict', 'off'] },
      { key: 'tmpDirName', kind: 'text' },
      { key: 'taskDirTemplate', kind: 'text' },
      { key: 'taskNameMaxLength', kind: 'number' },
      { key: 'autoCreateTaskDir', kind: 'boolean' },
      { key: 'quarantineDirName', kind: 'text' },
      { key: 'redirectTmpEntries', kind: 'boolean' },
      { key: 'sweepTmpEntries', kind: 'boolean' },
      { key: 'tmpKeepPatterns', kind: 'list' },
      { key: 'allowRootNames', kind: 'list' },
      { key: 'denyNamePatterns', kind: 'list' },
      { key: 'denyFileExtensions', kind: 'list' },
      { key: 'extraWriteTools', kind: 'list' },
      { key: 'extraShellTools', kind: 'list' },
      { key: 'workspaceRoot', kind: 'text' },
      { key: 'logFile', kind: 'text' },
      { key: 'reasonTemplate', kind: 'textarea' },
    ]

    /** Default task name length used when the field cannot be parsed. */
    const DEFAULT_TASK_NAME_MAX_LENGTH = 40

    const h = React.createElement

    /** Editable draft: arrays become newline-separated text. */
    function toDraft(value) {
      const draft = {}
      for (const field of FIELDS) {
        const current = value?.[field.key]
        if (field.kind === 'list') draft[field.key] = Array.isArray(current) ? current.join('\n') : ''
        else if (field.kind === 'boolean') draft[field.key] = current === true
        else draft[field.key] = current === undefined || current === null ? '' : String(current)
      }
      return draft
    }

    /** Convert one draft field back to the JSON-shaped config value. */
    function fromDraft(field, raw) {
      if (field.kind === 'boolean') return raw === true
      if (field.kind === 'list') {
        return String(raw ?? '')
          .split(/\r?\n/)
          .map(line => line.trim())
          .filter(line => line.length > 0)
      }
      if (field.kind === 'number') {
        const parsed = Number.parseInt(String(raw ?? '').trim(), 10)
        return Number.isFinite(parsed) ? parsed : DEFAULT_TASK_NAME_MAX_LENGTH
      }
      return String(raw ?? '').trim()
    }

    function sameJson(a, b) {
      return JSON.stringify(a) === JSON.stringify(b)
    }

    function label(t, key) {
      const value = t(`field_${key}`)
      return value === `field_${key}` ? key : value
    }

    function hint(t, key) {
      const value = t(`field_${key}_hint`)
      return value === `field_${key}_hint` ? '' : value
    }

    const inputStyle = {
      width: '100%',
      boxSizing: 'border-box',
      padding: '6px 8px',
      borderRadius: 6,
      border: '1px solid var(--dsw-color-border, #d0d7de)',
      background: 'var(--dsw-color-bg, #ffffff)',
      color: 'var(--dsw-color-text, #1f2328)',
      font: 'inherit',
    }

    const buttonStyle = {
      padding: '6px 14px',
      borderRadius: 6,
      border: '1px solid var(--dsw-color-border, #d0d7de)',
      background: 'var(--dsw-color-bg-subtle, #f6f8fa)',
      color: 'var(--dsw-color-text, #1f2328)',
      cursor: 'pointer',
      font: 'inherit',
    }

    function Field({ field, t, value, disabled, onChange }) {
      const id = `temp-file-guard-${field.key}`
      let control
      if (field.kind === 'boolean') {
        control = h('input', {
          id,
          type: 'checkbox',
          checked: value === true,
          disabled,
          onChange: event => onChange(event.target.checked),
        })
      } else if (field.kind === 'select') {
        control = h(
          'select',
          { id, style: inputStyle, value, disabled, onChange: event => onChange(event.target.value) },
          field.options.map(option =>
            h('option', { key: option, value: option }, t(`${field.key}_${option}`)),
          ),
        )
      } else if (field.kind === 'textarea' || field.kind === 'list') {
        control = h('textarea', {
          id,
          style: { ...inputStyle, minHeight: field.kind === 'list' ? 72 : 88, resize: 'vertical' },
          value,
          disabled,
          spellCheck: false,
          onChange: event => onChange(event.target.value),
        })
      } else {
        control = h('input', {
          id,
          type: field.kind === 'number' ? 'number' : 'text',
          style: inputStyle,
          value,
          disabled,
          onChange: event => onChange(event.target.value),
        })
      }
      const text = hint(t, field.key)
      return h(
        'div',
        { key: field.key, style: { display: 'grid', gap: 4, padding: '8px 0' } },
        h('label', { htmlFor: id, style: { fontWeight: 600, fontSize: 13 } }, label(t, field.key)),
        control,
        field.kind === 'list' ? h('div', { style: { fontSize: 12, opacity: 0.65 } }, t('listHint')) : null,
        text ? h('div', { style: { fontSize: 12, opacity: 0.65 } }, text) : null,
      )
    }

    function SettingsPage(props) {
      const t = typeof props.t === 'function' ? props.t : key => key
      if (props.view === 'summary') return t('summary')

      const form = props.form
      if (!form || !form.state || form.state.status === 'loading') {
        return h('p', { style: { fontSize: 13, opacity: 0.7 } }, t('loading'))
      }
      const state = form.state
      const value = state.value
      if (!value || typeof value !== 'object') {
        return h('p', { style: { fontSize: 13, opacity: 0.7 } }, t('unavailable'))
      }
      const writable = state.writable !== false
      const [draft, setDraft] = React.useState(() => toDraft(value))
      const [busy, setBusy] = React.useState(false)
      const [message, setMessage] = React.useState('')
      const revision = state.revision

      React.useEffect(() => {
        setDraft(toDraft(state.value))
        setMessage('')
        // Reset the draft when the Host accepts/reloads a different revision.
      }, [revision])

      const edit = (key, next) => setDraft(current => ({ ...current, [key]: next }))

      const changed = FIELDS.flatMap(field => {
        const next = fromDraft(field, draft[field.key])
        return sameJson(next, value[field.key]) ? [] : [{ op: 'set', path: [field.key], value: next }]
      })

      const save = async () => {
        if (busy || !writable || changed.length === 0) return
        setBusy(true)
        setMessage('')
        try {
          const accepted = await form.mutate(changed, revision)
          setMessage(accepted ? t('saved') : t('failed'))
        } catch {
          setMessage(t('failed'))
        } finally {
          setBusy(false)
        }
      }

      const reset = async () => {
        if (busy || !writable) return
        setBusy(true)
        setMessage('')
        try {
          const accepted = await form.mutate(
            FIELDS.map(field => ({ op: 'unset', path: [field.key] })),
            revision,
          )
          setMessage(accepted ? t('saved') : t('failed'))
        } catch {
          setMessage(t('failed'))
        } finally {
          setBusy(false)
        }
      }

      return h(
        'section',
        { style: { display: 'grid', gap: 8 } },
        h('h3', { style: { margin: 0, fontSize: 16 } }, t('title')),
        h('p', { style: { margin: 0, fontSize: 13, opacity: 0.75 } }, t('description')),
        writable ? null : h('p', { style: { margin: 0, fontSize: 13, opacity: 0.75 } }, t('readOnly')),
        h(
          'div',
          null,
          FIELDS.map(field =>
            h(Field, {
              key: field.key,
              field,
              t,
              disabled: !writable || busy,
              value: draft[field.key],
              onChange: next => edit(field.key, next),
            }),
          ),
        ),
        h(
          'div',
          { style: { display: 'flex', gap: 8, alignItems: 'center' } },
          h(
            'button',
            {
              type: 'button',
              style: { ...buttonStyle, opacity: changed.length === 0 || busy ? 0.6 : 1 },
              disabled: busy || !writable || changed.length === 0,
              onClick: save,
            },
            busy ? t('saving') : t('save'),
          ),
          h(
            'button',
            {
              type: 'button',
              style: buttonStyle,
              disabled: busy || !writable,
              onClick: reset,
            },
            t('reset'),
          ),
          message ? h('span', { style: { fontSize: 12, opacity: 0.8 } }, message) : null,
        ),
      )
    }

    /** Required client services. */
    const inject = ['slots', 'locale', 'configForms']

    function apply(ctx) {
      const t = ctx.locale.bind(NS)
      ctx.effect(
        () => ctx.locale.register(NS, { zh, en }),
        'dsh-temp-guard: settings dictionaries',
      )

      // A card under Plugins → "内置插件配置". This entry does not depend on
      // the package being installed as a bundle, so an absolute-path insert
      // (desktop profile) gets a visible settings card too. The page reuses
      // the same Config namespace form.
      ctx.effect(
        () =>
          ctx.slots.inject('plugins.item', () =>
            ctx.slots.register(
              {
                name: 'plugins.item',
                id: ROW_ID,
                order: 40,
                locale: NS,
                label: () => t('title'),
              },
              SettingsPage,
            ),
          ),
        'dsh-temp-guard: settings card',
      )

      // Also configure the bundle/row in place: Plugins → installed package →
      // row → Configure. Only meaningful once settings serves the namespace.
      ctx.effect(
        () =>
          ctx.configForms.whileServed([ROW_ID], () =>
            ctx.slots.inject('plugins.row.config', () =>
              ctx.slots.register(
                {
                  name: 'plugins.row.config',
                  id: ROW_ID,
                  key: `${PACKAGE_NAME}#${ROW_ID}`,
                  order: 40,
                  locale: NS,
                  label: () => t('title'),
                },
                SettingsPage,
              ),
            ),
          ),
        'dsh-temp-guard: row configure page',
      )
    }

    exports.apply = apply
    exports.inject = inject
    exports.NS = NS
    return module.exports
  },
})
