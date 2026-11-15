import { test } from "node:test";
import assert from "node:assert/strict";
import { FixedClock } from "../../src/adapters/clock.ts";
import { MemoryStore } from "../../src/adapters/memory-store.ts";
import { MemoryPeriodLock } from "../../src/adapters/memory-period-lock.ts";
import { MockXeroPayroll } from "../../src/adapters/mock-xero.ts";
import { DraftService } from "../../src/app/draft-service.ts";
import { emptyDraftState } from "../../src/app/state.ts";
import type { DraftState } from "../../src/app/state.ts";
import { InvalidAmountError, PayrollStopError } from "../../src/domain/errors.ts";
import { parseMoney } from "../../src/domain/money.ts";
import type { PayRun } from "../../src/domain/payrun.ts";
import type { CreateDraftPayRunInput, ListPayRunsQuery, UpsertBonusEarningInput, XeroPayrollPort } from "../../src/ports/xero.ts";
import {
  makePayRun,
  testConfig,
  weekPeriod,
  TEST_BONUS_TYPE,
  TEST_CALENDAR,
  TEST_EMPLOYEE,
  WEDNESDAY_AFTERNOON,
} from "../helpers.ts";

function setup(seedPayRuns: readonly PayRun[] = []) {
  const config = testConfig();
  const clock = new FixedClock(WEDNESDAY_AFTERNOON);
  const store = new MemoryStore({ role: "test", writable: ["draft", "post"] });
  const xero = new MockXeroPayroll({
    payrollCalendarId: TEST_CALENDAR,
    employeeId: TEST_EMPLOYEE,
    bonusEarningsType: TEST_BONUS_TYPE,
    payRuns: seedPayRuns,
  });
  const service = new DraftService({ xero, store, clock, config, periodLock: new MemoryPeriodLock() });
  return { clock, store, xero, service, period: weekPeriod(config) };
}

class OneStaleReadXero implements XeroPayrollPort {
  readonly inner: MockXeroPayroll;
  #stale: PayRun | null = null;
  #serveStale = false;
  constructor(inner: MockXeroPayroll) { this.inner = inner; }
  listPayRunsForCalendar(payrollCalendarId: string) { return this.inner.listPayRunsForCalendar(payrollCalendarId); }
  listPayRuns(query: ListPayRunsQuery) { return this.inner.listPayRuns(query); }
  createDraftPayRun(input: CreateDraftPayRunInput) { return this.inner.createDraftPayRun(input); }
  async upsertDraftBonusEarning(input: UpsertBonusEarningInput) {
    this.#stale = await this.inner.getPayRun(input.payRunId);
    await this.inner.upsertDraftBonusEarning(input);
    this.#serveStale = true;
  }
  async getPayRun(payRunId: string) {
    if (this.#serveStale) { this.#serveStale = false; return this.#stale; }
    return this.inner.getPayRun(payRunId);
  }
}

test("首次提交在 Xero 创建 Draft，并算出 Bonus 税后增加额与人工转账总额", async () => {
  const { service, xero, store, period } = setup();
  const submission = await service.submitBonus({ period, bonusGross: parseMoney("1000.00") });

  assert.equal(submission.createdPayRun, true);
  assert.equal(submission.unchanged, false);
  assert.equal(xero.payRunCount(), 1);
  assert.equal(submission.calculation.bonusGross.cents, 100_000);
  assert.equal(submission.calculation.bonusNetDelta.cents, 67_000);
  assert.equal(submission.calculation.transferTotal.cents, 267_000);
  assert.equal(submission.automaticBankTransfer.cents, 200_000);
  assert.equal(submission.manualTransferAmount.cents, 67_000);

  const state = store.peek<DraftState>("draft") ?? emptyDraftState();
  assert.equal(state.snapshots.length, 1);
  assert.equal(state.snapshots[0]?.payRunId, submission.payRunId);
  assert.equal(state.snapshots[0]?.totalPayBeforeCents, 200_000);
  assert.equal(state.audit.map((entry) => entry.event).join(","), "draft-created");
});

test("二次提交只更新同一个 Draft，不新建 pay run", async () => {
  const { service, xero, period } = setup();
  const first = await service.submitBonus({ period, bonusGross: parseMoney("1000.00") });
  const second = await service.submitBonus({ period, bonusGross: parseMoney("500.00") });

  assert.equal(second.createdPayRun, false);
  assert.equal(second.payRunId, first.payRunId);
  assert.equal(xero.payRunCount(), 1);
  // 基础净额仍是 2000.00，新 Bonus 500.00 预扣 165.00 后净增 335.00。
  assert.equal(second.calculation.totalPayBefore.cents, 200_000);
  assert.equal(second.calculation.bonusNetDelta.cents, 33_500);
  assert.equal(second.calculation.transferTotal.cents, 233_500);
});

test("把已有 Bonus 清零时等待净额回落到基础工资", async () => {
  const { service, xero, period } = setup();
  await service.submitBonus({ period, bonusGross: parseMoney("100.00") });
  const cleared = await service.submitBonus({ period, bonusGross: parseMoney("0.00") });
  assert.equal(xero.payRunCount(), 1);
  assert.equal(cleared.calculation.bonusGross.cents, 0);
  assert.equal(cleared.calculation.bonusNetDelta.cents, 0);
  assert.equal(cleared.calculation.transferTotal.cents, 200_000);
  assert.equal(cleared.manualTransferAmount.cents, 0);
});

test("重复提交同一金额不会叠加，也不改变 Xero 净额", async () => {
  const { service, xero, period } = setup();
  const first = await service.submitBonus({ period, bonusGross: parseMoney("1000.00") });
  const repeated = await service.submitBonus({ period, bonusGross: parseMoney("1000.00") });

  assert.equal(xero.payRunCount(), 1);
  assert.equal(repeated.calculation.transferTotal.cents, first.calculation.transferTotal.cents);
  assert.equal(repeated.calculation.bonusNetDelta.cents, 67_000);
  assert.equal(repeated.unchanged, true);
});

test("Xero 中的 Bonus 或净额被外部修改后拒绝套用旧快照", async () => {
  const { service, xero, period } = setup();
  await service.submitBonus({ period, bonusGross: parseMoney("1000.00") });
  xero.replacePayRun(
    makePayRun({ payRunId: "MOCK-PAYRUN-0001", paySlips: [{
      paySlipId: "MOCK-PAYRUN-0001-SLIP-1", employeeId: TEST_EMPLOYEE,
      totalPay: parseMoney("2800.00"), deductions: [],
      earningsLines: [{ earningsType: TEST_BONUS_TYPE, amount: parseMoney("900.00"), isTaxableEarnings: true }],
    }] }),
  );

  await assert.rejects(
    () => service.submitBonus({ period, bonusGross: parseMoney("500.00") }),
    (error: unknown) => error instanceof PayrollStopError && error.reason === "POST_NOT_CONFIRMED",
  );
});

test("每次写入之后都必须重新 GET 读回", async () => {
  const { service, xero, period } = setup();
  await service.submitBonus({ period, bonusGross: parseMoney("1000.00") });

  const operations = xero.requests().map((request) => request.operation);
  const lastWrite = operations.lastIndexOf("upsertDraftBonusEarning");
  assert.ok(lastWrite >= 0, "应有一次 Bonus 写入");
  assert.ok(
    operations.slice(lastWrite + 1).includes("getPayRun"),
    "写入之后必须重新读取 Xero 状态",
  );
  assert.equal(operations.filter((operation) => operation === "createDraftPayRun").length, 1);
});

test("Xero 重算短暂延迟时会退避并再次读回", async () => {
  const config = testConfig();
  const clock = new FixedClock(WEDNESDAY_AFTERNOON);
  const store = new MemoryStore({ role: "test", writable: ["draft", "post"] });
  const inner = new MockXeroPayroll({ payrollCalendarId: TEST_CALENDAR, employeeId: TEST_EMPLOYEE, bonusEarningsType: TEST_BONUS_TYPE });
  const service = new DraftService({ xero: new OneStaleReadXero(inner), store, clock, config, periodLock: new MemoryPeriodLock() });
  const result = await service.submitBonus({ period: weekPeriod(config), bonusGross: parseMoney("100.00") });
  assert.equal(result.calculation.bonusNetDelta.cents, 6_700);
  assert.deepEqual(clock.sleeps(), [250, 500]);
});

test("Xero 已有 Bonus 但本地无匹配快照时拒绝更新", async () => {
  const { service, period } = setup([makePayRun({ payRunId: "PR-1", paySlips: [{
    paySlipId: "SLIP-1", employeeId: TEST_EMPLOYEE, totalPay: parseMoney("2067.00"), deductions: [],
    earningsLines: [{ earningsType: TEST_BONUS_TYPE, amount: parseMoney("100.00"), isTaxableEarnings: true }],
  }] })]);
  await assert.rejects(
    () => service.submitBonus({ period, bonusGross: parseMoney("200.00") }),
    (error: unknown) => error instanceof PayrollStopError && error.reason === "LOCAL_STATE_MISMATCH",
  );
});

test("Xero 里已是 Posted 时停机，不再修改", async () => {
  const { service, period } = setup([
    makePayRun({ payRunId: "PR-POSTED", payRunStatus: "Posted" }),
  ]);
  await assert.rejects(
    () => service.submitBonus({ period, bonusGross: parseMoney("100.00") }),
    (error: unknown) =>
      error instanceof PayrollStopError && error.reason === "PAY_RUN_ALREADY_POSTED",
  );
});

test("同一周期出现两个候选 Draft 时停机", async () => {
  const { service, period } = setup([
    makePayRun({ payRunId: "PR-1" }),
    makePayRun({ payRunId: "PR-2" }),
  ]);
  await assert.rejects(
    () => service.submitBonus({ period, bonusGross: parseMoney("100.00") }),
    (error: unknown) => error instanceof PayrollStopError && error.reason === "DRAFT_AMBIGUOUS",
  );
});

test("pay run 中没有目标员工时停机", async () => {
  const { service, period } = setup([
    makePayRun({
      payRunId: "PR-1",
      paySlips: [
        {
          paySlipId: "SLIP-9",
          employeeId: "OTHER-EMP",
          totalPay: { cents: 100 },
          earningsLines: [],
          deductions: [],
        },
      ],
    }),
  ]);
  await assert.rejects(
    () => service.submitBonus({ period, bonusGross: parseMoney("100.00") }),
    (error: unknown) => error instanceof PayrollStopError && error.reason === "EMPLOYEE_MISMATCH",
  );
});

test("三位小数的 Bonus 在解析阶段就被拒绝，不会产生任何 Xero 调用", () => {
  const { xero } = setup();
  assert.throws(() => parseMoney("1.005"), InvalidAmountError);
  assert.equal(xero.requests().length, 0);
});
