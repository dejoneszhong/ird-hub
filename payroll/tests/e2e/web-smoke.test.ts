import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderPage } from "../../src/server/page.ts";
import { emptyPostState } from "../../src/app/state.ts";
import type { PayrollWorkflowStatus, PeriodWorkflowRecord } from "../../src/app/state.ts";
import { testConfig, weekPeriod, WEDNESDAY_AFTERNOON } from "../helpers.ts";

const PORT = 38_181;
const BASE = `http://127.0.0.1:${PORT}`;

/** 某些受限沙箱禁止监听任何端口（EPERM），这时端到端用例应跳过而不是误报失败。 */
async function canListen(): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.once("error", () => resolve(false));
    probe.listen(0, "127.0.0.1", () => probe.close(() => resolve(true)));
  });
}

async function waitForHealth(timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const response = await fetch(`${BASE}/healthz`);
      if (response.ok) return;
    } catch {
      // 进程还没起来，继续等。
    }
    if (Date.now() > deadline) throw new Error("web 进程未在超时前就绪");
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

test("web 进程端到端：提交 Bonus、读回金额、重复提交复用同一 Draft", async (context) => {
  if (!(await canListen())) {
    context.skip("当前环境禁止监听本地端口（EPERM），跳过端到端 HTTP 冒烟测试");
    return;
  }

  const storeDir = await mkdtemp(join(tmpdir(), "xph-e2e-"));
  const child = spawn(process.execPath, ["src/server/main.ts"], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      XERO_MODE: "mock",
      SERVICE_ROLE: "web",
      PORT: String(PORT),
      STORE_DIR: storeDir,
      PAY_PERIOD_ANCHOR_DATE: "2026-09-30",
      XERO_PAYROLL_CALENDAR_ID: "CAL-1",
      XERO_EMPLOYEE_ID: "EMP-1",
      XERO_BONUS_EARNINGS_TYPE: "Bonus Extra Pay",
      NOTIFY_TO: "payroll@example.invalid",
    },
    stdio: "ignore",
  });

  try {
    await waitForHealth();

    const first = await fetch(`${BASE}/api/draft`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ bonus: "1000.00" }),
    });
    assert.equal(first.status, 200);
    const firstPayload = (await first.json()) as Record<string, unknown>;
    assert.equal(firstPayload.createdPayRun, true);
    assert.equal(firstPayload.bonusNetDelta, "670.00");
    assert.equal(firstPayload.transferTotal, "2670.00");

    const second = await fetch(`${BASE}/api/draft`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ bonus: "1000.00" }),
    });
    const secondPayload = (await second.json()) as Record<string, unknown>;
    assert.equal(secondPayload.createdPayRun, false, "重复提交必须复用同一个 Draft");
    assert.equal(secondPayload.payRunId, firstPayload.payRunId);
    assert.equal(secondPayload.unchanged, true);
    assert.equal(secondPayload.transferTotal, "2670.00", "重复提交不得改变净额");

    const invalid = await fetch(`${BASE}/api/draft`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ bonus: "10.005" }),
    });
    assert.equal(invalid.status, 400);

    const status = await fetch(`${BASE}/api/status`);
    const statusPayload = (await status.json()) as { mode: string; warnings: string[]; workflow?: { status?: string }; postState?: unknown };
    assert.equal(statusPayload.mode, "mock");
    assert.ok(statusPayload.warnings.length > 0);
    assert.equal("workflow" in statusPayload, true);
    assert.equal(statusPayload.workflow?.status, "DraftReady");
    assert.equal("postState" in statusPayload, false, "API 不得暴露内部状态数组");
  } finally {
    child.kill("SIGTERM");
  }
});

function workflow(status: PayrollWorkflowStatus): PeriodWorkflowRecord {
  return {
    payPeriodStartDate: "2026-09-17", payPeriodEndDate: "2026-09-23", paymentDate: "2026-09-23",
    payRunId: "PR-1", status, filingStatus: "Unknown", attemptCount: 1,
    awaitingSince: "2026-09-22T22:00:00.000Z", lastCheckedAt: "2026-09-22T22:05:00.000Z",
    nextCheckAt: "2026-09-22T22:10:00.000Z", lastErrorMessage: status === "NeedsAttention" ? "Xero 暂时无法确认" : undefined,
  };
}

test("页面为人工过账状态提供明确动作、IRD 提醒和 Draft 锁定", () => {
  const config = testConfig();
  const period = weekPeriod(config);
  const render = (status: PayrollWorkflowStatus) => renderPage({
    now: WEDNESDAY_AFTERNOON, period,
    postState: { ...emptyPostState(), workflows: [workflow(status)] }, warnings: [],
  });

  const awaiting = render("AwaitingManualPost");
  assert.match(awaiting, /等待你在 Xero 执行 Post and file/);
  assert.match(awaiting, /<button[^>]*disabled/);

  const posted = render("XeroPosted");
  assert.match(posted, /Xero 已 Posted/);
  assert.match(posted, /IRD filing 结果请在 Xero 核对/);
  assert.match(posted, /<button[^>]*disabled/);

  const attention = render("NeedsAttention");
  assert.match(attention, /需要处理/);
  assert.match(attention, /Xero 暂时无法确认/);
  assert.match(attention, /<button[^>]*disabled/);
});

test("工资页面可明确选择无 Bonus，并显示自动转账扣除后的手工金额", () => {
  const config = testConfig();
  const html = renderPage({ now: WEDNESDAY_AFTERNOON, period: weekPeriod(config), postState: emptyPostState(), warnings: [] });
  assert.match(html, /无 Bonus/);
  assert.match(html, /有 Bonus/);
  assert.match(html, /银行自动转账/);
  assert.match(html, /本周需手工转账/);
  assert.match(html, /ird-nav/);
  assert.match(html, /正在转到每周工资周期/);
});

test("网页刷新以 Xero 实时 Posted 状态覆盖旧的本地失败记录", () => {
  const config = testConfig();
  const period = weekPeriod(config);
  const html = renderPage({
    now: WEDNESDAY_AFTERNOON,
    period,
    postState: { ...emptyPostState(), tuesdayChecks: [{ payPeriodStartDate: period.payPeriodStartDate, checkedAt: "2026-09-22T19:00:00.000Z", ok: false, reason: "EMPLOYEE_MISMATCH", message: "旧摘要误报" }] },
    liveCheck: { payPeriodStartDate: period.payPeriodStartDate, checkedAt: "2026-09-23T01:00:00.000Z", ok: true, payRunId: "PR-1", payRunStatus: "Posted", message: "Xero 当前状态：Posted" },
    warnings: [],
  });
  assert.match(html, /Xero 已 Posted/);
  assert.match(html, /Xero 状态检查：Posted/);
  assert.doesNotMatch(html, /旧摘要误报/);
});
