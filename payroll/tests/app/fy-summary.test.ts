import { test } from "node:test";
import assert from "node:assert/strict";
import { FySummaryService, classifyDeduction, fyStartOf } from "../../src/app/fy-summary.ts";
import type { PayRun } from "../../src/domain/payrun.ts";

test("新西兰财年按4月1日起算", () => {
  assert.equal(fyStartOf("2026-11-10"), "2026-04-01");
  assert.equal(fyStartOf("2027-03-31"), "2026-04-01");
  assert.equal(fyStartOf("2027-04-01"), "2027-04-01");
});

test("扣款分类：税、KiwiSaver、其他", () => {
  assert.equal(classifyDeduction("Employee tax (type 11)"), "tax");
  assert.equal(classifyDeduction("Kiwisaver"), "kiwisaver");
  assert.equal(classifyDeduction("Statutory deduction"), "other");
});

function run(id: string, paymentDate: string, status: "Draft" | "Posted", total: number): PayRun {
  return {
    payRunId: id, payrollCalendarId: "CAL", payRunStatus: status, payPeriodStartDate: paymentDate, payPeriodEndDate: paymentDate, paymentDate,
    paySlips: [{ paySlipId: "S", employeeId: "E", totalPay: { cents: total }, earningsLines: [{ earningsType: "x", amount: { cents: 100_000 }, isTaxableEarnings: true }],
      deductions: [{ name: "Employee tax (type 11)", amount: { cents: 20_000 } }, { name: "Kiwisaver", amount: { cents: 3_000 } }, { name: "Statutory deduction", amount: { cents: 1_000 } }] }],
  };
}

async function settle(service: FySummaryService, today: string, now: Date, refresh = false) {
  for (let i = 0; i < 200; i += 1) {
    const result = await service.get(today, now, refresh && i === 0);
    if (result.ready) return result.summary;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("汇总未在预期时间内完成");
}

test("只统计本财年已 Posted 的周期，按付款月汇总，明细只读一次，限流后重试", async () => {
  const runs = [run("a", "2026-03-25", "Posted", 76_000), run("b", "2026-04-08", "Posted", 76_000), run("c", "2026-04-15", "Posted", 76_000), run("d", "2026-05-06", "Draft", 76_000), run("e", "2026-05-13", "Posted", 76_000)];
  let detailCalls = 0;
  let failedOnce = false;
  const service = new FySummaryService({ payrollCalendarId: "CAL", employeeId: "E", spacingMs: 0, retryMs: 0, xero: {
    listPayRunsForCalendar: async () => runs,
    getPayRun: async (id) => {
      if (id === "c" && !failedOnce) { failedOnce = true; throw new Error("429"); }
      detailCalls += 1;
      return runs.find((item) => item.payRunId === id) ?? null;
    },
  } });
  const now = new Date("2026-05-20T00:00:00Z");
  const first = await settle(service, "2026-05-20", now);
  assert.equal(first.runs, 3);
  assert.equal(first.totals.grossCents, 300_000);
  assert.equal(first.totals.taxCents, 60_000);
  assert.equal(first.totals.netCents, 228_000);
  assert.equal(first.unreconciledCents, 0);
  assert.deepEqual(first.months.map((m) => [m.month, m.runs]), [["2026-04", 2], ["2026-05", 1]]);
  await settle(service, "2026-05-20", now, true);
  assert.equal(detailCalls, 3, "已 Posted 周期的明细只向 Xero 读取一次");
});

test("过去财年单独统计并落盘，暂停时只读已保存的各财年", async () => {
  const { mkdtemp } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = await mkdtemp(join(tmpdir(), "fy-"));
  const runs = [run("a", "2026-01-28", "Posted", 76_000), run("b", "2026-03-25", "Posted", 76_000), run("c", "2026-04-08", "Posted", 76_000)];
  let calls = 0;
  const xero = { listPayRunsForCalendar: async () => { calls += 1; return runs; }, getPayRun: async (id: string) => { calls += 1; return runs.find((item) => item.payRunId === id) ?? null; } };
  const live = new FySummaryService({ payrollCalendarId: "CAL", employeeId: "E", summaryDir: dir, spacingMs: 0, retryMs: 0, xero });
  const past = await live.computeFy("2025-04-01", "2026-03-31", new Date("2026-11-10T00:00:00Z"));
  assert.equal(past.runs, 2);
  assert.equal(past.fyLabel, "2025/26");
  await live.computeFy("2026-04-01", "2026-11-10", new Date("2026-11-10T00:00:00Z"));
  const before = calls;
  const paused = new FySummaryService({ payrollCalendarId: "CAL", employeeId: "E", summaryDir: dir, paused: true, xero });
  assert.deepEqual((await paused.savedAll()).map((item) => [item.fyLabel, item.runs]), [["2026/27", 1], ["2025/26", 2]]);
  await assert.rejects(() => paused.get("2026-11-10", new Date()), /已暂停/);
  assert.equal(calls, before, "暂停时不访问 Xero");
});
