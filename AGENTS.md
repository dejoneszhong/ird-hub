# IRD Hub 协作规则（2026-11-09 起）

本目录统一承载 IRD / GST / 工资相关内容，今后同类新内容也放这里（建子目录）。**唯一公告板与单写租约：`/opt/docker/ird-hub/STATUS.md`**（`project-work` 在本目录下运行）。

- `payroll/`：原 xero-payroll-helper（Node/TS，web+scheduler+Accounting broker，Telegram 提醒）。规则见 `payroll/AGENTS.md`。
- `gst/`：原 gst-return（Python，GST Return、家庭办公室费用、PackGo 只读接口）。规则见 `gst/AGENTS.md`。
- 页面：GST 站 `https://docker.tail24acbd.ts.net:8448/` 三个同级分页（Xero Payroll Helper / GST Return / 家庭办公室费用），工资分页嵌入 :8445。三分页样式须一致，并随系统自动日/夜。

通用要求：
1. 开工读本文件、对应子目录 AGENTS.md 与 STATUS.md；两子项目更严格的安全规则（工资不自动 Post、不碰 token/密钥、麦子库只读、Xero 业务写入需确认等）全部继续有效，冲突时取更严者。
2. 写入、容器操作、Xero 生产 API 前必须持本项目租约。
3. Compose 项目名固定（`xero-payroll-helper`、`xero-gst-broker`、`gst-return`）、容器名与数据卷 `xero-payroll-helper-data`、`gst-return_gst-data` 不得改名；禁止 `down -v` / `--remove-orphans`。
4. git：根目录是一个仓库（GitHub 备份 `dejoneszhong/ird-hub`），`gst/` 由它跟踪；`payroll/` 另是嵌套的独立 git 仓库，不要提交或丢弃他人未提交现场。
5. 文档类文件按 /opt/docker/AGENTS.md 放 NAS `Documents/ird-hub/`。
