import { test } from "node:test";
import assert from "node:assert/strict";
import { MockXeroPayroll } from "../../src/adapters/mock-xero.ts";
import { ReadOnlySyncService } from "../../src/app/read-only-sync.ts";
import { money } from "../../src/domain/money.ts";
import { makePayRun, makePaySlip, TEST_BONUS_TYPE, TEST_CALENDAR, TEST_EMPLOYEE } from "../helpers.ts";

const CURRENT_WEEK = {
  payPeriodStartDate: "2026-09-28",
  payPeriodEndDate: "2026-10-04",
  paymentDate: "2026-09-30",
} as const;

function posted(input: { id: string; paymentDate: string; bonus?: number; totalPay: number }) {
  return makePayRun({
    payRunId: input.id,
    payRunStatus: "Posted",
    paymentDate: input.paymentDate,
    payPeriodStartDate: input.paymentDate,
    payPeriodEndDate: input.paymentDate,
    paySlips: [makePaySlip({
      totalPay: money(input.totalPay),
      earningsLines: [
        { earningsType: "salary", amount: money(72_000), isTaxableEarnings: true },
        ...(input.bonus === undefined ? [] : [{ earningsType: TEST_BONUS_TYPE, amount: money(input.bonus), isTaxableEarnings: true }]),
      ],
    })],
  });
}

test("只读同步现有 Draft，以最近无 Bonus 的 Posted payslip 为基准计算税后增量", async () => {
  const xero = new MockXeroPayroll({
    payrollCalendarId: TEST_CALENDAR,
    employeeId: TEST_EMPLOYEE,
    bonusEarningsType: TEST_BONUS_TYPE,
    payRuns: [
      posted({ id: "BASE-OLD", paymentDate: "2026-09-02", totalPay: 58_720 }),
      posted({ id: "WITH-BONUS", paymentDate: "2026-09-09", bonus: 50_000, totalPay: 94_956 }),
      posted({ id: "BASE-LATEST", paymentDate: "2026-09-16", totalPay: 58_720 }),
      makePayRun({
        payRunId: "CURRENT",
        payPeriodStartDate: "2026-09-28",
        payPeriodEndDate: "2026-10-04",
        paymentDate: "2026-09-30",
        paySlips: [makePaySlip({
          totalPay: money(94_956),
          earningsLines: [
            { earningsType: "salary", amount: money(72_000), isTaxableEarnings: true },
            { earningsType: TEST_BONUS_TYPE, amount: money(50_000), isTaxableEarnings: true },
          ],
        })],
      }),
    ],
  });

  const result = await new ReadOnlySyncService({
    xero,
    payrollCalendarId: TEST_CALENDAR,
    employeeId: TEST_EMPLOYEE,
    bonusEarningsType: TEST_BONUS_TYPE,
  }).sync(CURRENT_WEEK);

  assert.equal(result.payRunId, "CURRENT");
  assert.equal(result.status, "Draft");
  assert.equal(result.bonusGross.cents, 50_000);
  assert.equal(result.baseNetPay.cents, 58_720);
  assert.equal(result.bonusNetDelta.cents, 36_236);
  assert.equal(result.transferTotal.cents, 94_956);
  assert.deepEqual(xero.requests().map((request) => request.operation).filter((operation) => operation.includes("create") || operation.includes("upsert")), []);
});

test("没有任何 Pay Run 时只读同步停止，不创建 Pay Run", async () => {
  const xero = new MockXeroPayroll({
    payrollCalendarId: TEST_CALENDAR,
    employeeId: TEST_EMPLOYEE,
    bonusEarningsType: TEST_BONUS_TYPE,
    payRuns: [],
  });
  const service = new ReadOnlySyncService({ xero, payrollCalendarId: TEST_CALENDAR, employeeId: TEST_EMPLOYEE, bonusEarningsType: TEST_BONUS_TYPE });

  await assert.rejects(service.sync(CURRENT_WEEK), /本周.*尚无 Pay Run/);
  assert.equal(xero.payRunCount(), 0);
  assert.deepEqual(xero.requests().map((request) => request.operation).filter((operation) => operation.includes("create") || operation.includes("upsert")), []);
});

test("Draft 手动 Post 后读取最新 Posted，并继续显示 Bonus 税后结果", async () => {
  const xero = new MockXeroPayroll({
    payrollCalendarId: TEST_CALENDAR,
    employeeId: TEST_EMPLOYEE,
    bonusEarningsType: TEST_BONUS_TYPE,
    payRuns: [
      posted({ id: "BASE", paymentDate: "2026-09-16", totalPay: 58_720 }),
      makePayRun({
        payRunId: "POSTED-CURRENT",
        payRunStatus: "Posted",
        ...CURRENT_WEEK,
        paySlips: [makePaySlip({
          totalPay: money(94_956),
          earningsLines: [
            { earningsType: "salary", amount: money(72_000), isTaxableEarnings: true },
            { earningsType: TEST_BONUS_TYPE, amount: money(50_000), isTaxableEarnings: true },
          ],
        })],
      }),
    ],
  });

  const result = await new ReadOnlySyncService({
    xero,
    payrollCalendarId: TEST_CALENDAR,
    employeeId: TEST_EMPLOYEE,
    bonusEarningsType: TEST_BONUS_TYPE,
  }).sync(CURRENT_WEEK);

  assert.equal(result.payRunId, "POSTED-CURRENT");
  assert.equal(result.status, "Posted");
  assert.equal(result.bonusGross.cents, 50_000);
  assert.equal(result.bonusNetDelta.cents, 36_236);
  assert.equal(result.transferTotal.cents, 94_956);
});

test("找不到无 Bonus 的历史基准时拒绝猜测税后 Bonus", async () => {
  const xero = new MockXeroPayroll({
    payrollCalendarId: TEST_CALENDAR,
    employeeId: TEST_EMPLOYEE,
    bonusEarningsType: TEST_BONUS_TYPE,
    payRuns: [
      posted({ id: "OLD", paymentDate: "2026-09-16", bonus: 50_000, totalPay: 94_956 }),
      makePayRun({ payRunId: "CURRENT", ...CURRENT_WEEK, paySlips: [makePaySlip({ totalPay: money(94_956), earningsLines: [{ earningsType: TEST_BONUS_TYPE, amount: money(50_000), isTaxableEarnings: true }] })] }),
    ],
  });
  const service = new ReadOnlySyncService({ xero, payrollCalendarId: TEST_CALENDAR, employeeId: TEST_EMPLOYEE, bonusEarningsType: TEST_BONUS_TYPE });

  await assert.rejects(service.sync(CURRENT_WEEK), /无 Bonus.*基准/);
});

test("本周尚无 Pay Run 时不允许用上周 Posted 代替", async () => {
  const xero = new MockXeroPayroll({
    payrollCalendarId: TEST_CALENDAR,
    employeeId: TEST_EMPLOYEE,
    bonusEarningsType: TEST_BONUS_TYPE,
    payRuns: [
      posted({ id: "BASE", paymentDate: "2026-09-16", totalPay: 58_720 }),
      posted({ id: "LAST-WEEK", paymentDate: "2026-09-23", bonus: 50_000, totalPay: 94_956 }),
    ],
  });
  const service = new ReadOnlySyncService({ xero, payrollCalendarId: TEST_CALENDAR, employeeId: TEST_EMPLOYEE, bonusEarningsType: TEST_BONUS_TYPE });

  await assert.rejects(service.sync(CURRENT_WEEK), /本周.*2026-09-30.*尚无 Pay Run/);
});
