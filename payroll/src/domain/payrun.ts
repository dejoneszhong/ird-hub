import type { IsoDate, Money } from "./money.ts";

/** Xero Payroll NZ 目前公开的 pay run 状态只有这两个。 */
export type PayRunStatus = "Draft" | "Posted";

export interface EarningsLine {
  readonly earningsType: string;
  readonly amount: Money;
  /** Bonus 必须是应税 earnings / lump-sum extra pay，不能是 reimbursement。 */
  readonly isTaxableEarnings: boolean;
}

export interface DeductionLine {
  /** 例如 PAYE、KiwiSaver、student loan。只做展示，本工具不计算税额。 */
  readonly name: string;
  readonly amount: Money;
}

export interface PaySlip {
  readonly paySlipId: string;
  readonly employeeId: string;
  /** Xero 返回的净额，是本工具唯一认可的人工转账金额来源。 */
  readonly totalPay: Money;
  readonly earningsLines: readonly EarningsLine[];
  readonly deductions: readonly DeductionLine[];
}

export interface PayRun {
  readonly payRunId: string;
  readonly payrollCalendarId: string;
  readonly payRunStatus: PayRunStatus;
  readonly payPeriodStartDate: IsoDate;
  readonly payPeriodEndDate: IsoDate;
  readonly paymentDate: IsoDate;
  readonly postedAt?: string;
  readonly paySlips: readonly PaySlip[];
}

export function findPaySlip(payRun: PayRun, employeeId: string): PaySlip | undefined {
  return payRun.paySlips.find((slip) => slip.employeeId === employeeId);
}

export function hasBonusEarning(payRun: PayRun, employeeId: string, earningsType: string): boolean {
  const slip = findPaySlip(payRun, employeeId);
  if (slip === undefined) return false;
  return slip.earningsLines.some(
    (line) => line.earningsType === earningsType && line.isTaxableEarnings,
  );
}
