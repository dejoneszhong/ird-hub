# 可靠人工过账实施计划

> **执行要求：** 必须使用 `superpowers:subagent-driven-development`（推荐）或 `superpowers:executing-plans` 逐项实施本计划；步骤使用复选框（`- [ ]`）跟踪。

**目标：** 交付可从重启恢复的每周 Xero Payroll NZ 工作流：工具创建或更新 Draft、计算 Bonus 税后增加额、提醒用户执行 `Post and file`、持续复核到 `Posted`，并在不声称 IRD 已接受的前提下报告结果。

**架构：** 保留现有 Web/Scheduler 分离和 JSON 状态，但以持久化的按周期状态机替换终态式 “Post Failed” 模型。使用原子目录租约串行化 Web 与 Scheduler 操作，SMTP 投递前先持久化通知，并让 Scheduler 从持久状态推导到期任务，不再依赖内存中的 completed 集合。

**技术栈：** Node.js 22、Node 原生类型剥离执行的 TypeScript、`node:test`、`xero-node` 20、Nodemailer 7、Docker Compose、共享具名卷中的 JSON 文件。

**规格：** `docs/superpowers/specs/2026-09-23-reliable-manual-posting-design.md`

## 全局约束

- 时区固定为 `Pacific/Auckland`；周二检查时间为当地 09:00，周三人工过账截止时间为当地 10:00。
- 生产基线为人工执行 Xero `Post and file`；生产代码不得调用未公开的自动过账行为。
- Xero 始终是工资批次状态与金额的事实来源。
- 只有 GET 返回 `payRunStatus=Posted` 时，才能产生 `XeroPosted` 状态。
- `XeroPosted` must never be worded as IRD accepted; filing remains `Unknown` unless a future supported API proves otherwise.
- Xero Client Secret、refresh token、员工税务资料及银行账户不得进入 Git、测试夹具、日志或 `STATUS.md`。
- 所有真实 Xero 写入必须先在 Demo Company 执行；连接生产环境前须另行取得用户确认。
- 产品代码变更遵循 RED → GREEN → REFACTOR；实现前，聚焦测试必须因预期原因失败。
- 中央租约仍使用 `/opt/docker/xero-payroll-helper/STATUS.md`；每次实施会话写入前领取，暂停时释放。
- 当前目录还不是 Git 仓库。任务 0 将建立仅限本机的仓库和基线提交；不配置远程仓库，也不推送任何内容。

## 审查重点

1. 新增或格式异常的 Xero `payRunStatus` 必须安全停止，不得被解释为 Draft——由任务 1 的映射测试锁定。
2. Scheduler 停机跨过周三 10:00 或 NZST/NZDT 边界时，必须且只能补跑一次遗漏流程——由任务 5 的到期动作测试锁定。
3. SMTP 接受邮件后进程崩溃可能导致重放；每次重试必须保留同一确定性 `Message-ID`，正常重复 tick 不得重发——由任务 3 的队列测试锁定。
4. 新持有者接管过期租约后，旧持有者不得提交状态——由任务 6 的 fencing-token 测试锁定。
5. 已 Posted 的工资批次若缺少目标 payslip 或 total pay，必须保持 `NeedsAttention`，不得生成零金额成功结果——由任务 4 的复核测试锁定。

---

### 任务 0：建立本地版本控制与隔离 Worktree

**文件：**
- Modify: `.gitignore`
- Track baseline: all project source, tests, docs, package manifests, Compose files, `AGENTS.md`, and `STATUS.md`
- Never track: `.env*` except `.env.example`, `node_modules/`, `data/` runtime contents, token files, `.worktrees/`

**接口：**
- 产出： local branch `main` containing the reviewed baseline; isolated branch `feature/reliable-manual-posting` at `.worktrees/reliable-manual-posting`
- 依赖： the existing project tree and approved spec/plan

- [ ] **步骤 1：将 worktree 目录加入忽略规则**

Append this exact entry to `.gitignore`:

```gitignore

# Local isolated implementation worktrees
.worktrees/
```

- [ ] **步骤 2：审计基线，避免意外跟踪密钥**

执行：

```bash
find . -path './node_modules' -prune -o -path './data' -prune -o -type f -print | sort
rg -n --hidden --glob '!node_modules/**' --glob '!data/**' 'client_secret|refresh_token|BEGIN .*PRIVATE KEY' . || true
```

预期： only source/config examples/docs are candidates for the baseline. Sensitive-pattern hits may name forbidden fields in documentation or source, but manual inspection confirms no assigned credential value or private-key body.

- [ ] **步骤 3：初始化仅限本机的仓库并创建基线**

执行：

```bash
git init -b main
git check-ignore -v .env node_modules data/draft.json .worktrees/probe
git add .
git status --short
git commit -m "chore: establish xero payroll helper baseline"
git update-index --skip-worktree STATUS.md
```

预期： ignore checks identify all four paths; one local baseline commit exists; `git remote -v` prints nothing; no secret or runtime state appears in the commit. `STATUS.md` remains a central operational board and later lease updates do not dirty feature branches.

- [ ] **步骤 4：创建并进入隔离 worktree**

执行：

```bash
git check-ignore -q .worktrees
git worktree add .worktrees/reliable-manual-posting -b feature/reliable-manual-posting
```

预期： `.worktrees/reliable-manual-posting` exists on `feature/reliable-manual-posting`; all later product edits run there while lease operations continue to target the central `STATUS.md` in the main project.

- [ ] **步骤 5：验证隔离基线**

Run inside the worktree:

```bash
npm ci
npm run typecheck
sh scripts/run-tests.sh
```

预期： install succeeds; typecheck exits 0; the pre-change suite is green. If it is not green, stop and report the named baseline failure before implementation.

### 任务 1：让 Xero 映射与运行镜像安全失败

**文件：**
- Modify: `src/adapters/xero-mapping.ts`
- Modify: `src/domain/payrun.ts`
- Modify: `Dockerfile`
- Test: `tests/adapters/xero-mapping.test.ts`
- Test: `tests/e2e/dockerfile.test.ts`

**接口：**
- 产出： `toDomainPayRun()` that accepts only `Draft` or `Posted`; optional `postedAt` mapped from `postedDateTime`; a production image that installs lockfile-pinned runtime dependencies
- 依赖： Xero `PayRun` JSON and `package-lock.json`

- [ ] **步骤 1：编写会失败的 Xero 状态测试**

Add tests with these assertions:

```typescript
test("未知 Xero payRunStatus 必须拒绝，不能默认成 Draft", () => {
  assert.throws(
    () => toDomainPayRun({ ...fixture.payRun, payRunStatus: "Processing" }),
    /未知的 payRunStatus.*Processing/,
  );
});

test("Posted 时间会映射到领域模型", () => {
  const run = toDomainPayRun({
    ...fixture.payRun,
    payRunStatus: "Posted",
    postedDateTime: "2026-09-23T10:03:00+12:00",
  });
  assert.equal(run.postedAt, "2026-09-23T10:03:00+12:00");
});
```

- [ ] **步骤 2：确认映射测试处于 RED**

执行： `node --test tests/adapters/xero-mapping.test.ts`

预期： FAIL because unknown status currently becomes Draft and `postedAt` is absent.

- [ ] **步骤 3：实现严格映射**

Add `postedDateTime?: string` to `XeroPayRunJson`, `postedAt?: IsoTimestamp` to `PayRun`, and use an exhaustive parser:

```typescript
function payRunStatusOf(value: string | undefined): PayRunStatus {
  if (value === "Draft" || value === "Posted") return value;
  throw new Error(`Xero 返回未知的 payRunStatus：${JSON.stringify(value)}`);
}
```

Map `postedDateTime` only when it is a non-empty string.

- [ ] **步骤 4：编写会失败的 Dockerfile 契约测试**

Create `tests/e2e/dockerfile.test.ts`:

```typescript
test("生产镜像从 lockfile 安装 runtime dependencies", async () => {
  const dockerfile = await readFile(new URL("../../Dockerfile", import.meta.url), "utf8");
  assert.match(dockerfile, /COPY package\.json package-lock\.json/);
  assert.match(dockerfile, /npm ci --omit=dev/);
});
```

- [ ] **步骤 5：确认 Dockerfile 测试处于 RED**

执行： `node --test tests/e2e/dockerfile.test.ts`

预期： FAIL because the current Dockerfile copies only `package.json` and skips `npm ci`.

- [ ] **步骤 6：修复 Dockerfile 并确认 GREEN**

Use this dependency layer before copying `src`:

```dockerfile
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
```

执行：

```bash
node --test tests/adapters/xero-mapping.test.ts tests/e2e/dockerfile.test.ts
npm run typecheck
sh scripts/run-tests.sh
```

预期： focused tests and complete suite pass with no warnings or failures.

- [ ] **步骤 7：提交任务 1**

```bash
git add Dockerfile src/domain/payrun.ts src/adapters/xero-mapping.ts tests/adapters/xero-mapping.test.ts tests/e2e/dockerfile.test.ts
git commit -m "fix: make xero status mapping and image fail safe"
```

### 任务 2：以可恢复工作流状态替换终态过账结果

**文件：**
- Modify: `src/app/state.ts`
- Create: `tests/app/state.test.ts`

**接口：**
- 产出： `PayrollWorkflowStatus`, `PeriodWorkflowRecord`, `PendingNotification`, `normalisePostState()`, `readPostState()`, `workflowFor()`, `upsertWorkflow()`, `isTerminalWorkflow()`
- 依赖： legacy `post.json` documents and new version-2 documents

- [ ] **步骤 1：编写会失败的状态与迁移测试**

Cover these exact behaviors:

```typescript
test("Post Failed legacy record migrates to recoverable NeedsAttention", () => {
  const state = normalisePostState({ version: 1, locks: [], results: [legacyFailure], tuesdayChecks: [], audit: [] });
  assert.equal(workflowFor(state, "2026-09-17")?.status, "NeedsAttention");
  assert.equal(isTerminalWorkflow(workflowFor(state, "2026-09-17")!), false);
});

test("only XeroPosted is terminal", () => {
  for (const status of ["DraftMissing", "DraftReady", "AwaitingManualPost", "NeedsAttention"] as const) {
    assert.equal(isTerminalWorkflow(makeWorkflow(status)), false);
  }
  assert.equal(isTerminalWorkflow(makeWorkflow("XeroPosted")), true);
});

test("upsert replaces one period without dropping another", () => {
  const result = upsertWorkflow(stateWithTwoPeriods, replacement);
  assert.equal(result.workflows.length, 2);
  assert.equal(workflowFor(result, replacement.payPeriodStartDate)?.status, replacement.status);
});
```

- [ ] **步骤 2：确认 RED**

执行： `node --test tests/app/state.test.ts`

预期： FAIL because version-2 workflow APIs do not exist.

- [ ] **步骤 3：实现第二版状态类型**

Use these public shapes:

```typescript
export type PayrollWorkflowStatus =
  | "DraftMissing"
  | "DraftReady"
  | "AwaitingManualPost"
  | "NeedsAttention"
  | "XeroPosted";

export interface PeriodWorkflowRecord {
  readonly payPeriodStartDate: IsoDate;
  readonly payPeriodEndDate: IsoDate;
  readonly paymentDate: IsoDate;
  readonly payRunId?: string;
  readonly status: PayrollWorkflowStatus;
  readonly filingStatus: "Unknown";
  readonly awaitingSince?: IsoTimestamp;
  readonly postedAt?: IsoTimestamp;
  readonly lastCheckedAt?: IsoTimestamp;
  readonly nextCheckAt?: IsoTimestamp;
  readonly attemptCount: number;
  readonly lastErrorCode?: StopReason;
  readonly lastErrorMessage?: string;
  readonly bonusGrossCents?: number;
  readonly bonusNetDeltaCents?: number;
  readonly totalPayCents?: number;
}

export interface PendingNotification {
  readonly eventKey: string;
  readonly message: MailMessage;
  readonly attempts: number;
  readonly queuedAt: IsoTimestamp;
  readonly deliveredAt?: IsoTimestamp;
  readonly lastError?: string;
}
```

`PostState` becomes version 2 with `workflows`, `notifications`, `tuesdayChecks`, and `audit`. During Tasks 2–3 it also retains deprecated `locks` and `results` arrays so existing callers remain source-compatible and every task can end with a green full suite. `normalisePostState()` accepts missing/legacy fields, converts `Xero Posted` to `XeroPosted`, converts `Post Failed` to `NeedsAttention`, and preserves Tuesday checks/audit. Task 4 removes all production reads/writes of deprecated arrays; Task 7 removes them from public presentation.

- [ ] **步骤 4：增加统一规范化的 PostState 读取边界**

Add `readPostState(store: Store): Promise<PostState>` in `state.ts`; it reads the raw `post` document and applies `normalisePostState()`. Replace application callers with this helper in later tasks. Store adapters remain generic and do not import application types. Corrupt JSON must still throw; it must not silently reset to empty.

- [ ] **步骤 5：确认 GREEN**

执行：

```bash
node --test tests/app/state.test.ts
npm run typecheck
sh scripts/run-tests.sh
```

预期： state/migration tests and complete suite pass.

- [ ] **步骤 6：提交任务 2**

```bash
git add src/app/state.ts tests/app/state.test.ts
git commit -m "feat: add recoverable payroll workflow state"
```

### 任务 3：增加持久化通知投递与 SMTP

**文件：**
- Modify: `package.json`
- Modify: `package-lock.json`
- Modify: `src/ports/mailer.ts`
- Create: `src/adapters/smtp-mailer.ts`
- Create: `src/app/notification-service.ts`
- Modify: `src/adapters/factory.ts`
- Modify: `src/config.ts`
- Modify: `.env.example`
- Create: `tests/adapters/smtp-mailer.test.ts`
- Create: `tests/app/notification-service.test.ts`
- Create: `tests/config.test.ts`

**接口：**
- 产出： deterministic `MailMessage.messageId`; `NotificationService.enqueue()`, `flush()`; `SmtpMailer`; `AppConfig.smtp`
- 依赖： version-2 `PostState`, `Mailer`, password file outside the repository

- [ ] **步骤 1：编写测试前阅读测试质量规则**

Read the complete `superpowers:test-driven-development/writing-good-tests.md`, then state in the task ledger which production change would make each test fail.

- [ ] **步骤 2：编写会失败的通知队列测试**

Create a Mailer test double that records real `MailMessage` objects and can fail once. Assert:

```typescript
test("notification is persisted before delivery and a normal second flush does not resend", async () => {
  await service.enqueue("2026-09-17:manual-post", message);
  assert.equal(store.peek<PostState>("post")?.notifications[0]?.deliveredAt, undefined);
  await service.flush();
  await service.flush();
  assert.equal(mailer.sent.length, 1);
  assert.ok(store.peek<PostState>("post")?.notifications[0]?.deliveredAt);
});

test("failed SMTP remains pending and retry keeps the same Message-ID", async () => {
  mailer.failNext = true;
  await service.enqueue(eventKey, message);
  await service.flush();
  const firstId = store.peek<PostState>("post")?.notifications[0]?.message.messageId;
  await service.flush();
  assert.equal(mailer.attemptedMessageIds[0], firstId);
  assert.equal(mailer.attemptedMessageIds[1], firstId);
});
```

- [ ] **步骤 3：确认队列行为处于 RED**

执行： `node --test tests/app/notification-service.test.ts`

预期： FAIL because queue APIs and deterministic message IDs do not exist.

- [ ] **步骤 4：实现持久化队列**

`enqueue(eventKey, message)` must write an undelivered record before calling SMTP and must be idempotent by `eventKey`. `flush()` processes pending records oldest first, persists `deliveredAt` only after `Mailer.send()` resolves, records a sanitized error on failure, and never changes payroll workflow status.

Generate message IDs as:

```typescript
messageId: `<${createHash("sha256").update(eventKey).digest("hex")}@xero-payroll-helper.local>`
```

This provides stable replay identity. Document that SMTP has an unavoidable crash window after server acceptance and before local acknowledgement; stable Message-ID is the deduplication mitigation.

- [ ] **步骤 5：安装 SMTP 依赖并编写会失败的适配器/配置测试**

执行：

```bash
npm install nodemailer@^7
npm install --save-dev @types/nodemailer@^7
```

Tests must inject a transport with `sendMail()` and assert host-independent mapping of `from`, `to`, `subject`, text body, and `messageId`. Config tests assert invalid port/secure values fail and `demo` mode requires `SMTP_HOST`, `SMTP_FROM`, `SMTP_USER`, and `SMTP_PASSWORD_FILE`.

- [ ] **步骤 6：确认 SMTP/配置测试处于 RED**

执行： `node --test tests/adapters/smtp-mailer.test.ts tests/config.test.ts`

预期： FAIL because SMTP config and adapter do not exist.

- [ ] **步骤 7：实现 SMTP 与工厂选择逻辑**

Use:

```typescript
export interface SmtpConfig {
  readonly host: string;
  readonly port: number;
  readonly secure: boolean;
  readonly user: string;
  readonly passwordFilePath: string;
  readonly from: string;
}
```

`SmtpMailer.send()` reads the password file at send time, never logs it, and sends text-only mail. Factory behavior is `mock → OutboxMailer`, `demo → SmtpMailer`; `live` remains rejected.

- [ ] **步骤 8：确认 GREEN**

执行：

```bash
node --test tests/app/notification-service.test.ts tests/adapters/smtp-mailer.test.ts tests/config.test.ts
npm run typecheck
sh scripts/run-tests.sh
```

预期： focused tests and complete suite pass.

- [ ] **步骤 9：提交任务 3**

```bash
git add package.json package-lock.json src/ports/mailer.ts src/adapters/smtp-mailer.ts src/app/notification-service.ts src/adapters/factory.ts src/config.ts .env.example tests/app/notification-service.test.ts tests/adapters/smtp-mailer.test.ts tests/config.test.ts
git commit -m "feat: add durable smtp notifications"
```

### 任务 4：实现人工过账复核

**文件：**
- Rewrite: `src/app/posting-service.ts`
- Modify: `src/app/mail-templates.ts`
- Modify: `src/domain/selection.ts`
- Modify: `src/ports/xero.ts`
- Modify: `src/adapters/xero-sdk.ts`
- Modify: `src/adapters/mock-xero.ts`
- Rewrite: `tests/app/posting-service.test.ts`
- Modify: `tests/domain/selection.test.ts`

**接口：**
- 产出： `ManualPostingService.begin(period)`, `reconcile(period)` and `ManualPostOutcome`; mail templates for request, delayed reminder, escalation, and success
- 依赖： Xero GET/list operations, `DraftSnapshot`, version-2 workflow state, `NotificationService`

- [ ] **步骤 1：用会失败的人工流程测试替换自动过账测试**

The focused suite must cover:

```typescript
test("Wednesday begins AwaitingManualPost without calling Xero postPayRun", async () => {
  const outcome = await service.begin({ period });
  assert.equal(outcome.status, "AwaitingManualPost");
  assert.equal(xero.requests().some(r => r.operation === "postPayRun"), false);
  assert.equal(pendingKinds(store), "manual-post-required");
});

test("manual Xero posting is discovered later and becomes terminal success", async () => {
  await service.begin({ period });
  xero.simulateExternalPost(payRunId);
  const outcome = await service.reconcile({ period });
  assert.equal(outcome.status, "XeroPosted");
  assert.equal(outcome.calculation?.transferTotal.cents, 267_000);
  assert.equal(outcome.filingStatus, "Unknown");
});

test("temporary GET failure remains recoverable", async () => {
  xero.failNextCall("getPayRun");
  const outcome = await service.reconcile({ period });
  assert.notEqual(outcome.status, "XeroPosted");
  assert.ok(outcome.nextCheckAt);
});

test("Posted without target payslip is NeedsAttention, never zero-dollar success", async () => {
  xero.replacePayRun(makePayRun({ payRunId, payRunStatus: "Posted", paySlips: [] }));
  const outcome = await service.reconcile({ period });
  assert.equal(outcome.status, "NeedsAttention");
  assert.equal(outcome.calculation, undefined);
});
```

Also test one 30-minute reminder, one 2-hour escalation, no duplicate notifications, and recovery from `NeedsAttention` to `XeroPosted`.

- [ ] **步骤 2：确认 RED**

执行： `node --test tests/app/posting-service.test.ts tests/domain/selection.test.ts`

预期： FAIL because the current service calls `postPayRun`, terminalizes failure, and lacks manual states.

- [ ] **步骤 3：增加不限定状态的工资批次选择**

Add `selectUniquePayRun()` that validates calendar, period, unique candidate, and target employee while allowing Draft or Posted. Keep `selectUniqueDraft()` for Draft mutation. Remove `PostPayRunInput` and `postPayRun()` from `XeroPayrollPort`, remove the unsupported method from `XeroSdkPayrollAdapter`, and expose `simulateExternalPost(payRunId)` only on `MockXeroPayroll` for tests. This makes an accidental production auto-post call a compile-time error.

- [ ] **步骤 4：实现 `ManualPostingService.begin()`**

`begin()` validates Xero, records `AwaitingManualPost`, sets `awaitingSince`, `lastCheckedAt`, and `nextCheckAt = now + 5 minutes`, and enqueues exactly one `manual-post-required` notification. If Xero is already Posted, it immediately follows the success reconciliation path.

- [ ] **步骤 5：实现 `reconcile()`**

Rules:

```text
Draft before 30m     -> AwaitingManualPost, next check +5m
Draft at >=30m       -> AwaitingManualPost, enqueue delayed reminder once
Draft at >=120m      -> NeedsAttention, enqueue escalation once, keep next check +5m
Posted + valid slip  -> XeroPosted, calculate/display amounts, enqueue success once
GET/network failure  -> preserve current nonterminal status, record sanitized error, next check +5m
missing/ambiguous    -> NeedsAttention, keep reconciling, enqueue changed-error notification once
```

No production port contains a posting operation.

- [ ] **步骤 6：替换邮件模板**

Extend `MailKind` with `manual-post-required`, `manual-post-delayed`, `manual-post-escalated`, and `workflow-recovered`. All success and reminder bodies retain `IRD_CAVEAT`; the requested action says `Post and file`, not merely `Post Pay Run`.

- [ ] **步骤 7：确认 GREEN**

执行：

```bash
node --test tests/app/posting-service.test.ts tests/domain/selection.test.ts
npm run typecheck
sh scripts/run-tests.sh
```

预期： no mock request uses `postPayRun`; all recovery/reminder/success cases pass.

- [ ] **步骤 8：提交任务 4**

```bash
git add src/app/posting-service.ts src/app/mail-templates.ts src/domain/selection.ts src/ports/xero.ts src/adapters/xero-sdk.ts src/adapters/mock-xero.ts tests/app/posting-service.test.ts tests/domain/selection.test.ts
git commit -m "feat: reconcile manual xero posting"
```

### 任务 5：让调度持久化、可补跑并可从重启恢复

**文件：**
- Modify: `src/time/auckland.ts`
- Rewrite: `src/scheduler/plan.ts`
- Create: `src/scheduler/runner.ts`
- Modify: `src/scheduler/main.ts`
- Rewrite: `tests/scheduler/plan.test.ts`
- Create: `tests/scheduler/runner.test.ts`
- Modify: `tests/time/auckland.test.ts`
- Create: `tests/e2e/restart-recovery.test.ts`

**接口：**
- 产出： `payPeriodDueAtOrBefore()`, `dueSchedulerActions(now, state, anchor)`, `SchedulerRunner.tick()`
- 依赖： TuesdayCheckService, ManualPostingService, NotificationService, persisted PostState

- [ ] **步骤 1：编写会失败的补跑与重复 tick 测试**

Include:

```typescript
test("Thursday restart catches up a missed Wednesday cutoff for the previous due period", () => {
  const now = new Date("2026-09-23T23:00:00Z"); // Thu 11:00 NZST
  const actions = dueSchedulerActions(now, emptyPostState(), TEST_ANCHOR);
  assert.deepEqual(actions.map(a => a.kind), ["begin-manual-post"]);
  assert.equal(actions[0]?.period.paymentDate, "2026-09-23");
});

test("persisted XeroPosted workflow is never reconciled again", () => {
  assert.equal(dueSchedulerActions(now, stateWithPosted, TEST_ANCHOR).length, 0);
});

test("two ticks at the same instant execute each due action once", async () => {
  await runner.tick(now);
  await runner.tick(now);
  assert.equal(manualPosting.beginCalls, 1);
});

test("DST change retains Tuesday 09:00 and Wednesday 10:00 local behavior", () => {
  assert.equal(formatZoned(actions[0]!.at).includes("10:00:00"), true);
});
```

- [ ] **步骤 2：确认 RED**

执行： `node --test tests/scheduler/plan.test.ts tests/scheduler/runner.test.ts tests/time/auckland.test.ts tests/e2e/restart-recovery.test.ts`

预期： FAIL because current planning only returns the next future event and main uses an in-memory completed set.

- [ ] **步骤 3：实现到期周期日历辅助函数**

`payPeriodDueAtOrBefore()` uses floor-aligned seven-day arithmetic rather than current `payPeriodFor()` ceil behavior, so a Thursday restart targets Wednesday's just-due pay period. Keep the existing helper unchanged for Web's “current upcoming payment” display.

- [ ] **步骤 4：实现持久化的到期动作规划**

Use these kinds:

```typescript
export type SchedulerActionKind = "tuesday-check" | "begin-manual-post" | "reconcile-post" | "flush-notifications";
```

Planning scans every nonterminal workflow whose `nextCheckAt <= now`, always includes pending-notification flushing, catches up Tuesday until Wednesday cutoff, and catches up a missed Wednesday begin action for the most recent due period. It must never depend on an in-memory completed set.

- [ ] **步骤 5：提取可测试的 runner**

`SchedulerRunner.tick(now)` reloads normalized state before planning, executes actions serially, and relies on persisted records/idempotent event keys for duplicate suppression. `main.ts` becomes a one-minute loop around `runner.tick(clock.now())` plus heartbeat.

Add `tests/e2e/restart-recovery.test.ts` using a temporary `JsonFileStore`: run one `SchedulerRunner` at Wednesday 10:00, construct a second runner against the same directory at 10:05, and assert the second runner reconciles the existing workflow without queuing a second `manual-post-required` event.

- [ ] **步骤 6：确认 GREEN**

执行：

```bash
node --test tests/scheduler/plan.test.ts tests/scheduler/runner.test.ts tests/time/auckland.test.ts tests/e2e/restart-recovery.test.ts
npm run typecheck
sh scripts/run-tests.sh
```

预期： catch-up, duplicate tick, restart, and DST cases pass.

- [ ] **步骤 7：提交任务 5**

```bash
git add src/time/auckland.ts src/scheduler/plan.ts src/scheduler/runner.ts src/scheduler/main.ts tests/scheduler/plan.test.ts tests/scheduler/runner.test.ts tests/time/auckland.test.ts tests/e2e/restart-recovery.test.ts
git commit -m "feat: make payroll scheduling restart safe"
```

### 任务 6：使用带 fencing token 的周期租约串行化 Web 与 Scheduler

**文件：**
- Create: `src/ports/period-lock.ts`
- Create: `src/adapters/directory-period-lock.ts`
- Create: `src/adapters/memory-period-lock.ts`
- Modify: `src/app/draft-service.ts`
- Modify: `src/app/posting-service.ts`
- Modify: `src/server/main.ts`
- Modify: `src/scheduler/main.ts`
- Create: `tests/adapters/directory-period-lock.test.ts`
- Modify: `tests/app/draft-service.test.ts`
- Modify: `tests/app/posting-service.test.ts`

**接口：**
- 产出： `PeriodLock.acquire()`, `PeriodLock.withLease(periodKey, owner, action)` and `LeaseGuard.assertCurrent()` / `release()`
- 依赖： shared `STORE_DIR`, pay-period start date, SystemClock/FixedClock

- [ ] **步骤 1：编写会失败的真实文件系统租约测试**

Use `mkdtemp()` under `/tmp` and two independent `DirectoryPeriodLock` instances. Cover mutual exclusion, timeout, stale takeover, and fencing:

```typescript
test("old holder cannot commit after stale takeover", async () => {
  const firstGuard = await first.acquire(key, "web");
  clock.advance(LEASE_TTL_MS + 1);
  const secondGuard = await second.acquire(key, "scheduler");
  await assert.rejects(() => firstGuard.assertCurrent(), LeaseLostError);
  await secondGuard.assertCurrent();
});
```

- [ ] **步骤 2：确认 RED**

执行： `node --test tests/adapters/directory-period-lock.test.ts`

预期： FAIL because the period-lock interfaces do not exist.

- [ ] **步骤 3：实现原子目录租约**

The public interface is:

```typescript
export interface LeaseGuard {
  assertCurrent(): Promise<void>;
  release(): Promise<void>;
}

export interface PeriodLock {
  acquire(periodKey: string, owner: string): Promise<LeaseGuard>;
  withLease<T>(periodKey: string, owner: string, action: (guard: LeaseGuard) => Promise<T>): Promise<T>;
}
```

The lock directory is `${STORE_DIR}/locks/<safe-period-key>.lock`. Acquisition uses atomic `mkdir`; metadata contains a random fencing token, owner, pid, hostname, acquiredAt, and expiresAt. A heartbeat refreshes the same token before one-third of the TTL. Stale takeover renames the old directory to a unique tombstone before creating the new directory. `assertCurrent()` rereads metadata and rejects if the token changed or expired. Release removes only a directory whose token still matches.

- [ ] **步骤 4：编写会失败的服务集成竞态测试**

Block DraftService inside a fake Xero write, start `ManualPostingService.begin()` for the same period, and assert Scheduler cannot transition until Draft releases. Then reverse the order and assert a Draft submission receives `POSTING_LOCKED` without any Xero mutation.

- [ ] **步骤 5：确认集成测试处于 RED**

执行： `node --test tests/app/draft-service.test.ts tests/app/posting-service.test.ts`

预期： FAIL because both services currently perform check-then-act without a shared lease.

- [ ] **步骤 6：集成租约**

Wrap the complete Draft transaction and Wednesday begin/reconcile transaction. Call `guard.assertCurrent()` immediately before each Xero write and immediately before each local state write. Web and Scheduler construct the same directory-lock adapter from `STORE_DIR`; tests use the memory adapter.

- [ ] **步骤 7：确认 GREEN**

执行：

```bash
node --test tests/adapters/directory-period-lock.test.ts tests/app/draft-service.test.ts tests/app/posting-service.test.ts
npm run typecheck
sh scripts/run-tests.sh
```

预期： lease and race tests pass; complete suite remains green.

- [ ] **步骤 8：提交任务 6**

```bash
git add src/ports/period-lock.ts src/adapters/directory-period-lock.ts src/adapters/memory-period-lock.ts src/app/draft-service.ts src/app/posting-service.ts src/server/main.ts src/scheduler/main.ts tests/adapters/directory-period-lock.test.ts tests/app/draft-service.test.ts tests/app/posting-service.test.ts
git commit -m "feat: fence payroll period mutations"
```

### 任务 7：在 API、界面和文档中清晰呈现新工作流

**文件：**
- Modify: `src/server/main.ts`
- Modify: `src/server/page.ts`
- Modify: `tests/e2e/web-smoke.test.ts`
- Modify: `README.md`
- Modify: `docs/IMPLEMENTATION-PLAN.md`
- Create: `docs/UI-STATUS-REFERENCE-LOCK.md`
- Modify: `.env.example`

**接口：**
- 产出： `/api/status.workflow`, UI labels/actions for all five workflow states, current test/config documentation
- 依赖： normalized PostState and DraftSnapshot

- [ ] **步骤 1：完成 Refero 直接构建研究锁定**

Use this brief:

```text
Designing a single-operator payroll status screen for a technically comfortable business owner on web.
Goal: know whether Draft is ready, whether manual Post and file is required, and how much to transfer.
Tone: operational, calm, high-trust; errors must be unmistakable without feeling alarming.
Main objection/risk: confusing Xero Posted with IRD accepted, or editing after cutoff.
Must remember: one clear “what should I do now?” line for every state.
Constraints: retain the current compact dark UI, no imagery, no broad redesign, accessible status text beyond color.
Research needed: bundled craft details and copywriting; screen-state hierarchy only.
Path: direct build.
```

Read Refero's bundled `references/craft-details.md` and `references/copywriting.md`. If live Refero MCP tools are callable, additionally inspect two operational status/dashboard screen references; otherwise use the current product as the concrete visual source. Write `docs/UI-STATUS-REFERENCE-LOCK.md` with the references, these locked traits, and a decision ledger:

```text
Primary direction: current compact dark payroll tool.
Preserve: near-black canvas, thin borders, one-column 720px content, tabular monetary values, low-radius panels.
Borrow only: explicit status heading + next-action copy; text/icon state redundancy from accessibility craft guidance.
Role rules: green only for confirmed XeroPosted; red only for NeedsAttention/errors; blue for the single current action; amber for waiting/reminders.
Media strategy: no imagery; code-native text, borders, and status symbols only.
Reject: dashboard grids, gradients, decorative illustration, color-only status, or celebratory “IRD accepted” language.
```

- [ ] **步骤 2：编写会失败的 HTTP/UI 测试**

Add assertions that `/api/status` includes one `workflow` object rather than exposing internal arrays, and rendered HTML contains:

```text
等待你在 Xero 执行 Post and file
Xero 已 Posted
IRD filing 结果请在 Xero 核对
需要处理
```

Assert the Draft button is disabled when workflow status is `AwaitingManualPost`, `NeedsAttention` after cutoff, or `XeroPosted`.

- [ ] **步骤 3：确认 RED**

执行： `node --test tests/e2e/web-smoke.test.ts`

预期： FAIL because current API returns raw `postState` and UI only understands success/failure results.

- [ ] **步骤 4：实现 API 与界面呈现**

Return only the current period workflow and Tuesday check from `/api/status`. Render each workflow status with a human action; always show the last Xero check time and sanitized last error. Continue displaying tax-before Bonus, Bonus net increase, and transfer total from the snapshot/workflow.

- [ ] **步骤 5：更新文档**

README must state the manual-post production baseline, real current test command, Demo-only integration boundary, SMTP variables, and Compose commands. `docs/IMPLEMENTATION-PLAN.md` becomes a pointer to the approved spec and this plan plus the actual phase status; remove statements that `XERO_MODE` only accepts mock or that runtime dependencies are zero.

- [ ] **步骤 6：确认 GREEN 并对照研究锁定**

执行：

```bash
node --test tests/e2e/web-smoke.test.ts
npm run typecheck
sh scripts/run-tests.sh
```

预期： API/UI tests and complete suite pass. Inspect the rendered page at desktop and narrow mobile width; confirm every visual/copy decision still matches `docs/UI-STATUS-REFERENCE-LOCK.md`, then record the comparison result in that file.

- [ ] **步骤 7：提交任务 7**

```bash
git add src/server/main.ts src/server/page.ts tests/e2e/web-smoke.test.ts README.md docs/IMPLEMENTATION-PLAN.md docs/UI-STATUS-REFERENCE-LOCK.md .env.example
git commit -m "feat: present manual posting workflow"
```

### 任务 8：验证当前镜像、Compose 恢复能力与 Demo 就绪状态

**文件：**
- Modify if verification exposes a defect: `compose.yaml`, `Dockerfile`, healthcheck sources, and their directly covering tests
- Modify: `STATUS.md` in the central project only
- Create: `docs/DEMO-RUNBOOK.md`

**接口：**
- 产出： fresh-image evidence, restart-recovery evidence, Demo Company runbook, final handoff status
- 依赖： complete feature branch and approved production safety gates

- [ ] **步骤 1：在任何真实连接前编写 Demo 操作手册**

The runbook must give exact commands/observations for: secure token file mode 0600; Demo tenant verification; base Draft; Bonus add/update; Tuesday reminder; Wednesday manual-post reminder; human `Post and file`; tool detection of Posted; SMTP receipt; Xero filing-history check; optional `POST /PayRuns` capability probe with an explicit Demo-only confirmation flag. It must contain no credential values.

- [ ] **步骤 2：运行完整本地验证套件**

执行：

```bash
npm ci
npm run typecheck
sh scripts/run-tests.sh
docker compose config --quiet
docker compose build --no-cache
docker compose up -d
docker compose ps
curl --fail http://127.0.0.1:8080/healthz
curl --fail http://127.0.0.1:8080/api/status
```

预期： dependency install, typecheck, all tests, Compose validation and no-cache build exit 0; Web and Scheduler become healthy; status endpoint returns mock mode and a normalized workflow view.

- [ ] **步骤 3：在 mock 模式演练重启恢复**

Create a Draft through `/api/draft`, capture its `PayRunID`, the current `draft.json` checksum, and Scheduler heartbeat timestamp. Run `docker compose restart scheduler`, wait for healthy status, then verify the heartbeat timestamp advances while the same Draft `PayRunID` and checksum remain. The persisted awaiting-workflow/duplicate-notification behavior is proven separately by `tests/e2e/restart-recovery.test.ts`; no production clock or state file is manually altered.

- [ ] **步骤 4：检查运行时依赖是否存在**

执行：

```bash
docker compose exec -T web node -e "import('xero-node').then(() => console.log('xero-node ok'))"
docker compose exec -T web node -e "import('nodemailer').then(() => console.log('nodemailer ok'))"
```

预期： both imports print `ok` and exit 0.

- [ ] **步骤 5：停止服务但保留具名数据卷**

执行： `docker compose down`

预期： containers stop; `xero-payroll-helper-data` remains available for deliberate inspection/migration.

- [ ] **步骤 6：重新进行一次全分支审查**

Use the requesting-code-review checklist against the approved spec, this plan, every Review Focus item, and `git diff main...HEAD`. Critical/Important findings get one TDD fix pass; minor findings are recorded for the user.

- [ ] **步骤 7：审查修正后运行最终验证**

执行：

```bash
npm run typecheck
sh scripts/run-tests.sh
docker compose config --quiet
docker compose build
docker compose up -d
docker compose ps
curl --fail http://127.0.0.1:8080/healthz
docker compose down
git status --short
```

预期： every command exits 0, both services become healthy before shutdown, and Git status is clean except an explicitly documented central `STATUS.md` update outside the feature worktree.

- [ ] **步骤 8：提交文档并记录中央交接信息**

```bash
git add docs/DEMO-RUNBOOK.md compose.yaml Dockerfile
git commit -m "docs: add demo payroll validation runbook"
```

Update central `STATUS.md` with exact commands, test counts, container health, known limitations, Demo credentials still required, and the next safe action. Do not perform Demo or production API calls until the required credentials and confirmation are available.

## 执行说明

- Execution method is **Native/inline**, as requested by the user (“你接手做吧”); no implementation subagents are used.
- Before Task 0 execution, claim the central single-writer lease. Keep it active only while continuously working; update `STATUS.md` and release it on any user-wait pause.
- After Task 0, use the isolated worktree for product files, but always use `/opt/docker/xero-payroll-helper/STATUS.md` for central coordination.
- The implementation may finish all offline/mock/Compose work without credentials. Demo Company and real SMTP delivery remain an explicit external-input gate, not a reason to weaken tests or connect production.
