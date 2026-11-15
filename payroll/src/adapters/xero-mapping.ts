import { roundToCents } from "../domain/money.ts";
import type { IsoDate, Money } from "../domain/money.ts";
import type { DeductionLine, EarningsLine, PayRun, PayRunStatus, PaySlip } from "../domain/payrun.ts";

/**
 * Xero Payroll NZ 返回的 JSON（只声明本工具使用的字段）。
 * 这些类型故意宽松：Xero 的响应字段大多是可选的，且措辞随时间变化。
 */
export interface XeroEarningsLineJson {
  earningsLineID?: string;
  earningsRateID?: string;
  displayName?: string;
  amount?: number;
  fixedAmount?: number | null;
  ratePerUnit?: number | null;
  numberOfUnits?: number | null;
  isLinkedToTimesheet?: boolean | null;
  isSystemGenerated?: boolean | null;
}

export interface XeroDeductionLineJson {
  deductionTypeID?: string;
  displayName?: string;
  amount?: number;
}

export interface XeroTaxLineJson {
  taxLineID?: string;
  description?: string | null;
  amount?: number;
  globalTaxTypeID?: number;
}

export interface XeroPaySlipJson {
  paySlipID?: string;
  employeeID?: string;
  payRunID?: string;
  totalPay?: number;
  earningsLines?: XeroEarningsLineJson[];
  leaveEarningsLines?: XeroEarningsLineJson[];
  timesheetEarningsLines?: XeroEarningsLineJson[];
  deductionLines?: XeroDeductionLineJson[];
  employeeTaxLines?: XeroTaxLineJson[];
  employerTaxLines?: XeroTaxLineJson[];
  superannuationLines?: Array<{ displayName?: string; amount?: number }>;
  statutoryDeductionLines?: Array<{ statutoryDeductionTypeID?: string; amount?: number }>;
  reimbursementLines?: Array<{ reimbursementTypeID?: string; amount?: number }>;
  leaveAccrualLines?: Array<{ leaveTypeID?: string; numberOfUnits?: number }>;
  taxSettings?: Record<string, unknown>;
  grossEarningsHistory?: Record<string, unknown>;
}

export interface XeroPayRunJson {
  payRunID?: string;
  payrollCalendarID?: string;
  periodStartDate?: string;
  periodEndDate?: string;
  paymentDate?: string;
  payRunStatus?: string;
  postedDateTime?: string;
  paySlips?: XeroPaySlipJson[];
}

/** `2017-05-05T00:00:00` → `2017-05-05`。Xero 的日期字段带时间，直接截断即可。 */
export function toIsoDate(value: string | undefined): IsoDate {
  if (typeof value !== "string" || value.length < 10) {
    throw new Error(`Xero 返回了无法解析的日期：${JSON.stringify(value)}`);
  }
  return value.slice(0, 10);
}

/** Xero 用 JSON number 表示金额（如 266.72），必须走十进制舍入避免浮点误差。 */
export function moneyFromXeroNumber(value: number | undefined): Money {
  if (typeof value !== "number" || !Number.isFinite(value)) return roundToCents(0);
  return roundToCents(value);
}

/**
 * 领域里的 earningsType 优先用 EarningsRateID（稳定标识），
 * 没有时退回 displayName，便于界面展示。
 */
function earningsTypeOf(line: XeroEarningsLineJson): string {
  return line.earningsRateID ?? line.displayName ?? line.earningsLineID ?? "unknown";
}

function toEarningsLine(line: XeroEarningsLineJson): EarningsLine {
  const rawAmount = line.amount ?? line.fixedAmount ?? undefined;
  if (typeof rawAmount !== "number" || !Number.isFinite(rawAmount)) throw new Error("Xero earnings line 缺少有效金额");
  return {
    earningsType: earningsTypeOf(line),
    amount: moneyFromXeroNumber(rawAmount),
    // earningsLines / leaveEarningsLines / timesheetEarningsLines 都是应税收入；
    // 具体税目由 Xero 的 earnings rate 定义决定，工具只做展示与匹配。
    isTaxableEarnings: true,
  };
}

function toDeductionLines(paySlip: XeroPaySlipJson): DeductionLine[] {
  const lines: DeductionLine[] = [];
  for (const line of paySlip.employeeTaxLines ?? []) {
    lines.push({
      name: line.description ?? `Employee tax (type ${line.globalTaxTypeID ?? "?"})`,
      amount: moneyFromXeroNumber(line.amount),
    });
  }
  for (const line of paySlip.deductionLines ?? []) {
    lines.push({
      name: line.displayName ?? "Deduction",
      amount: moneyFromXeroNumber(line.amount),
    });
  }
  for (const line of paySlip.superannuationLines ?? []) {
    lines.push({
      name: line.displayName ?? "Superannuation",
      amount: moneyFromXeroNumber(line.amount),
    });
  }
  for (const line of paySlip.statutoryDeductionLines ?? []) {
    lines.push({
      name: "Statutory deduction",
      amount: moneyFromXeroNumber(line.amount),
    });
  }
  return lines;
}

export function toDomainPaySlip(paySlip: XeroPaySlipJson): PaySlip {
  if (typeof paySlip.paySlipID !== "string" || typeof paySlip.employeeID !== "string") {
    throw new Error("Xero payslip 缺少 paySlipID 或 employeeID");
  }
  if (typeof paySlip.totalPay !== "number" || !Number.isFinite(paySlip.totalPay)) {
    throw new Error("Xero payslip 缺少有效 totalPay");
  }
  const earningsLines = [
    ...(paySlip.earningsLines ?? []),
    ...(paySlip.leaveEarningsLines ?? []),
    ...(paySlip.timesheetEarningsLines ?? []),
  ].map(toEarningsLine);
  return {
    paySlipId: paySlip.paySlipID,
    employeeId: paySlip.employeeID,
    totalPay: moneyFromXeroNumber(paySlip.totalPay),
    earningsLines,
    deductions: toDeductionLines(paySlip),
  };
}

export function toDomainPayRun(payRun: XeroPayRunJson): PayRun {
  if (typeof payRun.payRunID !== "string") {
    throw new Error("Xero pay run 缺少 payRunID");
  }
  const status = payRunStatusOf(payRun.payRunStatus);
  return {
    payRunId: payRun.payRunID,
    payrollCalendarId: payRun.payrollCalendarID ?? "",
    payRunStatus: status,
    payPeriodStartDate: toIsoDate(payRun.periodStartDate),
    payPeriodEndDate: toIsoDate(payRun.periodEndDate),
    paymentDate: toIsoDate(payRun.paymentDate),
    ...(typeof payRun.postedDateTime === "string" && payRun.postedDateTime.length > 0
      ? { postedAt: payRun.postedDateTime }
      : {}),
    paySlips: (payRun.paySlips ?? []).map(toDomainPaySlip),
  };
}

function payRunStatusOf(value: string | undefined): PayRunStatus {
  if (value === "Draft" || value === "Posted") return value;
  throw new Error(`Xero 返回未知的 payRunStatus：${JSON.stringify(value)}`);
}

export interface XeroPayslipUpdateJson {
  earningsLines: XeroEarningsLineJson[];
  leaveEarningsLines: XeroEarningsLineJson[];
  timesheetEarningsLines: XeroEarningsLineJson[];
  deductionLines: unknown[];
  reimbursementLines: unknown[];
  leaveAccrualLines: unknown[];
  superannuationLines: unknown[];
  employeeTaxLines: unknown[];
  employerTaxLines: unknown[];
  statutoryDeductionLines: unknown[];
  taxSettings?: Record<string, unknown>;
  grossEarningsHistory?: Record<string, unknown>;
}

export function centsToXeroAmount(amount: Money): number {
  return amount.cents / 100;
}

/**
 * 构造 PUT /PaySlips/{PaySlipID} 的请求体。
 *
 * 关键约束（Xero 官方文档明写）：PUT 必须提供该 payslip 关联的**所有**行项目类型与每一行，
 * 否则缺失的行会被删除。所以这里原样回传全部既有行，只替换掉同一个 earnings rate 的 Bonus 行。
 * 这条规则必须由单元测试守住，写错会把员工的其他工资行删掉。
 */
export function buildBonusPayslipUpdate(
  paySlip: XeroPaySlipJson,
  request: { readonly earningsRateId: string; readonly amount: Money },
): XeroPayslipUpdateJson {
  const existingEarnings = paySlip.earningsLines ?? [];
  const others = existingEarnings.filter((line) => line.earningsRateID !== request.earningsRateId);
  const bonusLine: XeroEarningsLineJson = {
    // 不提供 earningsLineID：这是一条本工具新增的行。是否需要 ID 由 Demo Company 验证确认。
    earningsRateID: request.earningsRateId,
    fixedAmount: centsToXeroAmount(request.amount),
    isSystemGenerated: false,
    isLinkedToTimesheet: false,
  };
  return {
    earningsLines: request.amount.cents === 0 ? others : [...others, bonusLine],
    leaveEarningsLines: [...(paySlip.leaveEarningsLines ?? [])],
    timesheetEarningsLines: [...(paySlip.timesheetEarningsLines ?? [])],
    deductionLines: [...(paySlip.deductionLines ?? [])],
    reimbursementLines: [...(paySlip.reimbursementLines ?? [])],
    leaveAccrualLines: [...(paySlip.leaveAccrualLines ?? [])],
    superannuationLines: [...(paySlip.superannuationLines ?? [])],
    employeeTaxLines: [...(paySlip.employeeTaxLines ?? [])],
    // 必须原样回传：PUT 会删除请求体里缺失的行项目。
    employerTaxLines: [...(paySlip.employerTaxLines ?? [])],
    statutoryDeductionLines: [...(paySlip.statutoryDeductionLines ?? [])],
    taxSettings: paySlip.taxSettings,
    grossEarningsHistory: paySlip.grossEarningsHistory,
  };
}
