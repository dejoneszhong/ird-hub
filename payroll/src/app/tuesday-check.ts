import type { AppConfig } from "../config.ts";
import { PayrollStopError } from "../domain/errors.ts";
import type { StopReason } from "../domain/errors.ts";
import type { IsoTimestamp } from "../domain/money.ts";
import { selectUniquePayRun, selectUniquePayRunReference } from "../domain/selection.ts";
import type { PayPeriod } from "../domain/selection.ts";
import type { Clock } from "../ports/clock.ts";
import type { PeriodLock } from "../ports/period-lock.ts";
import type { Store } from "../ports/store.ts";
import type { XeroPayrollPort } from "../ports/xero.ts";
import { draftReadyMail, postDueMail, unpostedReminderMail } from "./mail-templates.ts";
import type { NotificationService } from "./notification-service.ts";
import { messageOf } from "./require.ts";
import { emptyPostState } from "./state.ts";
import type { PostState, TuesdayCheckRecord } from "./state.ts";

export interface TuesdayCheckOutcome {
  readonly ok: boolean;
  readonly reason?: StopReason;
  readonly message: string;
  readonly payRunId?: string;
  readonly mailed: boolean;
  readonly checkedAt: IsoTimestamp;
}

export async function inspectCurrentPayRun(
  xero: XeroPayrollPort,
  config: AppConfig,
  period: PayPeriod,
) {
  const candidates = await xero.listPayRuns({
    payrollCalendarId: config.payrollCalendarId,
    payPeriodStartDate: period.payPeriodStartDate,
    payPeriodEndDate: period.payPeriodEndDate,
  });
  const reference = selectUniquePayRunReference({ candidates, payrollCalendarId: config.payrollCalendarId, period });
  const detailed = await xero.getPayRun(reference.payRunId);
  if (detailed === null) throw new PayrollStopError("DRAFT_MISSING", `Xero Pay Run ${reference.payRunId} 在读取详情时已不存在`);
  return selectUniquePayRun({ candidates: [detailed], payrollCalendarId: config.payrollCalendarId, period, employeeId: config.employeeId });
}

/**
 * 每日 07:00：只查询 Xero 并把当前 Draft/Posted 状态同步到本地。
 * 不自动创建、不自动猜测，也不在检查时直接发邮件。
 */
export class TuesdayCheckService {
  readonly #xero: XeroPayrollPort;
  readonly #store: Store;
  readonly #notifications: NotificationService;
  readonly #periodLock: PeriodLock;
  readonly #clock: Clock;
  readonly #config: AppConfig;

  constructor(deps: {
    readonly xero: XeroPayrollPort;
    readonly store: Store;
    readonly notifications: NotificationService;
    readonly periodLock: PeriodLock;
    readonly clock: Clock;
    readonly config: AppConfig;
  }) {
    this.#xero = deps.xero;
    this.#store = deps.store;
    this.#notifications = deps.notifications;
    this.#periodLock = deps.periodLock;
    this.#clock = deps.clock;
    this.#config = deps.config;
  }

  async run(input: { readonly period: PayPeriod }): Promise<TuesdayCheckOutcome> {
    return this.#periodLock.withLease(input.period.payPeriodStartDate, "scheduler-tuesday", async (guard) => {
    const before = (await this.#store.read<PostState>("post")) ?? emptyPostState();
    const existing = before.tuesdayChecks.find((item) => item.payPeriodStartDate === input.period.payPeriodStartDate);
    const now = this.#clock.now();
    let record: TuesdayCheckRecord;
    let outcome: TuesdayCheckOutcome;

    try {
      const payRun = await inspectCurrentPayRun(this.#xero, this.#config, input.period);
      record = {
        payPeriodStartDate: input.period.payPeriodStartDate,
        checkedAt: now.toISOString(),
        ok: true,
        payRunId: payRun.payRunId,
        payRunStatus: payRun.payRunStatus,
        lastQuerySucceededAt: now.toISOString(),
        message: payRun.payRunStatus === "Posted"
          ? `本周 Pay Run 已 Posted：${payRun.payRunId}`
          : `找到唯一有效 Draft：${payRun.payRunId}`,
      };
      outcome = {
        ok: true,
        message: record.message,
        payRunId: payRun.payRunId,
        mailed: false,
        checkedAt: record.checkedAt,
      };
    } catch (error) {
      const reason: StopReason = error instanceof PayrollStopError ? error.reason : "POST_NOT_CONFIRMED";
      const message = messageOf(error);
      record = existing?.payRunStatus === "Posted" ? {
        ...existing,
        checkedAt: now.toISOString(),
        ok: false,
        reason: "POST_NOT_CONFIRMED",
        lastQueryError: message,
        message: `${existing.message}；本次查询失败但保留已确认的 Posted 终态：${message}`,
      } : {
        payPeriodStartDate: input.period.payPeriodStartDate,
        checkedAt: now.toISOString(),
        ok: false,
        reason,
        message,
      };
      outcome = existing?.payRunStatus === "Posted"
        ? { ...record, payRunId: existing.payRunId, mailed: false }
        : { ok: false, reason, message, mailed: false, checkedAt: record.checkedAt };
    }

    const state = (await this.#store.read<PostState>("post")) ?? emptyPostState();
    await guard.assertCurrent();
    await this.#store.write<PostState>("post", {
      ...state,
      version: state.version + 1,
      tuesdayChecks: [
        ...state.tuesdayChecks.filter(
          (item) => item.payPeriodStartDate !== input.period.payPeriodStartDate,
        ),
        record,
      ],
      audit: [
        ...state.audit,
        {
          at: now.toISOString(),
          event: "daily-status-check",
          detail: { ...record },
        },
      ],
    });

    return outcome;
    });
  }

  async remindDraftReady(input: { readonly period: PayPeriod }): Promise<boolean> {
    await this.#notifications.enqueue(
      `${input.period.payPeriodStartDate}:draft-ready`,
      draftReadyMail({ to: this.#config.notifyTo, period: input.period, now: this.#clock.now() }),
    );
    return true;
  }

  async remindPostDue(input: { readonly period: PayPeriod; readonly localDate: string }): Promise<boolean> {
    const state = (await this.#store.read<PostState>("post")) ?? emptyPostState();
    const check = state.tuesdayChecks.find((item) => item.payPeriodStartDate === input.period.payPeriodStartDate);
    if (check?.payRunStatus === "Posted") return false;
    await this.#notifications.enqueue(
      `${input.period.payPeriodStartDate}:post-due:${input.localDate}`,
      postDueMail({ to: this.#config.notifyTo, period: input.period, ...(check?.payRunId === undefined ? {} : { payRunId: check.payRunId }), now: this.#clock.now() }),
    );
    return true;
  }

  async remindIfUnposted(input: { readonly period: PayPeriod; readonly localDate: string }): Promise<boolean> {
    const state = (await this.#store.read<PostState>("post")) ?? emptyPostState();
    const check = state.tuesdayChecks.find((item) => item.payPeriodStartDate === input.period.payPeriodStartDate);
    if (check?.payRunStatus === "Posted") return false;
    await this.#notifications.enqueue(
      `${input.period.payPeriodStartDate}:unposted:${input.localDate}`,
      unpostedReminderMail({
        to: this.#config.notifyTo,
        period: input.period,
        ...(check?.payRunId === undefined ? {} : { payRunId: check.payRunId }),
        message: check?.message ?? "尚未取得今天的 Xero 状态，无法确认已 Posted",
        now: this.#clock.now(),
      }),
    );
    return true;
  }
}
