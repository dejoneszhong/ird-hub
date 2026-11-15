import { PayrollStopError } from "../domain/errors.ts";
import type { Money } from "../domain/money.ts";
import { addMoney, money, subtractMoney } from "../domain/money.ts";
import { findPaySlip } from "../domain/payrun.ts";
import type { PayRun } from "../domain/payrun.ts";
import type { PayPeriod } from "../domain/selection.ts";
import type { ReadOnlyXeroPayrollPort } from "../ports/xero.ts";

export interface ReadOnlyPayrollSnapshot {
  readonly payRunId: string;
  readonly status: "Draft" | "Posted";
  readonly payPeriodStartDate: string;
  readonly payPeriodEndDate: string;
  readonly paymentDate: string;
  readonly bonusGross: Money;
  readonly baseNetPay: Money;
  readonly bonusNetDelta: Money;
  readonly transferTotal: Money;
}

export class ReadOnlySyncService {
  readonly #xero: ReadOnlyXeroPayrollPort;
  readonly #payrollCalendarId: string;
  readonly #employeeId: string;
  readonly #bonusEarningsType: string;

  constructor(input: { xero: ReadOnlyXeroPayrollPort; payrollCalendarId: string; employeeId: string; bonusEarningsType: string }) {
    this.#xero = input.xero;
    this.#payrollCalendarId = input.payrollCalendarId;
    this.#employeeId = input.employeeId;
    this.#bonusEarningsType = input.bonusEarningsType;
  }

  async sync(expectedPeriod: PayPeriod): Promise<ReadOnlyPayrollSnapshot> {
    const runs = await this.#xero.listPayRunsForCalendar(this.#payrollCalendarId);
    const currentPeriodRuns = runs.filter((run) =>
      run.payPeriodStartDate === expectedPeriod.payPeriodStartDate &&
      run.payPeriodEndDate === expectedPeriod.payPeriodEndDate &&
      run.paymentDate === expectedPeriod.paymentDate
    );
    // Xero 的 PayRuns 列表可能只含 payslip 引用或完全不含员工明细；
    // 此处只按 calendar（端口已过滤）和状态选目标，员工必须在 getPayRun 明细中校验。
    const drafts = currentPeriodRuns.filter((run) => run.payRunStatus === "Draft");
    if (drafts.length > 1) throw new PayrollStopError("DRAFT_AMBIGUOUS", `找到 ${drafts.length} 个有效 Draft，拒绝猜测`);
    const selected = drafts[0] ?? currentPeriodRuns
      .filter((run) => run.payRunStatus === "Posted")
      .sort((a, b) => b.paymentDate.localeCompare(a.paymentDate))[0];
    if (selected === undefined) throw new PayrollStopError(
      "DRAFT_MISSING",
      `本周付款日 ${expectedPeriod.paymentDate} 尚无 Pay Run；不会用上周工资代替`,
    );
    const current = await this.#xero.getPayRun(selected.payRunId);
    if (current === null) throw new PayrollStopError("DRAFT_MISSING", "Xero Pay Run 在读取明细时已不存在");
    if (current.payrollCalendarId !== this.#payrollCalendarId || !["Draft", "Posted"].includes(current.payRunStatus)) {
      throw new PayrollStopError("PERIOD_MISMATCH", "Xero Pay Run 明细与所选工资日历或状态不一致");
    }
    const slip = findPaySlip(current, this.#employeeId);
    if (slip === undefined) throw new PayrollStopError("EMPLOYEE_MISMATCH", "Xero Pay Run 明细中找不到指定员工");
    const baselineCandidates = runs
      .filter((run) => run.payRunStatus === "Posted" && run.paymentDate < current.paymentDate)
      .sort((a, b) => b.paymentDate.localeCompare(a.paymentDate));
    let baseline: PayRun | undefined;
    for (const candidate of baselineCandidates) {
      const detailed = await this.#xero.getPayRun(candidate.payRunId);
      if (
        detailed !== null &&
        findPaySlip(detailed, this.#employeeId) !== undefined &&
        bonusGross(detailed, this.#employeeId, this.#bonusEarningsType).cents === 0
      ) {
        baseline = detailed;
        break;
      }
    }
    if (baseline === undefined) {
      throw new PayrollStopError("BONUS_BASELINE_MISSING", "找不到无 Bonus 的历史 Posted payslip 基准，拒绝猜测税后 Bonus");
    }
    const baseSlip = findPaySlip(baseline, this.#employeeId)!;
    const gross = bonusGross(current, this.#employeeId, this.#bonusEarningsType);
    const netDelta = subtractMoney(slip.totalPay, baseSlip.totalPay);
    if (netDelta.cents < 0) throw new PayrollStopError("BONUS_NET_DELTA_NEGATIVE", "Bonus 税后增加额为负数，拒绝显示并请人工核对 Xero");
    return {
      payRunId: current.payRunId,
      status: current.payRunStatus,
      payPeriodStartDate: current.payPeriodStartDate,
      payPeriodEndDate: current.payPeriodEndDate,
      paymentDate: current.paymentDate,
      bonusGross: gross,
      baseNetPay: baseSlip.totalPay,
      bonusNetDelta: netDelta,
      transferTotal: slip.totalPay,
    };
  }
}

function bonusGross(payRun: PayRun, employeeId: string, earningsType: string): Money {
  const slip = findPaySlip(payRun, employeeId);
  if (slip === undefined) return money(0);
  return slip.earningsLines
    .filter((line) => line.earningsType === earningsType && line.isTaxableEarnings)
    .reduce((total, line) => addMoney(total, line.amount), money(0));
}
