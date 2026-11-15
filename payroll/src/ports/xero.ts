import type { Money, IsoDate } from "../domain/money.ts";
import type { PayRun } from "../domain/payrun.ts";

export interface ListPayRunsQuery {
  readonly payrollCalendarId: string;
  readonly payPeriodStartDate: IsoDate;
  readonly payPeriodEndDate: IsoDate;
}

export interface CreateDraftPayRunInput {
  readonly payrollCalendarId: string;
  readonly payPeriodStartDate: IsoDate;
  readonly payPeriodEndDate: IsoDate;
  readonly paymentDate: IsoDate;
  readonly idempotencyKey: string;
}

export interface UpsertBonusEarningInput {
  readonly payRunId: string;
  readonly paySlipId: string;
  /** Xero 里对应 lump-sum extra pay 的 earnings type 名称或 ID。 */
  readonly earningsType: string;
  readonly amount: Money;
  readonly idempotencyKey: string;
}

export interface CreatedPayRun {
  readonly payRunId: string;
}

/**
 * Xero Payroll NZ 端口。
 *
 * 写方法刻意不返回工资状态：设计规定任何写入之后都必须重新 GET 读回，
 * 写请求的返回值不得被当作事实。全部状态读取只能走 getPayRun / listPayRuns。
 *
 * 这里**没有**任何过账操作：Xero 公开 API 不提供把现有 Draft 置为 Posted 的能力，
 * 过账只能在 Xero 界面人工完成。缺少该方法使「误写自动过账」在编译期就失败。
 */
export interface XeroPayrollPort {
  /** 只读同步使用：返回指定 calendar 的 Pay Runs，不创建或修改任何记录。 */
  listPayRunsForCalendar(payrollCalendarId: string): Promise<readonly PayRun[]>;
  listPayRuns(query: ListPayRunsQuery): Promise<readonly PayRun[]>;
  getPayRun(payRunId: string): Promise<PayRun | null>;
  createDraftPayRun(input: CreateDraftPayRunInput): Promise<CreatedPayRun>;
  upsertDraftBonusEarning(input: UpsertBonusEarningInput): Promise<void>;
}

/** 生产只读进程能够持有的最小能力集合。 */
export interface ReadOnlyXeroPayrollPort {
  listPayRunsForCalendar(payrollCalendarId: string): Promise<readonly PayRun[]>;
  getPayRun(payRunId: string): Promise<PayRun | null>;
}
