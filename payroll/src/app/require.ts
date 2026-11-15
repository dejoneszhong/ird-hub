import { PayrollStopError } from "../domain/errors.ts";
import { findPaySlip } from "../domain/payrun.ts";
import type { PayRun, PaySlip } from "../domain/payrun.ts";

export function requirePaySlip(payRun: PayRun, employeeId: string, context: string): PaySlip {
  const slip = findPaySlip(payRun, employeeId);
  if (slip === undefined) {
    throw new PayrollStopError(
      "EMPLOYEE_MISMATCH",
      `${context}时，pay run ${payRun.payRunId} 中找不到员工 ${employeeId} 的 payslip`,
      {
        payRunId: payRun.payRunId,
        employeeId,
        actualEmployeeIds: payRun.paySlips.map((item) => item.employeeId),
      },
    );
  }
  return slip;
}

export function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}
