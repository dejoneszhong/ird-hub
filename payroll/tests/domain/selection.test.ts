import { test } from "node:test";
import assert from "node:assert/strict";
import { PayrollStopError } from "../../src/domain/errors.ts";
import { selectUniqueDraft, selectUniquePayRun } from "../../src/domain/selection.ts";
import { makePayRun, weekPeriod, TEST_CALENDAR, TEST_EMPLOYEE } from "../helpers.ts";

const period = weekPeriod();

function select(candidates: Parameters<typeof selectUniqueDraft>[0]["candidates"]) {
  return selectUniqueDraft({
    candidates,
    payrollCalendarId: TEST_CALENDAR,
    period,
    employeeId: TEST_EMPLOYEE,
  });
}

function selectAnyStatus(candidates: Parameters<typeof selectUniquePayRun>[0]["candidates"]) {
  return selectUniquePayRun({
    candidates,
    payrollCalendarId: TEST_CALENDAR,
    period,
    employeeId: TEST_EMPLOYEE,
  });
}

test("唯一 Draft 通过", () => {
  const run = select([makePayRun({ payRunId: "PR-1" })]);
  assert.equal(run.payRunId, "PR-1");
});

test("完全没有 pay run 时报告 DRAFT_MISSING", () => {
  assert.throws(
    () => select([]),
    (error: unknown) => error instanceof PayrollStopError && error.reason === "DRAFT_MISSING",
  );
});

test("周期不匹配时报告 PERIOD_MISMATCH 并列出可用周期", () => {
  assert.throws(
    () =>
      select([
        makePayRun({ payRunId: "PR-X", payPeriodStartDate: "2026-09-10", payPeriodEndDate: "2026-09-16" }),
      ]),
    (error: unknown) =>
      error instanceof PayrollStopError &&
      error.reason === "PERIOD_MISMATCH" &&
      Array.isArray(error.details.availablePeriods),
  );
});

test("同一周期多个 pay run 时报告 DRAFT_AMBIGUOUS", () => {
  assert.throws(
    () => select([makePayRun({ payRunId: "PR-1" }), makePayRun({ payRunId: "PR-2" })]),
    (error: unknown) =>
      error instanceof PayrollStopError &&
      error.reason === "DRAFT_AMBIGUOUS" &&
      JSON.stringify(error.details.payRunIds) === JSON.stringify(["PR-1", "PR-2"]),
  );
});

test("已是 Posted 时报告 PAY_RUN_ALREADY_POSTED", () => {
  assert.throws(
    () => select([makePayRun({ payRunId: "PR-1", payRunStatus: "Posted" })]),
    (error: unknown) => error instanceof PayrollStopError && error.reason === "PAY_RUN_ALREADY_POSTED",
  );
});

test("pay run 中没有目标员工时报告 EMPLOYEE_MISMATCH", () => {
  assert.throws(
    () =>
      select([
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
      ]),
    (error: unknown) => error instanceof PayrollStopError && error.reason === "EMPLOYEE_MISMATCH",
  );
});

test("复核选择允许唯一 Posted pay run（人工过账后必须能被发现）", () => {
  const run = selectAnyStatus([makePayRun({ payRunId: "PR-POSTED", payRunStatus: "Posted" })]);
  assert.equal(run.payRunId, "PR-POSTED");
  assert.equal(run.payRunStatus, "Posted");
});

test("复核选择同样允许唯一 Draft pay run", () => {
  assert.equal(selectAnyStatus([makePayRun({ payRunId: "PR-DRAFT" })]).payRunId, "PR-DRAFT");
});

test("复核选择在无可选周期时报告 DRAFT_MISSING，绝不返回空结果", () => {
  assert.throws(
    () => selectAnyStatus([]),
    (error: unknown) => error instanceof PayrollStopError && error.reason === "DRAFT_MISSING",
  );
});

test("复核选择在同一周期多个 pay run 时报告 DRAFT_AMBIGUOUS", () => {
  assert.throws(
    () => selectAnyStatus([makePayRun({ payRunId: "PR-1" }), makePayRun({ payRunId: "PR-2" })]),
    (error: unknown) => error instanceof PayrollStopError && error.reason === "DRAFT_AMBIGUOUS",
  );
});

test("复核选择在员工缺失时报告 EMPLOYEE_MISMATCH", () => {
  assert.throws(
    () =>
      selectAnyStatus([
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
      ]),
    (error: unknown) => error instanceof PayrollStopError && error.reason === "EMPLOYEE_MISMATCH",
  );
});
