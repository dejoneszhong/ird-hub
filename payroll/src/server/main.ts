import { findPaySlip } from "../domain/payrun.ts";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { ConfigError, InvalidAmountError, PayrollStopError } from "../domain/errors.ts";
import { formatMoney, parseMoney } from "../domain/money.ts";
import { SystemClock } from "../adapters/clock.ts";
import { JsonFileStore } from "../adapters/json-file-store.ts";
import { DirectoryPeriodLock } from "../adapters/directory-period-lock.ts";
import { createReadOnlyXeroPort, createXeroPort } from "../adapters/factory.ts";
import { DraftService } from "../app/draft-service.ts";
import { inspectCurrentPayRun } from "../app/tuesday-check.ts";
import { ReadOnlySyncService } from "../app/read-only-sync.ts";
import { readPostState, visibleWorkflow } from "../app/state.ts";
import { loadRuntimeConfig } from "../oauth/runtime-config.ts";
import { createOAuthDependencies, handleOAuthRoute } from "./oauth-routes.ts";
import { TestNotificationService } from "../app/test-notification-service.ts";
import { currentPayPeriodFor, formatZoned } from "../time/auckland.ts";
import { renderPage } from "./page.ts";
import { join } from "node:path";
import { FySummaryService } from "../app/fy-summary.ts";
import { zonedDateString } from "../time/auckland.ts";
import { renderReadOnlyPage } from "./read-only-page.ts";

const MAX_BODY_BYTES = 4_096;

async function main(): Promise<void> {
  const config = await loadRuntimeConfig(process.env);
  const oauth = createOAuthDependencies(config);
  const periodAt = (now: Date) => currentPayPeriodFor(now, config.payPeriodAnchorDate, config.timezone, config.payPeriodStartOffsetDays, config.payPeriodEndOffsetDays);
  oauth.testEmail = () => new TestNotificationService(config).queueAndFlush(periodAt(new Date()).payPeriodStartDate);
  if (config.serviceRole !== "web") {
    throw new ConfigError(`本进程只应作为 web 运行，收到 SERVICE_ROLE=${config.serviceRole}`);
  }

  const clock = new SystemClock();
  const store = new JsonFileStore({ dir: config.storeDir, role: "web", writable: ["draft"] });
  await store.ensureWritable();
  const periodLock = new DirectoryPeriodLock({ rootDir: config.storeDir, clock });
  const readOnly = config.mode === "readonly" ? new ReadOnlySyncService({
    xero: createReadOnlyXeroPort(config), payrollCalendarId: config.payrollCalendarId,
    employeeId: config.employeeId, bonusEarningsType: config.bonusEarningsType,
  }) : undefined;
  // 建设期间暂停所有 Xero 调用：页面只读本地已有状态，不发任何 Xero 请求（XERO_PAUSED=1）。
  const xeroPaused = process.env.XERO_PAUSED === "1";
  const liveCheckCache = new Map<string, { at: number; value: Awaited<ReturnType<typeof currentCheckUncached>> }>();
  const LIVE_CHECK_TTL_MS = 5 * 60 * 1000;
  const liveXero = config.mode === "readonly" ? undefined : createXeroPort(config);
  const fySummary = liveXero === undefined ? undefined : new FySummaryService({ xero: liveXero, payrollCalendarId: config.payrollCalendarId, employeeId: config.employeeId, cacheFile: join(config.storeDir, "fy-detail.json"), summaryDir: config.storeDir, paused: xeroPaused });
  const drafts = config.mode === "readonly" ? undefined : new DraftService({
    xero: liveXero!, store, clock, config, periodLock,
  });

  const server = createServer((request, response) => {
    handle(request, response).catch((error: unknown) => {
      log(`请求处理异常：${error instanceof Error ? error.message : String(error)}`);
      sendJson(response, 500, { message: "内部错误" });
    });
  });

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? "/", `http://localhost:${config.port}`);

    if (request.method === "GET" && url.pathname === "/healthz") {
      response.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
      response.end("ok");
      return;
    }

    if (await handleOAuthRoute(request, response, oauth)) return;
    if (config.oauth.enabled) {
      if (url.pathname === "/") { response.writeHead(302, { location: "/oauth" }); response.end(); }
      else sendJson(response, 409, { message: "DEMO_SETUP_IN_PROGRESS" });
      return;
    }
    if ((config.mode === "demo" || config.mode === "live") && request.method === "POST" && request.headers.origin !== config.oauth.externalOrigin) { sendJson(response, 403, { message: "ORIGIN_DENIED" }); return; }

    if (config.mode === "readonly") {
      if (request.method === "GET" && url.pathname === "/api/readonly-sync") {
        const period = periodAt(clock.now());
        try { sendJson(response, 200, await readOnly!.sync(period)); }
        catch (error) {
          if (error instanceof PayrollStopError) { sendJson(response, 409, { message: error.message, reason: error.reason }); return; }
          throw error;
        }
        return;
      }
      if (request.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
        const period = periodAt(clock.now());
        let snapshot;
        let errorMessage: string | undefined;
        try { snapshot = await readOnly!.sync(period); }
        catch (error) {
          if (error instanceof PayrollStopError) errorMessage = error.message;
          else throw error;
        }
        response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        response.end(renderReadOnlyPage({ now: clock.now(), snapshot, error: errorMessage }));
        return;
      }
      if (request.method === "POST") { sendJson(response, 405, { message: "READ_ONLY_MODE：本阶段禁止写入 Xero" }); return; }
      sendJson(response, 404, { message: "not found" });
      return;
    }

    if (request.method === "GET" && url.pathname === "/api/fy-summaries") {
      if (fySummary === undefined) { sendJson(response, 409, { message: "当前模式不支持" }); return; }
      if (xeroPaused) { sendJson(response, 200, { paused: true, years: await fySummary.savedAll() }); return; }
      const result = await fySummary.get(zonedDateString(clock.now(), config.timezone), clock.now(), url.searchParams.get("refresh") === "1");
      sendJson(response, 200, { paused: false, years: await fySummary.savedAll(), ...(result.ready ? {} : { pending: true, done: result.done, total: result.total, ...(result.message === undefined ? {} : { message: result.message }) }) });
      return;
    }

    if (request.method === "GET" && url.pathname === "/api/status") {
      const period = periodAt(clock.now());
      const snapshot = await drafts!.currentSnapshot(period);
      const postState = await readPostState(store);
      const workflow = visibleWorkflow(postState, period, snapshot);
      const liveCheck = await currentCheck(period);
      const liveWorkflow = liveCheck.ok ? {
        ...period,
        ...(liveCheck.payRunId === undefined ? {} : { payRunId: liveCheck.payRunId }),
        ...(workflow?.bonusGrossCents === undefined ? {} : { bonusGrossCents: workflow.bonusGrossCents }),
        ...(workflow?.bonusNetDeltaCents === undefined ? {} : { bonusNetDeltaCents: workflow.bonusNetDeltaCents }),
        ...(workflow?.totalPayCents === undefined ? {} : { totalPayCents: workflow.totalPayCents }),
        status: liveCheck.payRunStatus === "Posted" ? "XeroPosted" : liveCheck.ok ? "DraftReady" : "NeedsAttention",
        filingStatus: "Unknown",
        attemptCount: 0,
        lastCheckedAt: liveCheck.checkedAt,
        ...(liveCheck.payRunStatus === "Posted" ? { postedAt: liveCheck.checkedAt } : {}),
      } : workflow ?? {
        ...period, status: "NeedsAttention", filingStatus: "Unknown", attemptCount: 0,
        lastCheckedAt: liveCheck.checkedAt, lastErrorCode: liveCheck.reason, lastErrorMessage: liveCheck.message,
      };
      sendJson(response, 200, {
        now: formatZoned(clock.now()),
        timezone: config.timezone,
        mode: config.mode,
        period,
        snapshot,
        workflow: liveWorkflow,
        liveXeroStatus: liveCheck,
        localWorkflow: workflow ?? null,
        tuesdayCheck: liveCheck,
        warnings: buildWarnings(config.mode, config.missingIntegrationConfig, config.payPeriodAnchorDate),
      });
      return;
    }

    if (request.method === "POST" && url.pathname === "/api/transfer-click") {
      const period = periodAt(clock.now());
      const snapshot = await drafts!.currentSnapshot(period);
      if (snapshot === undefined) { sendJson(response, 409, { message: "本周还没有金额快照" }); return; }
      try {
        const click = await drafts!.recordTransferClick({
          period,
          amountCents: snapshot.manualTransferAmountCents ?? snapshot.bonusNetDeltaCents,
        });
        sendJson(response, 200, { clickedAt: click.clickedAt });
      } catch (error) {
        if (error instanceof PayrollStopError) { sendJson(response, 409, { message: error.message, reason: error.reason }); return; }
        throw error;
      }
      return;
    }

    if (request.method === "POST" && url.pathname === "/api/draft") {
      const body = await readBody(request);
      let parsed: unknown;
      try {
        parsed = JSON.parse(body);
      } catch {
        sendJson(response, 400, { message: "请求体必须是 JSON" });
        return;
      }
      const bonusInput = (parsed as { bonus?: unknown }).bonus;
      if (typeof bonusInput !== "string") {
        sendJson(response, 400, { message: "缺少 bonus 字段（字符串，例如 \"1000.00\"）" });
        return;
      }

      if (xeroPaused) { sendJson(response, 409, { message: "建设期间已暂停 Xero 调用，暂不能提交 Bonus" }); return; }
      const period = periodAt(clock.now());
      try {
        const submission = await drafts!.submitBonus({
          period,
          bonusGross: parseMoney(bonusInput),
        });
        liveCheckCache.clear();
        sendJson(response, 200, {
          payRunId: submission.payRunId,
          createdPayRun: submission.createdPayRun,
          bonusGross: formatMoney(submission.calculation.bonusGross),
          bonusNetDelta: formatMoney(submission.calculation.bonusNetDelta),
          transferTotal: formatMoney(submission.calculation.transferTotal),
          automaticBankTransfer: formatMoney(submission.automaticBankTransfer),
          manualTransferAmount: formatMoney(submission.manualTransferAmount),
          unchanged: submission.unchanged,
          updatedAt: submission.updatedAt,
        });
      } catch (error) {
        if (error instanceof InvalidAmountError) {
          sendJson(response, 400, { message: error.message });
          return;
        }
        if (error instanceof PayrollStopError) {
          sendJson(response, 409, { message: error.message, reason: error.reason });
          return;
        }
        throw error;
      }
      return;
    }

    if (request.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
      const now = clock.now();
      const period = periodAt(now);
      const snapshot = await drafts!.currentSnapshot(period);
      const postState = await readPostState(store);
      const liveCheck = await currentCheck(period);
      const transfer = await drafts!.pendingTransfer(period, snapshot === undefined ? undefined : snapshot.manualTransferAmountCents ?? snapshot.bonusNetDeltaCents);
      const html = renderPage({
        now,
        period,
        snapshot,
        postState,
        liveCheck,
        ...(transfer === undefined ? {} : { transferPending: { clickedAt: transfer.clickedAt } }),
        ...(url.searchParams.get("fragment") === "1" ? { fragment: true } : {}),
        ...(url.searchParams.get("view") === "cycle" ? { view: "cycle" as const } : url.searchParams.get("view") === "bonus" ? { view: "bonus" as const } : url.searchParams.get("view") === "week" ? { view: "week" as const } : {}),
        warnings: buildWarnings(config.mode, config.missingIntegrationConfig, config.payPeriodAnchorDate),
        automaticBankTransferCents: config.automaticBankTransferCents,
      });
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(html);
      return;
    }

    sendJson(response, 404, { message: "not found" });
  }

  async function currentCheck(period: ReturnType<typeof periodAt>) {
    if (xeroPaused) {
      const state = await readPostState(store);
      const known = state.tuesdayChecks.find((item) => item.payPeriodStartDate === period.payPeriodStartDate);
      return known ?? { payPeriodStartDate: period.payPeriodStartDate, checkedAt: clock.now().toISOString(), ok: false, reason: "POST_NOT_CONFIRMED", message: "Xero 调用已暂停（建设期间），尚无本周已知状态" } as const;
    }
    const key = period.payPeriodStartDate;
    const hit = liveCheckCache.get(key);
    if (hit !== undefined && clock.now().getTime() - hit.at < LIVE_CHECK_TTL_MS) return hit.value;
    const value = await currentCheckUncached(period);
    liveCheckCache.set(key, { at: clock.now().getTime(), value });
    return value;
  }

  async function currentCheckUncached(period: ReturnType<typeof periodAt>) {
    const checkedAt = clock.now().toISOString();
    try {
      const payRun = await inspectCurrentPayRun(liveXero!, config, period);
      const slip = payRun.payRunStatus === "Posted" ? findPaySlip(payRun, config.employeeId) : undefined;
      return { payPeriodStartDate: period.payPeriodStartDate, checkedAt, ok: true, payRunId: payRun.payRunId, payRunStatus: payRun.payRunStatus, ...(slip === undefined ? {} : { totalPayCents: slip.totalPay.cents }), message: `Xero 当前状态：${payRun.payRunStatus}` } as const;
    } catch (error) {
      const reason = error instanceof PayrollStopError ? error.reason : "POST_NOT_CONFIRMED";
      return { payPeriodStartDate: period.payPeriodStartDate, checkedAt, ok: false, reason, message: error instanceof Error ? error.message : String(error) } as const;
    }
  }

  server.listen(config.port, "0.0.0.0", () => {
    log(`Web 启动，监听 :${config.port}，模式 ${config.mode}，时区 ${config.timezone}`);
  });
}

function buildWarnings(mode: "mock" | "demo" | "readonly" | "live", missing: readonly string[], anchor: string): readonly string[] {
  // 正式运行不再展示“已连接正式公司/SMTP 未配置”这类常驻提示（提醒已改用 Telegram）。
  if (mode === "live") return [];
  const warnings = mode === "mock"
    ? ["尚未接入真实 Xero：当前 XERO_MODE=mock，所有调用都走离线夹具。", `PAY_PERIOD_ANCHOR_DATE=${anchor} 是占位值，需要按真实 payroll calendar 确认。`]
    : mode === "demo"
      ? ["当前连接 Xero Demo Company；请在 Xero 中再次核对组织、员工、工资日历和 filing history。"]
      : ["当前为正式公司只读阶段；不会创建或修改 Pay Run。"];
  if (missing.length > 0) {
    warnings.push(`以下配置仍为空：${missing.join(", ")}`);
  }
  return warnings;
}

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = chunk as Buffer;
    size += buffer.length;
    if (size > MAX_BODY_BYTES) throw new Error("请求体过大");
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function sendJson(response: ServerResponse, status: number, payload: unknown): void {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(payload));
}

function log(message: string): void {
  console.log(`[web ${formatZoned(new Date())}] ${message}`);
}

await main();
