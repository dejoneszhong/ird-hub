import { PayrollStopError } from "./errors.ts";
import type { IsoDate } from "./money.ts";
import { findPaySlip } from "./payrun.ts";
import type { PayRun } from "./payrun.ts";

export interface PayPeriod {
  readonly payPeriodStartDate: IsoDate;
  readonly payPeriodEndDate: IsoDate;
  readonly paymentDate: IsoDate;
}

export interface PayRunSelectionInput {
  readonly candidates: readonly PayRun[];
  readonly payrollCalendarId: string;
  readonly period: PayPeriod;
  readonly employeeId: string;
}

export type PayRunReferenceSelectionInput = Omit<PayRunSelectionInput, "employeeId">;

/**
 * Xero 是唯一事实来源。候选必须是唯一一条、calendar 与周期匹配、且包含目标员工的 payslip。
 * 本函数不限定 payRunStatus：人工在 Xero 过账后，复核必须能发现 Posted。
 * 任何不满足的情况都抛 PayrollStopError，绝不自动挑选或自动补建。
 */
export function selectUniquePayRun(input: PayRunSelectionInput): PayRun {
  const { employeeId } = input;
  const candidate = selectUniquePayRunReference(input);

  const slip = findPaySlip(candidate, employeeId);
  if (slip === undefined) {
    throw new PayrollStopError(
      "EMPLOYEE_MISMATCH",
      `pay run ${candidate.payRunId} 中找不到员工 ${employeeId} 的 payslip`,
      {
        payRunId: candidate.payRunId,
        employeeId,
        actualEmployeeIds: candidate.paySlips.map((item) => item.employeeId),
      },
    );
  }

  return candidate;
}

/** 列表摘要只负责唯一定位；员工必须在 GET PayRun 完整明细后再校验。 */
export function selectUniquePayRunReference(input: PayRunReferenceSelectionInput): PayRun {
  const { candidates, payrollCalendarId, period } = input;

  const forCalendar = candidates.filter((run) => run.payrollCalendarId === payrollCalendarId);
  if (forCalendar.length === 0) {
    throw new PayrollStopError(
      "DRAFT_MISSING",
      `Xero 中找不到 payroll calendar ${payrollCalendarId} 的任何 pay run`,
      { payrollCalendarId, period },
    );
  }

  const forPeriod = forCalendar.filter(
    (run) =>
      run.payPeriodStartDate === period.payPeriodStartDate &&
      run.payPeriodEndDate === period.payPeriodEndDate,
  );
  if (forPeriod.length === 0) {
    throw new PayrollStopError(
      "PERIOD_MISMATCH",
      `Xero 中没有与 ${period.payPeriodStartDate}~${period.payPeriodEndDate} 匹配的 pay run`,
      {
        payrollCalendarId,
        expectedPeriod: period,
        availablePeriods: forCalendar.map((run) => ({
          payRunId: run.payRunId,
          payPeriodStartDate: run.payPeriodStartDate,
          payPeriodEndDate: run.payPeriodEndDate,
        })),
      },
    );
  }

  if (forPeriod.length > 1) {
    throw new PayrollStopError(
      "DRAFT_AMBIGUOUS",
      `同一工资周期在 Xero 中存在 ${forPeriod.length} 个 pay run，无法确定唯一候选`,
      { payrollCalendarId, period, payRunIds: forPeriod.map((run) => run.payRunId) },
    );
  }

  const candidate = forPeriod[0];
  if (candidate === undefined) {
    throw new PayrollStopError("DRAFT_MISSING", "候选 pay run 解析异常", { payrollCalendarId, period });
  }

  return candidate;
}

/**
 * Draft 写入路径专用：在「唯一候选」之上进一步要求状态是 Draft。
 * 已 Posted 的 pay run 绝不允许再被本工具修改。
 */
export function selectUniqueDraft(input: PayRunSelectionInput): PayRun {
  const candidate = selectUniquePayRun(input);
  if (candidate.payRunStatus !== "Draft") {
    throw new PayrollStopError(
      "PAY_RUN_ALREADY_POSTED",
      `pay run ${candidate.payRunId} 当前状态为 ${candidate.payRunStatus}，本工具不再修改`,
      { payRunId: candidate.payRunId, payRunStatus: candidate.payRunStatus },
    );
  }
  return candidate;
}
