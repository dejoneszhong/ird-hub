# Xero Demo Company 验收手册

## 0. 独立 OAuth App 与 Sandbox 准备

本流程只连接 Xero Demo Company，并使用独立 OAuth App。不得复用开票工具的 Client Secret 或 token。

1. 在 Xero Developer Portal 创建 Web App（例如 `PN64 Payroll Helper Demo`）。callback 必须精确登记为：

   `https://docker.tail24acbd.ts.net:8445/oauth/callback`

2. 当前应用请求以下最小权限；创建 App 时按 Xero Portal 显示再次核对：

   `openid profile email offline_access payroll.employees.read payroll.payruns payroll.payslip payroll.settings.read`

   完成授权的 Xero 用户必须具有 Demo Company 的 Payroll Admin 权限。

3. 在仓库外创建三个文件，各只含一个值，并设为 `0600`：Xero Client Secret、一次性 setup token（至少 32 个随机字符）、Mailtrap Sandbox 密码。不要把值粘贴到公告板、命令输出或 Git。

4. 复制 `.env.example` 为未提交的 `.env`。填写 Client ID、三个宿主 secret 文件路径，以及 Mailtrap 的非秘密字段：

   - `XERO_MODE=demo`
   - `OAUTH_SETUP_ENABLED=true`
   - `WEB_BIND_PORT=18080`
   - `SMTP_HOST=sandbox.smtp.mailtrap.io`
   - Mailtrap Sandbox 给出的 `SMTP_PORT`、`SMTP_SECURE` 和 `SMTP_USER`
   - `SMTP_FROM=payroll-helper@example.invalid`
   - `NOTIFY_TO=mailtrap-test@example.invalid`

## 1. 启动 tailnet-only 授权入口

先保存现有代理状态，便于恢复：

```sh
tailscale serve status
docker compose config --quiet
docker compose up -d --build web
docker compose ps web
tailscale serve --https=8445 http://127.0.0.1:18080
```

只在已登录同一 tailnet 的浏览器打开 `https://docker.tail24acbd.ts.net:8445/oauth`。不要启用 Tailscale Funnel。若代理配置失败，使用开始前保存的 `tailscale serve status` 重建原规则；删除本次监听可执行 `tailscale serve --https=8445 off`。

在页面提交 setup token，亲自完成 Xero 登录/MFA。授权完成后：

1. 明确选择并确认 `Demo Company (NZ)`；名称检查只是额外保护，不能代替人工确认。
2. 读取工资候选，确认 Weekly calendar、唯一员工以及 Xero 中已设为应税额外收入的 Bonus/LumpSum earnings rate。
3. 当前工资引擎要求周三付款、付款日等于周期结束日、周期共七天；不匹配会拒绝保存。

token 保存于 `payroll-data` 具名卷的 `/app/data/secrets/xero-payroll-token.json`，必须是 `0600` 普通文件。`demo-connection.json` 只保存选定的 ID、名称和确认时间，不保存员工税号、银行账户或 token。

## 2. Mailtrap Email Sandbox 验收

OAuth 页面点击“发送 Sandbox 测试邮件”。该动作先写入 `/app/data/setup-notifications/post.json`，再由相同的持久通知服务发送。确认：

1. 页面返回 `delivered=true`，Mailtrap Sandbox Inbox 中出现一封 `[Demo]` 邮件。
2. 再次点击不产生第二封成功邮件，Message-ID 保持不变。
3. 临时使用错误 Sandbox 密码时，记录保持 pending 且没有 `deliveredAt`；恢复正确密码后重试成功。测试后立刻恢复或移除错误值。
4. Mailtrap 是隔离收件箱，不是真实邮件投递。Demo 配置层拒绝非 `sandbox.smtp.mailtrap.io` 主机和非 `.invalid` 收件人。

## 3. 关闭配置入口并启动运行服务

确认 OAuth 和测试邮件后，将 `.env` 中 `OAUTH_SETUP_ENABLED=false`，再执行：

```sh
docker compose up -d web scheduler
docker compose ps
```

确认 `/oauth/start` 返回 404。工具会从已确认的 Demo 状态加载 tenant、工资日历、员工、Bonus 类型和锚点；若 `.env` 试图覆盖为不同 ID，会拒绝启动。

完成本手册后，再执行下方既有 Draft → Bonus → 人工 `Post and file` → Posted 同步场景。生产 Xero 仍需单独批准。

## 4. 凭证移除与回滚

- 停止配置入口：`OAUTH_SETUP_ENABLED=false` 并重启 Web。
- 撤销本次 tailnet 端口：`tailscale serve --https=8445 off`，再按保存的状态恢复其他规则。
- 在 Xero Developer Portal 撤销 App connection 后，停止服务，再删除具名卷中的本项目 token；不要触碰旧开票 token。
- 不再联调 Mailtrap 时，从 `.env` 移除 SMTP 字段并移除宿主密码文件。删除凭证后 scheduler 在 Demo 模式会拒绝启动，这是预期的安全失败。

本手册只适用于 Xero **Demo Company**。正式公司、真实员工或真实工资数据不得用于本轮验收；Demo 通过后，生产连接和任何生产写入仍需另行取得明确确认。

## 0. 安全门槛

1. 在 Xero 中打开目标组织，确认组织名称明确标有 Demo Company，并记录其 Tenant ID；它必须与未提交的 `.env` 中 `XERO_TENANT_ID` 一致。
2. OAuth token 和 SMTP 密码放在仓库外；不要把内容粘贴到终端、日志、Git 或公告板。
3. 校验 secret 文件权限：

   ```sh
   stat -c '%a %n' /run/secrets/xero-token.json /run/secrets/smtp-password
   ```

   两个文件的权限都必须显示 `600`。否则先执行 `chmod 600 <文件>`，不要启动服务。
4. `.env` 必须包含 `XERO_MODE=demo`，且不得出现 `live` 或 `production`。执行：

   ```sh
   grep '^XERO_MODE=demo$' .env
   docker compose config --quiet
   ```

5. 本项目不提供自动 Post。日常路径始终是：工具维护 Draft → 周三提醒 → 人在 Xero 点击 **Post and file** → 工具通过 GET 同步结果。

## 1. 启动与连接核对

```sh
docker compose up -d --build
docker compose ps
curl --fail --silent http://127.0.0.1:18080/healthz
curl --fail --silent http://127.0.0.1:18080/api/status
```

预期：两个容器均为 healthy；`/healthz` 成功；状态接口不返回 token、Client Secret、银行账户或税务明细。随后在 Xero Demo Company 中再次核对 Payroll Calendar、唯一目标员工及 Bonus earnings type，均与 `.env` 的 ID 对应。

## 2. 基础 Draft 验收

在页面打开 `http://127.0.0.1:18080`，Bonus 保持 `0.00`，点击“创建/更新 Draft”。也可执行：

```sh
curl --fail --silent \
  -H 'origin: https://docker.tail24acbd.ts.net:8445' \
  -H 'content-type: application/json' \
  -d '{"bonus":"0.00"}' \
  http://127.0.0.1:18080/api/draft
```

预期：页面显示 `DraftReady`；Xero 中同一周只出现一个 Draft，员工和普通工资行正确；工具显示的人工转账总额与 Xero 读回的 `totalPay` 一致。

## 3. Bonus 新增与更新

先提交一个可明显辨认的 Demo 金额，例如 `100.00`，再改为 `125.00`：

```sh
curl --fail --silent -H 'origin: https://docker.tail24acbd.ts.net:8445' -H 'content-type: application/json' -d '{"bonus":"100.00"}' http://127.0.0.1:18080/api/draft
curl --fail --silent -H 'origin: https://docker.tail24acbd.ts.net:8445' -H 'content-type: application/json' -d '{"bonus":"125.00"}' http://127.0.0.1:18080/api/draft
```

预期：仍是同一个 Draft PayRunID，不新增重复 pay run 或重复 Bonus 行；Xero 中 Bonus 为 taxable lump-sum extra pay；工具显示：税前 Bonus、加入 Bonus 后的 `totalPay`、以及 `Bonus 税后增加额 = 新 totalPay − 无 Bonus 基础净额`。人工转账只使用 Xero 读回的 `totalPay`，不要自行用税率估算。

## 4. 周二与周三通知验收

定时点使用 `Pacific/Auckland`：周二 09:00 检查缺少 Draft，周三 10:00 提醒人工 Post。测试时应使用隔离的 Demo 周期和测试收件箱；不要修改主机时钟。通过测试夹具/自动化测试验证时间分支：

```sh
npm run typecheck
sh scripts/run-tests.sh
```

预期：

- 周二 09:00 前没有 Draft 时只发送一次缺失提醒；已有 Draft 时不发送。
- 周三 10:00 Draft 仍未 Posted 时发送一次 Post and file 提醒。
- 邮件到达 `NOTIFY_TO` 的测试收件箱；标题包含周期，正文不包含 token、银行账户或完整税务资料。
- 失败邮件保留可重试状态，不会被误记为已发送。

## 5. 人工 Post、结果同步与 filing 核对

1. 在 Xero Demo Company 打开已核对的 Draft，人工点击 **Post and file**。
2. 工具会按计划每 5 分钟 GET 复核；也可刷新页面并查看：

   ```sh
   curl --fail --silent http://127.0.0.1:18080/api/status
   ```

3. 预期最终显示 `XeroPosted`，并保留同一 PayRunID；若仍为 `DraftReady` 或显示失败，先在 Xero 检查操作结果和权限，不要重复创建 Draft。
4. `XeroPosted` 只证明 pay run 已 Posted，不证明 IRD 已接受。进入 Xero 的 payday filing / filing history，逐项确认提交记录、状态和任何错误；把结果记录在项目公告板，但不要记录员工税号或工资明细。

## 6. 可选能力探测（不是产品流程）

只有用户针对本次 Demo 明确批准后，才能单独探测 Xero 是否接受 `POST /PayRuns` 的 Posted 状态。执行前必须通过以下门槛：

```sh
test "${CONFIRM_XERO_DEMO_POST_PROBE:-}" = 'YES_DEMO_ONLY'
grep '^XERO_MODE=demo$' .env
```

仓库故意不提供自动执行该写请求的脚本，避免误连生产。批准后应在临时、隔离的 Demo 周期中，用 Xero 官方 API Explorer 或一次性受审查脚本发出请求，并保存 HTTP 状态、响应头 request ID、响应体中非敏感字段，以及随后 GET 的 `payRunStatus`。无论探测结果如何，都不得把它接入定时任务；当前产品仍采用人工 **Post and file**。

## 7. 收尾

```sh
docker compose down
docker volume inspect xero-payroll-helper-data
```

预期：容器停止，但具名卷仍存在，以便重启后恢复 Draft 与工作流状态。仅在明确需要销毁 Demo 数据并另行确认后才可删除该卷；不要使用 `docker compose down -v` 作为普通收尾命令。
