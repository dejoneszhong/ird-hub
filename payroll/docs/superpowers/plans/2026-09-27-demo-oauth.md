# Xero Demo OAuth Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 为 Payroll Helper 增加独立、仅限 Demo 的 Xero OAuth 授权、token 轮换存储与 Payroll 配置发现流程。

**Architecture:** Web 服务新增独立 OAuth 控制器，使用 xero-node 构造授权 URL、交换 code 和查询 connections；state/session、token 与 tenant 选择分别持久化。Docker 仍只绑定回环地址，由 Tailscale Serve 在 `:8445` 提供 tailnet-only HTTPS；既有开票 App/token 完全不参与。

**Tech Stack:** TypeScript、Node.js 22、xero-node 20、Docker Compose、Tailscale Serve、node:test

**Spec:** `docs/superpowers/specs/2026-09-27-demo-oauth-smtp-design.md`

## Global Constraints

- 只连接 Xero Demo Company；`live` / `production` 继续由配置层拒绝。
- 不读取、复制、修改或刷新 `/home/dejones/packgo-data/xero-token.json`。
- callback 固定为 `https://docker.tail24acbd.ts.net:8445/oauth/callback`；禁止信任请求 Host 动态生成。
- 新入口仅 tailnet-only，禁止 Funnel、LAN/WAN 监听。
- Client Secret、setup token、OAuth token、员工税务资料和银行账户不得进入 Git、日志、HTTP 响应或公告板。
- OAuth token 文件必须是普通文件且权限精确 `0600`；更新采用同目录原子替换。
- callback 处理 code 后必须 `302` 到无 query 参数结果页。
- 真实 Demo 写入仍须完成只读配置确认后，并按 `docs/DEMO-RUNBOOK.md` 单独执行。

## Review Focus

- callback 被重复调用、state 过期或 cookie 来自另一浏览器时必须拒绝且不得交换 token（Task 2）。
- token 交换成功但原子落盘失败时不得继续使用内存 token或报告成功（Task 3）。
- connections 返回零个、多个或非用户确认的 tenant 时不得自动选择（Task 4）。
- 反向代理伪造 Host / X-Forwarded-* 时 callback 和 redirect origin 必须保持固定配置值（Task 5）。
- setup 已完成后再次访问授权入口不得覆盖 token，除非重新启用并提交 setup secret（Task 2、Task 5）。

---

### Task 1: Demo OAuth 配置与 secret 文件边界

**Files:**
- Modify: `src/config.ts`
- Modify: `.env.example`
- Modify: `compose.yaml`
- Test: `tests/config.test.ts`

**Interfaces:**
- Consumes: 现有 `loadConfig(env)` 与 `AppConfig.xero`。
- Produces: `AppConfig.oauth`，字段为 `enabled`、`externalOrigin`、`redirectUri`、`setupTokenFilePath`、`clientSecretFilePath`、`scopes`。

- [ ] **Step 1: 写失败测试**

在 `tests/config.test.ts` 增加：Demo OAuth 仅在 `OAUTH_SETUP_ENABLED=true` 启用；origin 必须精确为 `https://docker.tail24acbd.ts.net:8445`；redirect 固定追加 `/oauth/callback`；禁止 http、query、fragment 和其他 host；mock 模式不要求 secrets。

- [ ] **Step 2: 运行聚焦测试确认失败**

Run: `node tests/config.test.ts`

Expected: FAIL，缺少 `oauth` 配置或校验。

- [ ] **Step 3: 实现最小配置模型**

在 `src/config.ts` 增加上述 `AppConfig.oauth`；Client Secret 改为 `XERO_CLIENT_SECRET_FILE`，setup secret 使用 `OAUTH_SETUP_TOKEN_FILE`，默认路径分别为 `/run/secrets/xero-client-secret` 与 `/run/secrets/oauth-setup-token`。更新 `.env.example`，Compose 仅传路径，不把 secret 值写入 environment。

- [ ] **Step 4: 验证通过**

Run: `npm run typecheck && node tests/config.test.ts && docker compose config --quiet`

Expected: 全部退出码 0。

- [ ] **Step 5: 提交**

```bash
git add src/config.ts tests/config.test.ts .env.example compose.yaml
git commit -m "feat: define demo oauth configuration"
```

### Task 2: 一次性 OAuth state 与 setup 会话

**Files:**
- Create: `src/oauth/state-store.ts`
- Create: `src/oauth/session.ts`
- Test: `tests/oauth/state-store.test.ts`
- Test: `tests/oauth/session.test.ts`

**Interfaces:**
- Consumes: `Clock`、`STORE_DIR`、setup token 文件内容。
- Produces: `OAuthStateStore.issue(sessionHash, now): Promise<{state:string; expiresAt:string}>`、`consume(state, sessionHash, now): Promise<void>`；`createSetupSession(setupInput, expectedSecret, now): {cookie:string; sessionHash:string}` 与 `verifySetupCookie(cookie, expectedSecret, now): string`。cookie 以 setup secret 派生的 HMAC key 签名，只保存随机 session ID、签发时间和签名。

- [ ] **Step 1: 写 state 失败测试**

覆盖：state 至少 32 随机字节；磁盘只保存 SHA-256 摘要；10 分钟过期；错误 session、重复消费、损坏 JSON 均拒绝；并发 consume 只能一个成功。

- [ ] **Step 2: 运行并确认失败**

Run: `node tests/oauth/state-store.test.ts`

Expected: FAIL，模块不存在。

- [ ] **Step 3: 实现 `OAuthStateStore`**

状态文件放 `STORE_DIR/oauth-state/`，创建与消费均用原子文件操作；错误信息不得包含原始 state。

- [ ] **Step 4: 写 session 失败测试**

覆盖 setup token 常量时间比较；cookie 包含 `HttpOnly; Secure; SameSite=Lax; Max-Age=600; Path=/oauth`；setup token 不进入 cookie；无效/过期/篡改 cookie 拒绝。

- [ ] **Step 5: 实现 session 并运行聚焦测试**

Run: `node tests/oauth/state-store.test.ts tests/oauth/session.test.ts`

Expected: PASS。

- [ ] **Step 6: 提交**

```bash
git add src/oauth tests/oauth
git commit -m "feat: add single-use oauth state"
```

### Task 3: 安全 token 仓库与 Xero OAuth 客户端

**Files:**
- Create: `src/oauth/token-store.ts`
- Create: `src/oauth/xero-oauth-client.ts`
- Modify: `src/adapters/xero-sdk.ts`
- Test: `tests/oauth/token-store.test.ts`
- Test: `tests/oauth/xero-oauth-client.test.ts`
- Modify: `tests/adapters/xero-sdk.test.ts`

**Interfaces:**
- Consumes: Task 1 的 OAuth 配置、xero-node `buildConsentUrl()` / `apiCallback()` / `updateTenants()`。
- Produces: `readSecretFile(path, label): Promise<string>`、`TokenStore.read(): Promise<TokenSetParameters>`、`write(tokens): Promise<void>`；`XeroOAuthClient.authorizationUrl(state): Promise<string>`、`exchange(callbackUrl): Promise<{tokens; connections}>`。

- [ ] **Step 1: 写 token store 失败测试**

覆盖 Client Secret 与 token 文件必须是普通文件并具精确 `0600` 权限、标准 `expires_at` 字段、临时文件 `fsync` + rename、写失败不破坏旧 token、不得接受 symlink/目录、序列化不包含 tenant 元数据。

- [ ] **Step 2: 运行并确认失败**

Run: `node tests/oauth/token-store.test.ts`

Expected: FAIL，模块不存在。

- [ ] **Step 3: 实现 `TokenStore` 并让生产 Xero 适配器复用**

删除 `xero-sdk.ts` 内重复的 token 文件写法；刷新与 OAuth callback 均经同一 `TokenStore`。

- [ ] **Step 4: 写 OAuth 客户端失败测试**

用替身验证 scopes 为规格中的最小集合、redirect URI 固定、state 被加入授权 URL、callback 交换后调用 connections、错误描述脱敏 token/code/secret。

- [ ] **Step 5: 实现并验证**

Run: `npm run typecheck && node tests/oauth/token-store.test.ts tests/oauth/xero-oauth-client.test.ts tests/adapters/xero-sdk.test.ts`

Expected: PASS。

- [ ] **Step 6: 提交**

```bash
git add src/oauth src/adapters/xero-sdk.ts tests/oauth tests/adapters/xero-sdk.test.ts
git commit -m "feat: store demo oauth tokens safely"
```

### Task 4: Demo tenant 与 Payroll 配置发现

**Files:**
- Create: `src/oauth/discovery-service.ts`
- Create: `src/oauth/discovery-state.ts`
- Test: `tests/oauth/discovery-service.test.ts`

**Interfaces:**
- Consumes: OAuth connections，以及执行时从已安装 `xero-node@20` 类型声明核实过的 Payroll NZ pay-roll-calendars、employees、earnings-rates 只读方法；若 SDK 无对应方法，使用同一 OAuth client 的官方 REST endpoint，并加契约测试。
- Produces: `discoverConnections()`、`confirmDemoTenant(input)`、`discoverPayrollOptions(tenantId)`、`saveConfirmedDemoConfig(input)`；输出仅含名称、ID 和候选类型。

- [ ] **Step 1: 核实 SDK 接口并写失败测试**

先从本地安装的 `xero-node@20` 类型声明记录实际方法名和返回类型，禁止凭记忆实现。测试覆盖零/多 connections 不自动选；必须提交精确 tenant ID 和 `confirmDemo=true`；Payroll calendar 非 weekly、员工不唯一、Bonus earnings 非 taxable 时拒绝；输出不得含税号、银行账户、token。

- [ ] **Step 2: 运行并确认失败**

Run: `node tests/oauth/discovery-service.test.ts`

Expected: FAIL，模块不存在。

- [ ] **Step 3: 实现只读发现与确认状态**

确认记录写 `STORE_DIR/demo-connection.json`，包含 tenant ID/name、calendar ID、employee ID、bonus earnings ID、确认时间，不含员工敏感字段。

- [ ] **Step 4: 验证并提交**

Run: `npm run typecheck && node tests/oauth/discovery-service.test.ts`

Expected: PASS。

```bash
git add src/oauth tests/oauth
git commit -m "feat: discover demo payroll settings"
```

### Task 5: OAuth HTTP 路由与安全结果页

**Files:**
- Create: `src/server/oauth-routes.ts`
- Create: `src/server/oauth-page.ts`
- Modify: `src/server/main.ts`
- Test: `tests/e2e/oauth-routes.test.ts`

**Interfaces:**
- Consumes: Tasks 2–4 的 state、session、OAuth client 与 discovery service。
- Produces: `handleOAuthRoute(request, response, deps): Promise<boolean>`，处理 `/oauth`、`/oauth/start`、`/oauth/callback`、`/oauth/result`。

- [ ] **Step 1: 写 HTTP 失败测试**

真实本地 HTTP 测试覆盖：setup disabled 返回 404；start 必须 POST 且 setup token 正确；伪造 Host 不改变 redirect；callback state/cookie 不匹配拒绝；成功 callback `302 /oauth/result` 且 Location 无 code/state；完成后再次 start 返回 409；HTML/日志不含 token、secret、code。

- [ ] **Step 2: 运行并确认失败**

Run: `node tests/e2e/oauth-routes.test.ts`

Expected: FAIL，路由不存在。

- [ ] **Step 3: 实现路由和最小页面**

OAuth 路由必须在 `/api/draft` 之前处理；callback 不直接渲染带 query 的 HTML；页面显示 Demo-only 警告、固定 callback 和 scopes。

- [ ] **Step 4: 验证并提交**

Run: `npm run typecheck && node tests/e2e/oauth-routes.test.ts tests/e2e/web-smoke.test.ts`

Expected: PASS。

```bash
git add src/server src/oauth tests/e2e
git commit -m "feat: add demo oauth setup routes"
```

### Task 6: Compose、Tailscale 与 Demo 授权验收

**Files:**
- Modify: `compose.yaml`
- Modify: `docs/DEMO-RUNBOOK.md`
- Modify: `README.md`
- Test: `tests/e2e/dockerfile.test.ts`

**Interfaces:**
- Consumes: Tasks 1–5 的完整授权服务。
- Produces: 可重复执行的 Demo OAuth 部署与回滚步骤；不产生生产授权。

- [ ] **Step 1: 写部署契约失败测试**

断言 Compose 仍只绑定 `127.0.0.1`、secret 以文件挂载、token 位于具名卷、没有 Funnel/WAN 配置；Runbook 含 Xero App 创建、callback、scope 核对、关闭 setup 和回滚 Tailscale Serve 命令。

- [ ] **Step 2: 更新 Compose 与文档并跑离线验证**

Run: `npm run typecheck && sh scripts/run-tests.sh && docker compose config --quiet && docker compose build --no-cache`

Expected: 全部通过；不得存在真实 secret。

- [ ] **Step 3: 配置前安全检查点**

在公告板记录“等待用户创建独立 Xero App”；停止执行并让用户在 Developer Portal 登记 `https://docker.tail24acbd.ts.net:8445/oauth/callback`，把 Client ID 写入未提交 `.env`，Client Secret/setup token 写入仓库外 `0600` 文件。

- [ ] **Step 4: 用户完成凭证后启动 Demo 授权入口**

Run: `docker compose up -d web`，确认 healthy；再执行 `tailscale serve --https=8445 http://127.0.0.1:${WEB_BIND_PORT}`。执行前保存现有 `tailscale serve status`，失败时恢复原配置。

Expected: tailnet 内 `/oauth` 可达；公网/Funnel 不可达。

- [ ] **Step 5: 用户亲自授权并确认 Demo tenant**

用户在自己的浏览器登录/MFA、选择 Demo Company；工具保存 `0600` token，发现 Payroll 配置候选。只在用户确认 calendar/employee/Bonus type 后保存 Demo 配置。

- [ ] **Step 6: 最终只读验证与提交**

验证 token 文件 mode、scopes、tenant 名称和只读 API；输出必须脱敏。关闭 `OAUTH_SETUP_ENABLED` 后重启，确认 `/oauth/start` 不再可用。

```bash
git add compose.yaml docs/DEMO-RUNBOOK.md README.md tests/e2e/dockerfile.test.ts
git commit -m "docs: add demo oauth deployment runbook"
```
