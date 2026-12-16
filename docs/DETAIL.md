# dsh-temp-guard — 使用说明

把临时产物挡在工作区根目录之外，并把「应该写到哪儿」精确到目录级：命中中间产物特征的写入会被拒绝，模型被告知当前任务的临时目录 `_tmp/<日期>_<任务名>/` 的绝对路径（该目录在拒绝的同时自动建好）。

## 为什么需要它

DeepSeek Harness 的默认约定是「工作区根目录只放正式交付物，中间文件一律进 `_tmp/<任务名>/`」。但这条约定只有文字约束，模型仍会把 `debug.log`、`build_ledger.py`、`sg_n1~3.png` 这类东西直接落在根目录，事后很难判断哪个是交付物、哪个是垃圾。

本插件把约定变成机制：在写入发生之前拦截，而不是事后清理；并且把落点从「一个大 `_tmp/`」细化成「按任务分目录」，避免不同任务的中间产物混在一起。

## 任务目录怎么来

| 步骤 | 取值 |
| --- | --- |
| 1. 任务名 | 会话标题（DSH `sessionTitle` 服务生成，通常取自首条提问）；标题不可用时回落**首条用户消息**（从 `session/event` 的 `user/message` 捕获）；再兜底为 `task` |
| 2. 目录名 | `taskDirTemplate`（默认 `{date}_{task}`），`{date}` 是本地日期 `YYYYMMDD`，`{task}` 是清洗后的任务名（去控制字符、去 `<system-reminder>` 块、非法字符转 `-`、截断到 `taskNameMaxLength`） |
| 3. 目录位置 | `<工作区根>/<tmpDirName>/<目录名>`，默认 `<工作区根>/_tmp/20261216_桩检合同核对/` |
| 4. 创建时机 | **只在真的发生拦截时创建**（`autoCreateTaskDir` 开启时）。放行的调用不产生任何目录，不留空文件夹 |

目录名在一次会话内保持稳定；如果标题比首条消息晚到，且旧目录还是空的，会自动改名。

## 四层拦截

| 层 | 入口 | 作用 |
| --- | --- | --- |
| 0 | `tools/pre-execute` | 审批提示**之前**就拒绝，不浪费一次授权往返 |
| 1 | `ctx.tools.guard()` | 单调 owner 策略，其他策略无法覆盖；按工具参数 + 会话当前工作目录判定 |
| 2 | `fs/write-intent` / `fs/edit-intent` | DSH 已解析路径（cwd 生效、realpath 已知）后再判，符号链接/目录联接藏不住根级临时项 |
| 3 | 回合结束清扫 | shell 绕过兜底：本轮新增的根级临时项被移入**当前任务目录** |

层 0/1/2 判定的是同一条规则：取路径第一段，命中放行名单（`_tmp`、`allowRootNames`）→ 放行；命中「临时目录名规则」或「根级临时扩展名」→ 拒绝。层 2 额外覆盖 `apply_patch`（DSH 0.2.2+）里所有新增/修改路径。

## 静默归位：`_tmp/` 里只允许任务目录

放行名单里有 `_tmp`，所以模型写 `_tmp/scratch/x.txt` 这类路径不会被拒绝——但它会在统一临时目录下留下第二个不受控的目录。本插件用两处机制把它收回来：

| 机制 | 时机 | 行为 |
| --- | --- | --- |
| 静默改写 | 层 0（`tools/pre-execute`，审批之前） | 路径落在 `_tmp/` 下、且第一段不是合规任务目录名时，把工具参数改写成 `<任务目录>/<原目录段>/…`；`apply_patch` 的 `Add File` / `Update File` / `Move to` 头一并改写。已存在的文件会被搬到新位置，模型不需要知道这件事 |
| 回合末归位 | 回合结束（层 3 同一趟清扫） | `_tmp/` 下不合规的条目被移入当前任务目录；`_quarantine`、其他会话的合规任务目录、命中 `tmpKeepPatterns` 的名字保持原位 |

合规任务目录名的形状由 `taskDirTemplate` 推导（默认 `^\d{8}_[^\\/]+$`），因此 `_tmp/20261216_桩检合同核对/` 不会被改写，也不会被归位。

## `/task-dir` 命令

任务名默认取会话标题（回落首条用户消息）。命令服务是可选依赖：本插件用 `ctx.inject(['commands'], …)` 延迟注册，没有该服务的主机照常加载守卫。

```text
/task-dir              # 显示当前任务目录、任务名与来源
/task-dir 桩检合同核对   # 钉住任务名：目录改名，已有文件一起搬过去
/task-dir reset        # 取消钉住，回到会话标题
```

改名遵循「新名字空闲才改名」的原则：目标目录已存在时保留原目录名并在日志里记录 `taskdir.rename-conflict`，不会覆盖任何文件。

## 配置

插件行配置（DSH 插件面板 → 该插件 → 配置）或 Web 端「插件 → 内置插件配置 → 任务临时文件守卫」：

| 键 | 默认值 | 说明 |
| --- | --- | --- |
| `enabled` | `true` | 总开关，关闭后立即停止拦截与清扫 |
| `mode` | `deny` | `deny` 拒绝；`warn` 只记录 would-deny，便于灰度 |
| `tmpDirName` | `_tmp` | 工作区根下的统一临时目录名 |
| `taskDirTemplate` | `{date}_{task}` | 任务目录命名规则 |
| `taskNameMaxLength` | `40` | 目录名里保留的任务名长度（4–120） |
| `autoCreateTaskDir` | `true` | 拦截时立刻建好任务目录并给出绝对路径 |
| `quarantine` | `strict` | `strict` 回合结束清扫；`off` 关闭 |
| `quarantineDirName` | `_quarantine` | 拿不到任务目录时的兜底位置 |
| `redirectTmpEntries` | `true` | 写入 `_tmp/` 下非任务目录时静默改写到当前任务目录 |
| `sweepTmpEntries` | `true` | 回合结束把 `_tmp/` 下不合规条目移入当前任务目录 |
| `tmpKeepPatterns` | `^archive(?:[-_].*)?$` | `_tmp/` 下始终保留的名字（正则，每行一个） |
| `allowRootNames` | `[]` | 额外放行的根目录名，每行一个 |
| `denyNamePatterns` | 见设置页 | 根级临时目录名规则（正则），整体替换默认值 |
| `denyFileExtensions` | `.log .tmp .bak .orig .rej` | 根级临时文件扩展名 |
| `extraWriteTools` / `extraShellTools` | `[]` | 额外纳入判定的文件类 / 命令类工具名 |
| `workspaceRoot` | `''` | 留空跟随会话；多工作区部署可固定根目录 |
| `logFile` | `''` | 留空不写日志；相对路径相对插件目录 |
| `reasonTemplate` | 内置文案 | 支持 `{name}`、`{tmpDir}`、`{taskDir}` 占位符 |

## 行为示例

- 写入 `D:\workspace\debug.log` → 拒绝，文案给出 `D:\workspace\_tmp\20261216_xxx\`，并已建好该目录。
- 写入 `D:\workspace\_tmp\20261216_xxx\debug.log` → 放行。
- 写入 `D:\workspace\_tmp\scratch\debug.log` → 静默改写到 `D:\workspace\_tmp\20261216_xxx\scratch\debug.log`（模型无感）。
- 写入 `D:\workspace\报告.md` → 放行（正式交付物不受影响）。
- `apply_patch` 新增 `notes.tmp` → 拒绝（层 2 覆盖 patch 路径）。
- 回合结束前用 shell 绕过写了 `D:\workspace\debug.log` → 层 3 把它移入当前任务目录，根目录留下 `报告.md` 不动。

## 已知边界

- 层 3 的清扫依据「本轮开始时的目录快照」，回合开始前就存在的根级文件不会被动。
- 静默改写只作用于文件类工具与 `apply_patch`；shell 命令是自由文本，改写不了，只能靠回合末归位兜底。
- 静默改写后的实际路径会出现在工具结果里（`<path>` 元素），而工具调用卡片仍显示原始参数——两者不一致属于预期。
- 判定基于路径字符串，不解析文件内容；伪装成交付物名的中间文件（例如 `report.md` 实为调试输出）不会被拦。
- 层 0/1 对 shell 命令的扫描是「宁可错杀」：命令里任何解析后落在根下的词元，只要以 `tmp` / `temp` / `scratch` / `test-out` 开头就会被拒绝（误报示例：`gh repo edit --add-topic temp-file`）。文件工具拿到真实路径，不受影响；此行为沿用自上游。
- `mode: warn` 时只记录不拦截，适合灰度；此时目录也不会被创建。
- 多工作区部署时，`workspaceRoot` 可固定根目录，否则跟随会话的 `sandboxPolicy`。

## 来源与许可

本插件改编自市场版 [`dsh-root-temp-guard`](https://github.com/lizhijie429/dsh-root-temp-guard)（MIT，作者 lizhijie429），
沿用其四层拦截结构，落点改为按任务分目录。本仓库以 MIT License 发布，许可全文见仓库根目录的 [LICENSE](../LICENSE)，派生关系与上游版权声明见 [NOTICE](../NOTICE.md)。
