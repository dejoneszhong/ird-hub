# Xero Payroll Helper

协作入口：本目录 `AGENTS.md` → `STATUS.md` → `/opt/docker/project-status/LEASE-PROTOCOL.md`。以下只读阶段是历史/模式说明；正式live、SMTP与Accounting broker的最近核验状态只维护在STATUS，不能把第一阶段当当前待实现任务。

面向单员工新西兰公司的每周工资助手。正式公司的第一阶段采用严格只读模式：工资与 Bonus 均由用户在 Xero 中维护，工具读取现有 Draft，显示税前 Bonus、Bonus 带来的税后增加额和人工转账总额。写入模式仍保留在 mock/demo 验证路径中。

## 生产基线

Xero Payroll NZ 的公开 API 没有把现有 Draft 转为 Posted 的端点。因此工具不会尝试自动过账：用户在 Xero 界面执行 `Post and file`，工具只通过 GET 确认 `payRunStatus=Posted`。`XeroPosted` 不等于 IRD 已接受；payday filing 结果必须在 Xero 核对。

`XERO_MODE=readonly` 只读正式组织。经用户明确批准后可使用 `XERO_MODE=live`：周一确保本周 Draft 存在，网页选择无 Bonus 或写入税前 Bonus并读回 Xero 重算结果；周三仍由用户在 Xero 手动 Post。

## 本地验证

需要 Node.js 22.18 或以上版本：

```sh
npm ci
npm run typecheck
sh scripts/run-tests.sh
```

## 本地运行

```sh
# Web，默认使用离线 mock
PORT=8080 STORE_DIR=./data SERVICE_ROLE=web node src/server/main.ts

# Scheduler；与 Web 共用 STORE_DIR，但不依赖 Web 存活
STORE_DIR=./data SERVICE_ROLE=scheduler node src/scheduler/main.ts
```

打开 `http://127.0.0.1:8080`。Web 只绑定回环地址。

## Docker Compose

```sh
cp .env.example .env
docker compose config --quiet
docker compose up -d --build
docker compose ps

# 停止服务但保留工资状态数据卷
docker compose stop
```

正式只读阶段只启动 Web，禁止启动 scheduler：

```sh
XERO_MODE=readonly docker compose up -d --build web
```

宿主的 `127.0.0.1:8080` 已被占用时，可用 `WEB_BIND_PORT=18080 docker compose up -d --build`；页面和 API 地址相应改为 `127.0.0.1:18080`。

不要提交 `.env`。SMTP 密码和 Xero token 必须通过仓库外的 secret 文件提供。

## Demo Company 配置

`XERO_MODE=mock` 完全离线；`XERO_MODE=demo` 用于 Demo OAuth/SMTP；`XERO_MODE=readonly` 只读正式组织；`XERO_MODE=live` 运行获批的正式 Draft 工作流（不自动 Post）。

Demo OAuth 首次配置：

- 在 Xero Developer Portal 创建独立 App，callback 固定为 `https://docker.tail24acbd.ts.net:8445/oauth/callback`。
- `.env` 填 `XERO_CLIENT_ID` 和三个仓库外 secret 文件的宿主路径；secret 文件权限必须为 `0600`。
- `OAUTH_SETUP_ENABLED=true` 时只启动 Web 配置入口，工资 Draft 和 scheduler 都不会运行。
- OAuth 与工资候选确认完成后，工具从具名卷中的确认记录读取 tenant、calendar、employee、Bonus type 和工资锚点。
- 详细命令和回滚步骤见 [Demo 验收手册](docs/DEMO-RUNBOOK.md)。

测试邮件只允许 Mailtrap Email Sandbox：`SMTP_HOST=sandbox.smtp.mailtrap.io`，`NOTIFY_TO` 必须使用 `.invalid` 测试地址。SMTP 密码从 `SMTP_PASSWORD_HOST_FILE` 指向的 `0600` 文件读取。

## 安全与事实边界

- 金额以整数分存储；用户输入不接受三位小数。
- `Bonus 税后增加额 = 加入 Bonus 后 totalPay − 不含 Bonus 的基础净额`。
- 人工转账总额只取 Xero 读回的 `totalPay`。
- readonly 的 Bonus 税后增加额，以最近一张不含该 Bonus earnings 的 Posted payslip 净额为基准；找不到可靠基准时停止，不猜税率。
- readonly 页面没有 Bonus 输入框，所有 POST 请求返回 `405 READ_ONLY_MODE`，scheduler 无法启动。
- live 在周一 09:00 创建或复用本周 Draft；网页写入 Bonus 后显示 `Xero totalPay - 银行自动转账` 得到的本周手工转账金额。
- 每次 Xero 写入后必须重新 GET；写请求返回值不作为工资事实。
- Web 与 Scheduler 使用共享目录租约和 fencing token 串行化同周期操作。
- Client Secret、refresh token、员工税务资料和银行账户不得进入 Git、日志或公告板。

批准的设计见 `docs/superpowers/specs/2026-09-23-reliable-manual-posting-design.md`，执行计划见 `docs/superpowers/plans/2026-09-23-reliable-manual-posting.md`，协作进度见 `STATUS.md`。
