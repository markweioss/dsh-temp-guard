# NOTICE

## 派生关系

本插件（`@markweioss/dsh-temp-guard`）是第三方插件 `dsh-root-temp-guard`
（<https://github.com/lizhijie429/dsh-root-temp-guard>）的改编版本。

- 上游作者：lizhijie429
- 上游许可：MIT License
- 改编内容：沿用上游的四层拦截结构（文件系统守卫、Shell 命令扫描、文件内容扫描、跨会话清理），
  将落点从统一的 `tmp/` 改为按任务分目录的 `_tmp/<日期>_<任务名>/`，并补充任务名解析、
  拒绝文案、设置页与配置项。
- 上游代码中随附的第三方 vendored 依赖 `vendor/schemastery`、`vendor/cosmokit`
  各自保留其原始 LICENSE（MIT，Copyright (c) 2021-present Shigma）。

## 版权

- Copyright (c) 2026 lizhijie429 （上游原作者）
- Copyright (c) 2026 燃纸 / markweioss （本仓库改编者）

本仓库以 MIT License 发布，许可全文见 [LICENSE](LICENSE)。
