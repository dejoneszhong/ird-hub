# 实施状态索引

本文件不再维护第二份实施方案，避免与已批准文档和实际代码漂移。

- 已批准设计：`docs/superpowers/specs/2026-09-23-reliable-manual-posting-design.md`
- 详细执行计划：`docs/superpowers/plans/2026-09-23-reliable-manual-posting.md`
- 多会话交接与实时进度：`STATUS.md`
- UI 参考锁定：`docs/UI-STATUS-REFERENCE-LOCK.md`

## 当前阶段（2026-09-26）

- 任务 1–6 已完成：严格 Xero 映射、可恢复状态、持久化 SMTP 通知、人工过账复核、重启补跑和带 fencing token 的周期租约。
- 任务 7 已完成：API 与 Web 界面已切换至 `workflows` 状态，并通过桌面/窄屏检查。
- 任务 8 待执行：镜像、Compose、重启恢复和 Demo 就绪验证。
- Xero 与 SMTP 适配器已实现，但尚未使用真实凭证联调。
- 生产基线始终是用户在 Xero 执行 `Post and file`；工具轮询确认 Posted，不调用未公开的自动过账行为。
- 所有真实 Xero 写入必须先在 Demo Company 验证；生产连接需要单独确认。
