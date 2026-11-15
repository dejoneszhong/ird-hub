# Xero Demo OAuth 与测试 SMTP 隔离设计

日期：2026-09-27  
状态：待用户审阅  
适用项目：`/opt/docker/xero-payroll-helper`

## 1. 目标与成功标准

为 Payroll Helper 增加一次性的安全授权入口，使用户能在自己的浏览器连接 **Xero Demo Company**，并用测试 SMTP 验证通知链路。现有开票工具及其 token 不得被修改、复制或参与轮换。

成功标准：

1. Payroll Helper 使用独立 Xero OAuth App、独立 Client Secret 和独立可轮换 token 文件。
2. 用户在自己的浏览器完成 Xero 登录、MFA、授权及 Demo Company 选择；系统不接触或记录登录凭证。
3. 授权完成后，工具能只读确认 tenant、Payroll Calendar、员工和 Bonus earnings type，再按 Demo 手册执行受控写入。
4. Mailtrap Email Sandbox 能接收周二缺 Draft、周三人工 Post、异常与成功通知；测试邮件不投递到真实收件人。
5. 未经新的生产确认，配置层继续拒绝 `live` / `production`。

## 2. 已确认事实与约束

- 旧开票 token 位于 `/home/dejones/packgo-data/xero-token.json`，scopes 只有 `accounting.*`，没有 Payroll 权限。
- Xero refresh token 每次刷新都会轮换；两个服务分别保存同一授权的副本会产生失效风险。
- 旧 token 当前权限为 `0644`，不符合本项目要求；本设计不修改它，避免影响正在使用的开票服务。
- 新 callback 必须是 Xero Developer Portal 中精确登记的绝对 HTTPS URI。
- PN64 已有 Tailscale HTTPS 服务模式；新入口只允许 tailnet 访问，禁止 Funnel 和公网暴露。

## 3. 选定架构

### 3.1 独立 Xero App

在 Xero Developer Portal 新建一个 OAuth 2.0 Web App，例如 `PN64 Payroll Helper Demo`。它使用自己的 Client ID / Client Secret，并登记：

`https://docker.tail24acbd.ts.net:8445/oauth/callback`

申请最小 scopes：

- `openid profile email`
- `offline_access`
- `payroll.employees`
- `payroll.payruns`
- `payroll.payslip`
- `payroll.settings`

实现前须用当前 Xero 官方 scopes 页面再次核对准确名称；若官方已改为更细粒度 scope，只采用完成当前功能所需的最小集合。

### 3.2 网络入口

- Docker Web 仍只绑定宿主回环地址，例如 `127.0.0.1:18080`。
- Tailscale Serve 新增 tailnet-only HTTPS 入口 `:8445`，反代到该回环端口。
- 不启用 Funnel，不开放 LAN/WAN 监听，不改动现有根域 `:443` 开票入口和 `:8444` 商店后台入口。
- callback 响应先完成服务器端 token 交换，再以 `302` 跳转到无 query 参数的结果页，避免授权 code 泄露到 Referer 或页面内容。

## 4. OAuth 组件与数据流

### 4.1 授权入口

新增：

- `GET /oauth`：显示 Demo-only 状态、callback URI、需要的 scopes，以及“开始授权”按钮；不显示 Secret/token。
- `POST /oauth/start`：生成授权 URL 并 `302` 跳转 Xero。
- `GET /oauth/callback`：校验 code/state、交换 token、查询 connections、要求用户本次选择的 tenant 为 Demo Company，然后写入 token。
- `GET /oauth/result`：只显示成功/失败摘要、tenant 显示名和下一步；不得显示授权 code、token 或 Client Secret。

### 4.2 State 与会话安全

- `state` 使用密码学随机值，保存 SHA-256 摘要而非原值。
- state 绑定一次性 HttpOnly、Secure、SameSite=Lax 会话 cookie，10 分钟过期，成功或失败后均立即消费。
- 只接受配置的外部 origin；不信任任意 `Host` / `X-Forwarded-*` 来拼接 callback。
- OAuth 路由仅在 `XERO_MODE=demo` 且 `OAUTH_SETUP_ENABLED=true` 时启用。
- `/oauth/start` 还需提交一次性 setup token；setup token 只从权限 `0600` 的仓库外 secret 文件读取，不进入 URL、日志或 HTML。
- 授权成功后持久状态标记 setup 已完成；再次覆盖 token 必须重新启用 setup 并提供 setup token。

### 4.3 Token 存储与轮换

- 新 token 写入独立路径，例如 `/app/data/secrets/xero-payroll-token.json`。
- 文件必须为普通文件、权限精确 `0600`，目录不可被非服务用户读取。
- 写入采用同目录临时文件 + `fsync` + 原子 rename；刷新后先安全落盘，再让后续请求使用新 refresh token。
- 保存 xero-node 所需标准字段 `access_token`、`refresh_token`、`expires_at`、`scope`、`token_type`；tenant 元数据放在单独的非敏感配置记录中。
- 日志和 HTTP 响应只允许输出操作名、安全错误码、HTTP 状态和 Xero correlation ID；统一脱敏 token、authorization、secret、code。
- 不读取、不复制、不 chmod、不刷新旧开票 token。

## 5. Demo tenant 与 Payroll 配置发现

授权成功后只进行 GET：

1. 调用 Xero connections，列出本次授权关联的 tenant。
2. 必须由用户明确选择/确认 Demo Company；保存 tenant ID 和显示名。
3. 读取 Payroll Calendars、Employees 和 Earnings Rates，页面只显示完成选择所需的名称/ID，不显示税号、银行账户或完整工资资料。
4. 用户确认目标 weekly calendar、唯一员工和 taxable lump-sum/extra-pay Bonus earnings type 后，才生成 Demo 配置。
5. 任何候选不唯一、权限不足或 API 不支持的情况都停止，不自动猜测。

Demo 配置完成前，`POST /api/draft` 保持不可用；只读检查通过后，才按 `docs/DEMO-RUNBOOK.md` 执行基础 Draft → Bonus 新增/更新 → 人工 Post and file → Posted 同步。

## 6. 测试 SMTP

采用 Mailtrap Email Sandbox：

- 使用独立 sandbox inbox，不投递到真实互联网收件人。
- `SMTP_HOST`、端口、用户名可放未提交 `.env`；SMTP 密码只放权限 `0600` 的仓库外文件。
- `NOTIFY_TO` 使用 Mailtrap 测试地址或明确的无真实投递测试地址。
- 增加“发送测试邮件”动作，但仍走现有持久 outbox、稳定 Message-ID 和 flusher，不另建旁路。
- 验收通知种类：周二 Draft 缺失、周三 Post and file、延迟/升级、Xero Posted 成功；每种最多一封，失败保持 pending 可重试。

若用户已有其他测试 SMTP，可替换 Mailtrap，但必须满足不向真实收件人投递、密码走 secret 文件、支持 TLS 且可观察收件结果。

## 7. 错误处理与恢复

- OAuth callback 缺 code、state 不匹配、过期或重复消费：返回安全失败页，不交换 token。
- token 交换成功但落盘失败：启动失败并要求重新授权；不得继续使用仅在内存中的 token。
- tenant 不是 Demo 或无法可靠确认：禁止任何工资写入。
- refresh 失败：保留最后一次安全状态，显示需要重新授权；不得回退到旧开票 token。
- SMTP 失败：通知留在 outbox，按现有机制重试并保留相同 Message-ID。
- Tailscale Serve 配置失败：服务仍只在回环地址，不改为暴露 LAN/WAN。

## 8. 测试与验收

### 自动测试

- OAuth state 随机性、摘要存储、会话绑定、过期、单次消费和错误回调。
- callback 302 清除 query；响应、日志和状态文件无 Secret/token/code。
- token 权限、普通文件检查、原子写入、刷新轮换及损坏文件安全失败。
- Demo-only 闸门、非 Demo tenant 拒绝、配置发现候选不唯一拒绝。
- Mailtrap 配置映射、测试通知先入 outbox、失败重试和去重。
- 原有类型检查和完整测试不得回归。

### 人工验收

1. 用户在 Xero Developer Portal 创建独立 App 并登记 callback。
2. 只在 tailnet 内打开 `https://docker.tail24acbd.ts.net:8445/oauth`。
3. 用户亲自完成 Xero 登录/MFA，并只选择 Demo Company。
4. 工具显示 tenant 名称、授权 scopes 和只读 Payroll 配置候选，不显示敏感 token。
5. Mailtrap 收到测试通知。
6. 按 Demo Runbook 执行全部 Demo 场景，并在 Xero 核对 filing history。

## 9. 明确不在本阶段范围

- 不连接生产 Xero tenant。
- 不自动 Post pay run，不自动宣称 IRD 接受。
- 不迁移、修复或轮换旧开票 token。
- 不启用公网 Funnel。
- 不把凭证提交 Git、写入公告板或显示在前端。
- 不在 Demo 通过后自动切换生产；生产启用仍需用户单独明确批准。
