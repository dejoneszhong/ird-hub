import { XeroApiError, XeroTransportError } from "../domain/errors.ts";
import { money, roundToCents } from "../domain/money.ts";
import type { Money } from "../domain/money.ts";
import type { EarningsLine, PayRun, PaySlip } from "../domain/payrun.ts";
import type { PayRunStatus } from "../domain/payrun.ts";
import type {
  CreatedPayRun,
  CreateDraftPayRunInput,
  ListPayRunsQuery,
  UpsertBonusEarningInput,
  XeroPayrollPort,
} from "../ports/xero.ts";

export type MockOperation =
  | "listPayRunsForCalendar"
  | "listPayRuns"
  | "getPayRun"
  | "createDraftPayRun"
  | "upsertDraftBonusEarning";

export interface RecordedRequest {
  readonly operation: MockOperation;
  readonly idempotencyKey?: string;
  readonly payRunId?: string;
  readonly amountCents?: number;
}

/**
 * 模拟服务内部的存储形态：领域类型对外是只读的，只有这个模拟 API 自己会改动状态。
 * 这样既保持领域模型不可变，又不需要为了测试放宽对外类型。
 */
type MutablePayRun = Omit<PayRun, "payRunStatus" | "paySlips"> & {
  payRunStatus: PayRunStatus;
  paySlips: PaySlip[];
};

export interface MockXeroPayrollOptions {
  readonly payrollCalendarId: string;
  readonly employeeId: string;
  readonly bonusEarningsType: string;
  /** Xero 里已有的 pay run，用来模拟「用户先在 Xero 建好 Draft」等场景。 */
  readonly payRuns?: readonly PayRun[];
  /** 不含 Bonus 的基础净额，默认 2000.00。 */
  readonly baseTotalPay?: Money;
  /** 模拟 Xero 对 Bonus 预扣 PAYE 的比例，默认 33%。 */
  readonly bonusDeductionRate?: number;
}

/**
 * 离线模拟 Xero Payroll NZ API。仅用于单元测试与本地演示，不具备任何真实网络能力。
 * 写方法不返回工资状态，和正式端口一致：调用方必须 GET 读回。
 */
export class MockXeroPayroll implements XeroPayrollPort {
  readonly #payrollCalendarId: string;
  readonly #employeeId: string;
  readonly #bonusEarningsType: string;
  readonly #baseTotalPay: Money;
  readonly #bonusDeductionRate: number;

  #payRuns: MutablePayRun[];
  #nextPayRunSequence = 1;
  readonly #requests: RecordedRequest[] = [];
  readonly #appliedKeys = new Map<string, string>();
  readonly #transportFailures = new Map<MockOperation, number>();

  constructor(options: MockXeroPayrollOptions) {
    this.#payrollCalendarId = options.payrollCalendarId;
    this.#employeeId = options.employeeId;
    this.#bonusEarningsType = options.bonusEarningsType;
    this.#baseTotalPay = options.baseTotalPay ?? money(200_000);
    this.#bonusDeductionRate = options.bonusDeductionRate ?? 0.33;
    this.#payRuns = (options.payRuns ?? []).map((run) => structuredClone(run) as MutablePayRun);
  }

  // ---- 测试控制面 ----

  failNextCall(operation: MockOperation, times = 1): void {
    this.#transportFailures.set(operation, times);
  }

  /**
   * 模拟「人工在 Xero 界面点了 Post and file」。
   * 工具自身没有任何过账能力，因此这个动作只能由外部（人）触发，也只存在于 mock 里。
   */
  simulateExternalPost(payRunId: string): void {
    const run = this.#require(payRunId);
    run.payRunStatus = "Posted";
  }

  /** 用给定的 pay run 整体替换同名记录，用于构造 Xero 侧异常现场。 */
  replacePayRun(payRun: PayRun): void {
    this.#payRuns = this.#payRuns.map((run) =>
      run.payRunId === payRun.payRunId ? (structuredClone(payRun) as MutablePayRun) : run,
    );
  }

  requests(): readonly RecordedRequest[] {
    return this.#requests.map((request) => ({ ...request }));
  }

  payRunCount(): number {
    return this.#payRuns.length;
  }

  payRuns(): readonly PayRun[] {
    return structuredClone(this.#payRuns);
  }

  // ---- XeroPayrollPort ----

  async listPayRunsForCalendar(payrollCalendarId: string): Promise<readonly PayRun[]> {
    this.#requests.push({ operation: "listPayRunsForCalendar" });
    return structuredClone(this.#payRuns.filter((run) => run.payrollCalendarId === payrollCalendarId));
  }

  async listPayRuns(query: ListPayRunsQuery): Promise<readonly PayRun[]> {
    this.#requests.push({ operation: "listPayRuns" });
    this.#consumeFailure("listPayRuns");
    return structuredClone(
      this.#payRuns.filter(
        (run) =>
          run.payrollCalendarId === query.payrollCalendarId &&
          run.payPeriodStartDate === query.payPeriodStartDate &&
          run.payPeriodEndDate === query.payPeriodEndDate,
      ),
    );
  }

  async getPayRun(payRunId: string): Promise<PayRun | null> {
    this.#requests.push({ operation: "getPayRun", payRunId });
    this.#consumeFailure("getPayRun");
    const found = this.#payRuns.find((run) => run.payRunId === payRunId);
    return found === undefined ? null : structuredClone(found);
  }

  async createDraftPayRun(input: CreateDraftPayRunInput): Promise<CreatedPayRun> {
    this.#requests.push({ operation: "createDraftPayRun", idempotencyKey: input.idempotencyKey });
    this.#consumeFailure("createDraftPayRun");

    const alreadyCreated = this.#appliedKeys.get(input.idempotencyKey);
    if (alreadyCreated !== undefined) {
      return { payRunId: alreadyCreated };
    }

    const payRunId = `MOCK-PAYRUN-${String(this.#nextPayRunSequence).padStart(4, "0")}`;
    this.#nextPayRunSequence += 1;
    const paySlipId = `${payRunId}-SLIP-1`;
    const slip: PaySlip = {
      paySlipId,
      employeeId: this.#employeeId,
      totalPay: this.#baseTotalPay,
      earningsLines: [],
      deductions: [],
    };
    this.#payRuns.push({
      payRunId,
      payrollCalendarId: input.payrollCalendarId,
      payRunStatus: "Draft",
      payPeriodStartDate: input.payPeriodStartDate,
      payPeriodEndDate: input.payPeriodEndDate,
      paymentDate: input.paymentDate,
      paySlips: [slip],
    });
    this.#appliedKeys.set(input.idempotencyKey, payRunId);
    return { payRunId };
  }

  async upsertDraftBonusEarning(input: UpsertBonusEarningInput): Promise<void> {
    this.#requests.push({
      operation: "upsertDraftBonusEarning",
      idempotencyKey: input.idempotencyKey,
      payRunId: input.payRunId,
      amountCents: input.amount.cents,
    });
    this.#consumeFailure("upsertDraftBonusEarning");

    const existingKey = this.#appliedKeys.get(input.idempotencyKey);
    if (existingKey !== undefined) {
      return;
    }

    const run = this.#require(input.payRunId);
    if (run.payRunStatus !== "Draft") {
      throw new XeroApiError(400, `pay run ${input.payRunId} 不是 Draft，Xero 拒绝写入`);
    }
    const slip = run.paySlips.find((item) => item.paySlipId === input.paySlipId);
    if (slip === undefined) {
      throw new XeroApiError(404, `找不到 payslip ${input.paySlipId}`);
    }

    const deduction = roundToCents((input.amount.cents / 100) * this.#bonusDeductionRate);
    const netBonus = money(input.amount.cents - deduction.cents);
    const bonusLine: EarningsLine = {
      earningsType: input.earningsType,
      amount: input.amount,
      isTaxableEarnings: true,
    };

    // 先按当前（含旧 Bonus）的净额剥离旧 Bonus 的税后效果，得到不含 Bonus 的基础净额，
    // 再叠加新 Bonus。顺序不能颠倒，否则基础净额会被高估。
    const basePayCents = slip.totalPay.cents - existingBonusNet(slip, input.earningsType);

    run.paySlips = run.paySlips.map((item) => {
      if (item.paySlipId !== slip.paySlipId) return item;
      const linesWithoutBonus = item.earningsLines.filter(
        (line) => line.earningsType !== input.earningsType,
      );
      const otherDeductions = item.deductions.filter((line) => line.name !== "PAYE");
      return {
        ...item,
        earningsLines: [...linesWithoutBonus, bonusLine],
        deductions: [...otherDeductions, { name: "PAYE", amount: deduction }],
        totalPay: money(basePayCents + netBonus.cents),
      };
    });
    this.#appliedKeys.set(input.idempotencyKey, input.payRunId);
  }

  // ---- 内部 ----

  #require(payRunId: string): MutablePayRun {
    const found = this.#payRuns.find((run) => run.payRunId === payRunId);
    if (found === undefined) throw new XeroApiError(404, `找不到 pay run ${payRunId}`);
    return found;
  }

  #consumeFailure(operation: MockOperation): void {
    const remaining = this.#transportFailures.get(operation) ?? 0;
    if (remaining <= 0) return;
    this.#transportFailures.set(operation, remaining - 1);
    throw new XeroTransportError(`模拟 ${operation} 网络故障（剩余 ${remaining - 1} 次）`);
  }
}

function existingBonusNet(slip: PaySlip, earningsType: string): number {
  const line = slip.earningsLines.find((item) => item.earningsType === earningsType);
  if (line === undefined) return 0;
  const deduction = slip.deductions.find((item) => item.name === "PAYE");
  return line.amount.cents - (deduction?.amount.cents ?? 0);
}
