# dsh-temp-guard

DeepSeek Harness 插件：把「临时产物写入 `_tmp/<日期>_<任务名>/`」从口头约定变成机制。

- **按任务分目录**：任务名取会话标题（回落首条用户消息），目录名形如 `20261216_桩检合同核对`
- **四层拦截**：`tools/pre-execute` 早拦（审批前拒绝）→ `ctx.tools.guard` 单调策略 → `fs/write-intent` / `fs/edit-intent` 路径解析后拦截 → 回合结束清扫兜底
- **精确落点**：拒绝时自动建好当前任务目录，并在文案里给出它的绝对路径，模型可直接改正
- **静默归位**：写进 `_tmp/<随手起的目录>/` 的文件会被自动改写到当前任务目录（模型无感），已存在的文件一并搬过去
- **`_tmp/` 只放任务目录**：回合结束时，不合规的临时目录条目会被移入当前任务目录
- **`/task-dir` 命令**：随时查看当前任务的临时目录，或手动指定一个更贴切的任务名
- **工作区根目录只留正式交付物**（`.md` / `.xlsx` / `.docx` / 图片等照常写入）

## 安装

```sh
# 从 GitHub 源码安装（免构建）
dsh plugin --profile <profile> add github:markweioss/dsh-temp-guard
```

也可以用应用内「插件 → 添加插件」；或用 `plugin_manager` → `install_bundle`，
target 指向本目录（本地开发）；或在 profile 的 `package.json` 里加 `link:`
依赖并写进 `dsh.profile.bundles`。

详细说明见 [docs/DETAIL.md](docs/DETAIL.md)。

## 快速验证

```js
// 工作区根目录的临时文件会被拒绝，并告知去向
write({ file_path: '<workspace>/debug.log' })
// → 禁止在仓库根目录创建临时项 "debug.log"。当前任务的临时目录是
//   <workspace>/_tmp/20261216_xxx（按需自动创建）…

// 任务目录内照常写
write({ file_path: '<workspace>/_tmp/20261216_xxx/debug.log' })   // ✅ 放行
```

本地跑测试：

```sh
npm test   # 单元 + 挂载 + 清扫 + 重定向 + 命令 + 临时目录归位
```

## `/task-dir` 命令

任务名默认取会话标题，必要时可以手动钉一个：

```text
/task-dir                 # 查看当前任务目录与任务名
/task-dir 桩检合同核对      # 钉住任务名，目录随之改名（已有文件一起搬过去）
/task-dir reset           # 恢复默认（回到会话标题）
```

## 配置项

## 配置项

| 键 | 默认值 | 说明 |
| --- | --- | --- |
| `enabled` | `true` | 总开关，关闭后立即停止拦截与清扫 |
| `mode` | `deny` | `deny` 拒绝；`warn` 只记录 would-deny |
| `tmpDirName` | `_tmp` | 工作区根下的统一临时目录名 |
| `taskDirTemplate` | `{date}_{task}` | 任务目录命名规则，`{date}`=YYYYMMDD，`{task}`=任务名 |
| `taskNameMaxLength` | `40` | 目录名里保留的任务名长度 |
| `autoCreateTaskDir` | `true` | 拦截时立刻建好任务目录并给出绝对路径 |
| `quarantine` | `strict` | `strict` 回合结束把新增根级临时项移入任务目录；`off` 关闭 |
| `quarantineDirName` | `_quarantine` | 拿不到任务目录时的兜底位置 |
| `redirectTmpEntries` | `true` | 写入 `_tmp/` 下非任务目录时静默改写到当前任务目录 |
| `sweepTmpEntries` | `true` | 回合结束把 `_tmp/` 下不合规条目移入当前任务目录 |
| `tmpKeepPatterns` | `^archive(?:[-_].*)?$` | `_tmp/` 下始终保留的名字（正则，每行一个） |
| `denyNamePatterns` / `denyFileExtensions` | 见设置页 | 根级临时目录名规则（正则）与临时文件扩展名 |
| `reasonTemplate` | 内置文案 | 支持 `{name}`、`{tmpDir}`、`{taskDir}` 占位符 |

设置页位于 Web 端「插件 → 内置插件配置 → 任务临时文件守卫」。

## 已知限制

- **Shell 命令里出现的「临时族」单词会被一并拦下**。命令行扫描是「宁可错杀」的设计：命令中任何解析后落在工作区根下的词元，只要以 `tmp` / `temp` / `scratch` / `test-out` 开头，就会被当成根级临时项拒绝。典型误报：`gh repo edit --add-topic temp-file`、`git commit -m "temp-file"`。
  规避办法：给文件带上扩展名（`temp-file.md`）、放进子目录（`docs/temp-file`），或把这类词换成不含临时族前缀的写法。
  `write` / `apply_patch` 等文件工具拿到的是真实路径，不受此影响。该行为沿用自上游 `dsh-root-temp-guard`。
- 路径里含 `~` / `$VAR` / `%VAR%` / 反引号等 shell 展开时无法静态判定，此时按「拒绝倾向」处理。

## 来源与致谢

本插件改编自市场版 [`dsh-root-temp-guard`](https://github.com/lizhijie429/dsh-root-temp-guard)
（MIT，作者 lizhijie429），沿用了它的四层拦截结构，并做了以下改动：

- 落点从统一的 `tmp/` 改为**按任务分目录** `_tmp/<日期>_<任务名>/`，清扫也落回当前任务目录
- 新增任务名解析（会话标题 → 首条用户消息 → `task`）、任务目录命名模板与长度上限
- 拦截时自动创建任务目录，并在拒绝文案里给出它的绝对路径
- 设置页与配置项相应改写

本仓库以 MIT License 发布，许可全文见 [LICENSE](LICENSE)；
派生关系与上游版权声明见 [NOTICE](NOTICE.md)。
`vendor/schemastery` 与 `vendor/cosmokit` 为第三方 vendored 依赖，
各自保留原 LICENSE（MIT，Copyright (c) 2021-present Shigma）。
