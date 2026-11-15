import type { AppConfig } from "../config.ts";
import { calculateBonus } from "../domain/bonus.ts";
import type { BonusCalculation } from "../domain/bonus.ts";
import { PayrollStopError } from "../domain/errors.ts";
import type { StopReason } from "../domain/errors.ts";
import { money } from "../domain/money.ts";
import type { IsoDate, IsoTimestamp } from "../domain/money.ts";
import { findPaySlip } from "../domain/payrun.ts";
import type { PayRun } from "../domain/payrun.ts";
import { selectUniquePayRun } from "../domain/selection.ts";
import type { PayPeriod } from "../domain/selection.ts";
import type { Clock } from "../ports/clock.ts";
import type { Mailer } from "../ports/mailer.ts";
import type { Store } from "../ports/store.ts";
import type { XeroPayrollPort } from "../ports/xero.ts";
import type { LeaseGuard, PeriodLock } from "../ports/period-lock.ts";
import {
  draftReminderMail,
  manualPostDelayedMail,
  manualPostEscalatedMail,
  manualPostRequiredMail,
  postSuccessMail,
  workflowRecoveredMail,
} from "./mail-templates.ts";
import { NotificationService } from "./notification-service.ts";
import { messageOf } from "./require.ts";
import {
  emptyDraftState,
  latestSnapshot,
  readPostState,
  upsertWorkflow,
  workflowFor,
} from "./state.ts";
import type {
  DraftSnapshot,
  DraftState,
  PayrollWorkflowStatus,
  PeriodWorkflowRecord,
  PostState,
} from "./state.ts";

/** 等待人工过账期间，每 5 分钟从 Xero 复核一次。 */
export const RECONCILE_INTERVAL_MS = 5 * 60_000;
/** 仍然只有 Draft 超过 30 分钟时，追加一次延迟提醒。 */
export const DELAYED_REMINDER_MS = 30 * 60_000;
/** 仍然只有 Draft 超过 2 小时时升级为 NeedsAttention，但复核继续。 */
export const ESCALATION_MS = 120 * 60_000;

export interface ManualPostOutcome {
  readonly status: PayrollWorkflowStatus;
  readonly payPeriodStartDate: IsoDate;
  readonly payPeriodEndDate: IsoDate;
  readonly paymentDate: IsoDate;
  readonly payRunId?: string;
  readonly filingStatus: "Unknown";
  readonly awaitingSince?: IsoTimestamp;
  readonly postedAt?: IsoTimestamp;
  readonly lastCheckedAt: IsoTimestamp;
  readonly nextCheckAt?: IsoTimestamp;
  readonly attemptCount: number;
  readonly lastErrorCode?: StopReason;
  readonly lastErrorMessage?: string;
  readonly bonusGrossCents?: number;
  readonly bonusNetDeltaCents?: number;
  readonly totalPayCents?: number;
  readonly calculation?: BonusCalculation;
  readonly message: string;
  /** true 表示该周期已确认为 XeroPosted，本次直接复用持久记录，没有再次调用 Xero。 */
  readonly alreadyPosted: boolean;
}

type Inspection =
  | { readonly kind: "posted"; readonly payRun: PayRun }
  | { readonly kind: "draft"; readonly payRun: PayRun }
  | {
      readonly kind: "stop";
      readonly reason: StopReason;
      readonly message: string;
      readonly payRunId?: string;
    }
  | { readonly kind: "unavailable"; readonly message: string };

type Phase = "begin" | "reconcile";

/**
 * Scheduler 侧职责（人工过账基线）：
 * - 周三 10:00 `begin()`：锁定本周期修改、复核 Draft、提醒用户去 Xero 执行 Post and file；
 * - 之后每 5 分钟 `reconcile()`：只有 GET 返回 `payRunStatus=Posted` 才算成功。
 *
 * 本工具**没有**任何过账能力：`XeroPayrollPort` 里不存在过账方法，
 * 因此「自动 Posted」是编译期错误，而不是运行期假装成功。
 * `NeedsAttention` 与查询错误都不是终态：即使进入 NeedsAttention，复核仍会继续。
 */
export class ManualPostingService {
  readonly #xero: XeroPayrollPort;
  readonly #store: Store;
  readonly #clock: Clock;
  readonly #config: AppConfig;
  readonly #notifications: NotificationService;
  readonly #periodLock: PeriodLock;

  constructor(deps: {
    readonly xero: XeroPayrollPort;
    readonly store: Store;
    readonly mailer: Mailer;
    readonly clock: Clock;
    readonly config: AppConfig;
    readonly periodLock: PeriodLock;
  }) {
    this.#xero = deps.xero;
    this.#store = deps.store;
    this.#clock = deps.clock;
    this.#config = deps.config;
    this.#periodLock = deps.periodLock;
    this.#notifications = new NotificationService({
      store: deps.store,
      mailer: deps.mailer,
      now: () => deps.clock.now(),
    });
  }

  /** 周三 10:00：锁定本周期并提醒人工过账。若 Xero 已是 Posted，直接走成功路径。 */
  async begin(input: { readonly period: PayPeriod }): Promise<ManualPostOutcome> {
    return this.#periodLock.withLease(input.period.payPeriodStartDate, "scheduler", (guard) =>
      this.#run(input.period, "begin", guard));
  }

  /** 等待期间的复核：确认人工过账结果与金额，或继续等待并按时提醒。 */
  async reconcile(input: { readonly period: PayPeriod }): Promise<ManualPostOutcome> {
    return this.#periodLock.withLease(input.period.payPeriodStartDate, "scheduler", (guard) =>
      this.#run(input.period, "reconcile", guard));
  }

  async #run(period: PayPeriod, phase: Phase, guard: LeaseGuard): Promise<ManualPostOutcome> {
    const now = this.#clock.now();
    const existing = workflowFor(await readPostState(this.#store), period.payPeriodStartDate);
    if (existing !== undefined && existing.status === "XeroPosted") {
      return outcomeOf(existing, alreadyPostedMessage(existing), true);
    }

    if (phase === "begin") await this.#lockPeriod(period, now, guard);

    const snapshot = latestSnapshot(
      (await this.#store.read<DraftState>("draft")) ?? emptyDraftState(),
      period.payPeriodStartDate,
    );
    const inspection = await this.#inspect(period, existing);
    const record = this.#recordFor(period, existing, inspection, snapshot, now);
    await this.#write(period, record, phase, now, guard);
    await this.#queueNotifications(period, existing, record, now, guard);
    return outcomeOf(record, messageFor(record), false);
  }

  /** 周三 10:00 之后本周期不再接受修改，Web 侧据此拒绝写入。 */
  async #lockPeriod(period: PayPeriod, now: Date, guard: LeaseGuard): Promise<void> {
    const state = await readPostState(this.#store);
    if (state.locks.some((lock) => lock.payPeriodStartDate === period.payPeriodStartDate)) return;
    await guard.assertCurrent();
    await this.#store.write<PostState>("post", {
      ...state,
      version: state.version + 1,
      locks: [
        ...state.locks,
        { payPeriodStartDate: period.payPeriodStartDate, lockedAt: now.toISOString() },
      ],
      audit: [
        ...state.audit,
        {
          at: now.toISOString(),
          event: "posting-locked",
          detail: { payPeriodStartDate: period.payPeriodStartDate },
        },
      ],
    });
  }

  /**
   * 以 Xero 为唯一事实来源复核本周期：
   * 已知 PayRunID 时直接 GET；结果仍是 Draft 时再列一次以确认没有重复候选。
   */
  async #inspect(period: PayPeriod, existing: PeriodWorkflowRecord | undefined): Promise<Inspection> {
    const knownPayRunId = existing?.payRunId;
    if (knownPayRunId !== undefined) {
      let payRun: PayRun | null;
      try {
        payRun = await this.#xero.getPayRun(knownPayRunId);
      } catch (error) {
        return { kind: "unavailable", message: `查询 pay run ${knownPayRunId} 失败：${messageOf(error)}` };
      }
      if (payRun === null) {
        return {
          kind: "stop",
          reason: "DRAFT_MISSING",
          message: `Xero 中已找不到 PayRunID=${knownPayRunId}，无法确认过账结果`,
          payRunId: knownPayRunId,
        };
      }
      if (payRun.payRunStatus === "Posted") {
        return this.#validate(period, [payRun], knownPayRunId);
      }
      // 仍是 Draft：再列一次，确认 Xero 里没有同时冒出第二个候选。
      let candidates: readonly PayRun[];
      try {
        candidates = await this.#xero.listPayRuns({
          payrollCalendarId: this.#config.payrollCalendarId,
          payPeriodStartDate: period.payPeriodStartDate,
          payPeriodEndDate: period.payPeriodEndDate,
        });
      } catch (error) {
        return { kind: "unavailable", message: `读取本周 pay run 列表失败：${messageOf(error)}` };
      }
      return this.#validate(period, candidates, knownPayRunId);
    }

    let candidates: readonly PayRun[];
    try {
      candidates = await this.#xero.listPayRuns({
        payrollCalendarId: this.#config.payrollCalendarId,
        payPeriodStartDate: period.payPeriodStartDate,
        payPeriodEndDate: period.payPeriodEndDate,
      });
    } catch (error) {
      return { kind: "unavailable", message: `读取本周 pay run 失败：${messageOf(error)}` };
    }
    return this.#validate(period, candidates, undefined);
  }

  #validate(period: PayPeriod, candidates: readonly PayRun[], knownPayRunId: string | undefined): Inspection {
    let selected: PayRun;
    try {
      selected = selectUniquePayRun({
        candidates,
        payrollCalendarId: this.#config.payrollCalendarId,
        period,
        employeeId: this.#config.employeeId,
      });
    } catch (error) {
      if (error instanceof PayrollStopError) {
        return {
          kind: "stop",
          reason: error.reason,
          message: error.message,
          ...(knownPayRunId === undefined ? {} : { payRunId: knownPayRunId }),
        };
      }
      return { kind: "stop", reason: "POST_NOT_CONFIRMED", message: messageOf(error) };
    }

    if (knownPayRunId !== undefined && selected.payRunId !== knownPayRunId) {
      return {
        kind: "stop",
        reason: "LOCAL_STATE_MISMATCH",
        message: `本地记录 PayRunID=${knownPayRunId}，Xero 当前唯一候选为 ${selected.payRunId}，需要人工核对`,
        payRunId: selected.payRunId,
      };
    }

    return selected.payRunStatus === "Posted"
      ? { kind: "posted", payRun: selected }
      : { kind: "draft", payRun: selected };
  }

  #recordFor(
    period: PayPeriod,
    existing: PeriodWorkflowRecord | undefined,
    inspection: Inspection,
    snapshot: DraftSnapshot | undefined,
    now: Date,
  ): PeriodWorkflowRecord {
    const attemptCount = (existing?.attemptCount ?? 0) + 1;
    const base = {
      payPeriodStartDate: period.payPeriodStartDate,
      payPeriodEndDate: period.payPeriodEndDate,
      paymentDate: period.paymentDate,
      filingStatus: "Unknown" as const,
      attemptCount,
    };
    const carried = carryOver(existing);

    switch (inspection.kind) {
      case "posted":
        return this.#postedRecord(base, payRunAmounts(inspection.payRun, snapshot, this.#config.employeeId), inspection.payRun, existing, now);
      case "draft": {
        const awaitingSince = existing?.awaitingSince ?? now.toISOString();
        const waitedMs = now.getTime() - new Date(awaitingSince).getTime();
        const escalated = waitedMs >= ESCALATION_MS;
        return {
          ...base,
          status: escalated ? "NeedsAttention" : "AwaitingManualPost",
          payRunId: inspection.payRun.payRunId,
          awaitingSince,
          lastCheckedAt: now.toISOString(),
          nextCheckAt: new Date(now.getTime() + RECONCILE_INTERVAL_MS).toISOString(),
          ...(escalated
            ? {
                lastErrorMessage: `已等待约 ${Math.round(waitedMs / 60_000)} 分钟，Xero 中该 pay run 仍是 Draft，需要人工处理`,
              }
            : {}),
          ...previewAmounts(inspection.payRun, snapshot, this.#config.employeeId),
        };
      }
      case "stop":
        // 确定性不一致会让「上次预览金额」失去意义，因此只保留等待起算点，不保留金额。
        return {
          ...base,
          ...(existing?.awaitingSince === undefined ? {} : { awaitingSince: existing.awaitingSince }),
          status: "NeedsAttention",
          ...(inspection.payRunId === undefined ? {} : { payRunId: inspection.payRunId }),
          lastCheckedAt: now.toISOString(),
          nextCheckAt: new Date(now.getTime() + RECONCILE_INTERVAL_MS).toISOString(),
          lastErrorCode: inspection.reason,
          lastErrorMessage: inspection.message,
        };
      case "unavailable": {
        const previous = existing?.status;
        const status: PayrollWorkflowStatus =
          previous === undefined || previous === "XeroPosted" ? "NeedsAttention" : previous;
        return {
          ...base,
          ...carried,
          status,
          ...(existing?.payRunId === undefined ? {} : { payRunId: existing.payRunId }),
          lastCheckedAt: now.toISOString(),
          nextCheckAt: new Date(now.getTime() + RECONCILE_INTERVAL_MS).toISOString(),
          lastErrorCode: "POST_NOT_CONFIRMED",
          lastErrorMessage: inspection.message,
        };
      }
    }
  }

  #postedRecord(
    base: Pick<
      PeriodWorkflowRecord,
      "payPeriodStartDate" | "payPeriodEndDate" | "paymentDate" | "filingStatus" | "attemptCount"
    >,
    amounts: ReturnType<typeof payRunAmounts>,
    payRun: PayRun,
    existing: PeriodWorkflowRecord | undefined,
    now: Date,
  ): PeriodWorkflowRecord {
    if (amounts === undefined) {
      // 已 Posted 却拿不到目标 payslip：绝不生成零金额成功结果。
      return {
        ...base,
        ...carryOver(existing),
        status: "NeedsAttention",
        payRunId: payRun.payRunId,
        lastCheckedAt: now.toISOString(),
        nextCheckAt: new Date(now.getTime() + RECONCILE_INTERVAL_MS).toISOString(),
        lastErrorCode: "EMPLOYEE_MISMATCH",
        lastErrorMessage: `pay run ${payRun.payRunId} 已 Posted，但找不到员工 ${this.#config.employeeId} 的 payslip，无法给出转账金额`,
      };
    }
    return {
      ...base,
      status: "XeroPosted",
      payRunId: payRun.payRunId,
      ...(existing?.awaitingSince === undefined ? {} : { awaitingSince: existing.awaitingSince }),
      postedAt: payRun.postedAt ?? now.toISOString(),
      lastCheckedAt: now.toISOString(),
      bonusGrossCents: amounts.calculation.bonusGross.cents,
      bonusNetDeltaCents: amounts.calculation.bonusNetDelta.cents,
      totalPayCents: amounts.calculation.transferTotal.cents,
    };
  }

  async #write(period: PayPeriod, record: PeriodWorkflowRecord, phase: Phase, now: Date, guard: LeaseGuard): Promise<void> {
    const state = await readPostState(this.#store);
    await guard.assertCurrent();
    await this.#store.write<PostState>("post", {
      ...upsertWorkflow(state, record),
      version: state.version + 1,
      audit: [
        ...state.audit,
        {
          at: now.toISOString(),
          event: `${phase === "begin" ? "manual-post-begin" : "manual-post-reconcile"}:${record.status}`,
          detail: { ...record, payPeriodStartDate: period.payPeriodStartDate },
        },
      ],
    });
  }

  /**
   * 通知策略：每个「周期 + 事件」只排队一次（NotificationService 按 eventKey 去重）。
   * 临时查询错误不产生新通知，避免把短暂抖动变成邮件风暴。
   */
  async #queueNotifications(
    period: PayPeriod,
    previous: PeriodWorkflowRecord | undefined,
    record: PeriodWorkflowRecord,
    now: Date,
    guard: LeaseGuard,
  ): Promise<void> {
    const key = (suffix: string): string => `${period.payPeriodStartDate}:${suffix}`;
    const enqueue = async (eventKey: string, message: Parameters<NotificationService["enqueue"]>[1]): Promise<void> => {
      await guard.assertCurrent();
      await this.#notifications.enqueue(eventKey, message);
    };
    const to = this.#config.notifyTo;
    const amounts = {
      ...(record.bonusGrossCents === undefined ? {} : { bonusGross: money(record.bonusGrossCents) }),
      ...(record.bonusNetDeltaCents === undefined ? {} : { bonusNetDelta: money(record.bonusNetDeltaCents) }),
      ...(record.totalPayCents === undefined ? {} : { transferTotal: money(record.totalPayCents) }),
    };
    const xeroError = record.lastErrorCode;
    const awaitingSince = record.awaitingSince;

    if (record.status === "XeroPosted") {
      if (previous?.status === "XeroPosted" || record.postedAt === undefined || record.totalPayCents === undefined) {
        return;
      }
      await enqueue(
        key("post-success"),
        postSuccessMail({
          to,
          period,
          payRunId: record.payRunId ?? "unknown",
          postedAt: new Date(record.postedAt),
          bonusGross: money(record.bonusGrossCents ?? 0),
          bonusNetDelta: money(record.bonusNetDeltaCents ?? 0),
          transferTotal: money(record.totalPayCents),
        }),
      );
      return;
    }

    if (awaitingSince !== undefined && (record.status === "AwaitingManualPost" || xeroError === undefined)) {
      await enqueue(
        key("manual-post-required"),
        manualPostRequiredMail({
          to,
          period,
          ...(record.payRunId === undefined ? {} : { payRunId: record.payRunId }),
          amounts,
          now,
        }),
      );
      const waitedMs = now.getTime() - new Date(awaitingSince).getTime();
      const waitedMinutes = Math.max(0, Math.round(waitedMs / 60_000));
      if (waitedMs >= DELAYED_REMINDER_MS) {
        await enqueue(
          key("manual-post-delayed"),
          manualPostDelayedMail({
            to,
            period,
            ...(record.payRunId === undefined ? {} : { payRunId: record.payRunId }),
            waitedMinutes,
            amounts,
            now,
          }),
        );
      }
      if (waitedMs >= ESCALATION_MS && xeroError === undefined) {
        await enqueue(
          key("manual-post-escalated"),
          manualPostEscalatedMail({
            to,
            period,
            ...(record.payRunId === undefined ? {} : { payRunId: record.payRunId }),
            waitedMinutes,
            amounts,
            now,
          }),
        );
      }
    }

    if (record.status === "NeedsAttention" && xeroError !== undefined) {
      await enqueue(
        key(`attention:${xeroError}`),
        draftReminderMail({
          to,
          period,
          reason: xeroError,
          message: record.lastErrorMessage ?? "",
          now,
        }),
      );
    }

    if (record.status === "AwaitingManualPost" && previous?.status === "NeedsAttention") {
      await enqueue(
        key("workflow-recovered"),
        workflowRecoveredMail({
          to,
          period,
          ...(record.payRunId === undefined ? {} : { payRunId: record.payRunId }),
          message: "Xero 复核已恢复正常，仍在等待你完成 Post and file。",
          now,
        }),
      );
    }
  }
}

/** 已 Posted 的周期保留金额；未 Posted 的周期只保留等待起算点与已知金额用于展示。 */
function carryOver(
  existing: PeriodWorkflowRecord | undefined,
): Pick<
  PeriodWorkflowRecord,
  "awaitingSince" | "bonusGrossCents" | "bonusNetDeltaCents" | "totalPayCents" | "postedAt"
> {
  if (existing === undefined) return {};
  return {
    ...(existing.awaitingSince === undefined ? {} : { awaitingSince: existing.awaitingSince }),
    ...(existing.bonusGrossCents === undefined ? {} : { bonusGrossCents: existing.bonusGrossCents }),
    ...(existing.bonusNetDeltaCents === undefined
      ? {}
      : { bonusNetDeltaCents: existing.bonusNetDeltaCents }),
    ...(existing.totalPayCents === undefined ? {} : { totalPayCents: existing.totalPayCents }),
    ...(existing.postedAt === undefined ? {} : { postedAt: existing.postedAt }),
  };
}

/**
 * 金额一律来自 Xero 读回值；「Bonus 税后增加额」的基准必须是 Draft 阶段记录的
 * **不含 Bonus 的基础净额**，否则二次更新会把旧 Bonus 也算进基准。
 */
function payRunAmounts(
  payRun: PayRun,
  snapshot: DraftSnapshot | undefined,
  employeeId: string,
): { readonly calculation: BonusCalculation } | undefined {
  const slip = findPaySlip(payRun, employeeId);
  if (slip === undefined) return undefined;
  const matching = snapshot?.payRunId === payRun.payRunId ? snapshot : undefined;
  if (matching === undefined) return undefined;
  return {
    calculation: calculateBonus({
      bonusGross: money(matching.bonusGrossCents),
      totalPayBefore: money(matching.totalPayBeforeCents),
      totalPayAfter: slip.totalPay,
    }),
  };
}

/** 等待期间的展示金额：只使用与当前 PayRunID 匹配的快照，避免展示过期数字。 */
function previewAmounts(
  payRun: PayRun,
  snapshot: DraftSnapshot | undefined,
  employeeId: string,
): Pick<PeriodWorkflowRecord, "bonusGrossCents" | "bonusNetDeltaCents" | "totalPayCents"> {
  if (snapshot === undefined || snapshot.payRunId !== payRun.payRunId) return {};
  return {
    bonusGrossCents: snapshot.bonusGrossCents,
    bonusNetDeltaCents: snapshot.bonusNetDeltaCents,
    totalPayCents: snapshot.totalPayAfterCents,
  };
}

function messageFor(record: PeriodWorkflowRecord): string {
  switch (record.status) {
    case "XeroPosted":
      return `Xero 已确认 payRunStatus=Posted（${record.postedAt ?? "过账时间未知"}）；IRD filing 结果请在 Xero 核对。`;
    case "AwaitingManualPost":
      return "本周期已锁定修改，等待你在 Xero 执行 Post and file；工具会持续复核。";
    case "NeedsAttention":
      return record.lastErrorMessage ?? "需要人工处理；本工具仍会继续复核，不会把本周期当成终态失败。";
    case "DraftReady":
      return record.lastErrorMessage ?? "Draft 已就绪，等待周三 10:00 的人工过账提醒。";
    case "DraftMissing":
      return record.lastErrorMessage ?? "Xero 中还没有唯一有效的 Draft。";
  }
}

function alreadyPostedMessage(record: PeriodWorkflowRecord): string {
  return `该周期已于 ${record.postedAt ?? "（时间未知）"} 确认为 Xero Posted，本工具不再重复查询 Xero。`;
}

function outcomeOf(record: PeriodWorkflowRecord, message: string, alreadyPosted: boolean): ManualPostOutcome {
  const calculation =
    record.status === "XeroPosted" &&
    record.bonusGrossCents !== undefined &&
    record.bonusNetDeltaCents !== undefined &&
    record.totalPayCents !== undefined
      ? calculateBonus({
          bonusGross: money(record.bonusGrossCents),
          totalPayBefore: money(record.totalPayCents - record.bonusNetDeltaCents),
          totalPayAfter: money(record.totalPayCents),
        })
      : undefined;
  return {
    status: record.status,
    payPeriodStartDate: record.payPeriodStartDate,
    payPeriodEndDate: record.payPeriodEndDate,
    paymentDate: record.paymentDate,
    filingStatus: "Unknown",
    ...(record.payRunId === undefined ? {} : { payRunId: record.payRunId }),
    ...(record.awaitingSince === undefined ? {} : { awaitingSince: record.awaitingSince }),
    ...(record.postedAt === undefined ? {} : { postedAt: record.postedAt }),
    lastCheckedAt: record.lastCheckedAt ?? record.paymentDate,
    ...(record.nextCheckAt === undefined ? {} : { nextCheckAt: record.nextCheckAt }),
    attemptCount: record.attemptCount,
    ...(record.lastErrorCode === undefined ? {} : { lastErrorCode: record.lastErrorCode }),
    ...(record.lastErrorMessage === undefined ? {} : { lastErrorMessage: record.lastErrorMessage }),
    ...(record.bonusGrossCents === undefined ? {} : { bonusGrossCents: record.bonusGrossCents }),
    ...(record.bonusNetDeltaCents === undefined ? {} : { bonusNetDeltaCents: record.bonusNetDeltaCents }),
    ...(record.totalPayCents === undefined ? {} : { totalPayCents: record.totalPayCents }),
    ...(calculation === undefined ? {} : { calculation }),
    message,
    alreadyPosted,
  };
}
