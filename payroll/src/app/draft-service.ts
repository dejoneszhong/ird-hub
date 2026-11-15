import type { AppConfig } from "../config.ts";
import { assertBonusNetDeltaNotNegative, calculateBonus } from "../domain/bonus.ts";
import type { BonusCalculation } from "../domain/bonus.ts";
import { PayrollStopError, XeroTransportError } from "../domain/errors.ts";
import type { IsoTimestamp, Money } from "../domain/money.ts";
import { money, subtractMoney } from "../domain/money.ts";
import { selectUniqueDraft } from "../domain/selection.ts";
import type { PayPeriod } from "../domain/selection.ts";
import { findPaySlip } from "../domain/payrun.ts";
import type { PayRun } from "../domain/payrun.ts";
import type { Clock } from "../ports/clock.ts";
import type { Store } from "../ports/store.ts";
import type { XeroPayrollPort } from "../ports/xero.ts";
import { LeaseBusyError } from "../ports/period-lock.ts";
import type { LeaseGuard, PeriodLock } from "../ports/period-lock.ts";
import { requirePaySlip } from "./require.ts";
import { emptyDraftState, emptyPostState, isPostingStarted, latestSnapshot, pendingTransfer } from "./state.ts";
import type { DraftSnapshot, DraftState, PostState, TransferClick } from "./state.ts";

export interface DraftSubmission {
  readonly payRunId: string;
  readonly paySlipId: string;
  readonly calculation: BonusCalculation;
  readonly createdPayRun: boolean;
  /** 本次提交是否真正改变了 Xero 的 totalPay（重复提交同一金额时为 true）。 */
  readonly unchanged: boolean;
  readonly updatedAt: IsoTimestamp;
  readonly idempotencyKey: string;
  readonly automaticBankTransfer: Money;
  readonly manualTransferAmount: Money;
}

/**
 * Web 侧职责：在周三 10:00 之前创建或更新同一个 Xero Draft。
 * 所有状态判断都以从 Xero 读回的结果为准，本地只保存关联 ID 与金额快照。
 */
export class DraftService {
  readonly #xero: XeroPayrollPort;
  readonly #store: Store;
  readonly #clock: Clock;
  readonly #config: AppConfig;
  readonly #periodLock: PeriodLock;

  constructor(deps: {
    readonly xero: XeroPayrollPort;
    readonly store: Store;
    readonly clock: Clock;
    readonly config: AppConfig;
    readonly periodLock: PeriodLock;
  }) {
    this.#xero = deps.xero;
    this.#store = deps.store;
    this.#clock = deps.clock;
    this.#config = deps.config;
    this.#periodLock = deps.periodLock;
  }

  /** 当前本地缓存的快照，只用于界面展示，不作为过账依据。 */
  async currentSnapshot(period: PayPeriod): Promise<DraftSnapshot | undefined> {
    const state = (await this.#store.read<DraftState>("draft")) ?? emptyDraftState();
    return latestSnapshot(state, period.payPeriodStartDate);
  }

  /** 记录点击“去转账”（不调用 Xero，不代表已转账）。同一周期只留最近 5 条，旧周期的清掉。 */
  async recordTransferClick(input: { readonly period: PayPeriod; readonly amountCents: number }): Promise<TransferClick> {
    const now = this.#clock.now();
    const click: TransferClick = {
      payPeriodStartDate: input.period.payPeriodStartDate,
      amountCents: input.amountCents,
      clickedAt: now.toISOString(),
    };
    try {
      await this.#periodLock.withLease(input.period.payPeriodStartDate, "web", async (guard) => {
        const state = (await this.#store.read<DraftState>("draft")) ?? emptyDraftState();
        await guard.assertCurrent();
        const keep = (state.transferClicks ?? []).filter(
          (c) => c.payPeriodStartDate === click.payPeriodStartDate
            && now.getTime() - new Date(c.clickedAt).getTime() < 7 * 24 * 60 * 60_000,
        ).slice(-4);
        await this.#store.write<DraftState>("draft", {
          ...state,
          version: state.version + 1,
          transferClicks: [...keep, click],
          audit: [...state.audit, { at: click.clickedAt, event: "transfer-clicked", detail: { ...click } }],
        });
      });
    } catch (error) {
      if (error instanceof LeaseBusyError) {
        throw new PayrollStopError("POSTING_LOCKED", `周期 ${input.period.payPeriodStartDate} 正由其他工资操作处理`, { period: input.period });
      }
      throw error;
    }
    return click;
  }

  /** 当前周期、当前金额是否在 24 小时内点过“去转账”。 */
  async pendingTransfer(period: PayPeriod, amountCents: number | undefined): Promise<TransferClick | undefined> {
    return pendingTransfer(await this.#store.read<DraftState>("draft"), period.payPeriodStartDate, amountCents, this.#clock.now());
  }

  async submitBonus(input: { readonly period: PayPeriod; readonly bonusGross: Money }): Promise<DraftSubmission> {
    try {
      return await this.#periodLock.withLease(input.period.payPeriodStartDate, "web", (guard) =>
        this.#submitBonus(input, guard));
    } catch (error) {
      if (error instanceof LeaseBusyError) {
        throw new PayrollStopError("POSTING_LOCKED", `周期 ${input.period.payPeriodStartDate} 正由其他工资操作处理`, { period: input.period });
      }
      throw error;
    }
  }

  /** 周一调度使用：只确保本周 Draft 存在，不写入或猜测 Bonus。 */
  async ensureDraft(period: PayPeriod): Promise<{ readonly payRunId: string; readonly createdPayRun: boolean }> {
    try {
      return await this.#periodLock.withLease(period.payPeriodStartDate, "scheduler", async (guard) => {
        const result = await this.#findOrCreateDraft(period, guard);
        return { payRunId: result.payRun.payRunId, createdPayRun: result.createdPayRun };
      });
    } catch (error) {
      if (error instanceof LeaseBusyError) throw new PayrollStopError("POSTING_LOCKED", `周期 ${period.payPeriodStartDate} 正由其他工资操作处理`);
      throw error;
    }
  }

  async #submitBonus(input: { readonly period: PayPeriod; readonly bonusGross: Money }, guard: LeaseGuard): Promise<DraftSubmission> {
    const now = this.#clock.now();
    const postState = (await this.#store.read<PostState>("post")) ?? emptyPostState();
    if (isPostingStarted(postState, input.period.payPeriodStartDate)) {
      throw new PayrollStopError(
        "POSTING_LOCKED",
        `周期 ${input.period.payPeriodStartDate} 已进入 Posted 流程，本工具禁止再修改该 pay run`,
        { period: input.period },
      );
    }

    const { payRun, createdPayRun } = await this.#findOrCreateDraft(input.period, guard);
    const slipBefore = requirePaySlip(payRun, this.#config.employeeId, "读取基准净额");
    const totalPayBeforeWrite = slipBefore.totalPay;

    /**
     * 设计口径的「加入 Bonus 前」是**不含 Bonus 的基础净额**。
     * 二次更新时 Xero 当前读回的 totalPay 已经包含旧 Bonus，因此要按上一条快照记录的
     * 税后增加额把它减掉，还原成基础净额；若 Xero 里已经找不到 Bonus 行，则以当前读回值为准。
     */
    const existingSnapshot = latestSnapshot(
      (await this.#store.read<DraftState>("draft")) ?? emptyDraftState(),
      input.period.payPeriodStartDate,
    );
    const hasExistingBonus = slipBefore.earningsLines.some(
      (line) => line.earningsType === this.#config.bonusEarningsType && line.isTaxableEarnings,
    );
    if (hasExistingBonus && (existingSnapshot === undefined || existingSnapshot.payRunId !== payRun.payRunId)) {
      throw new PayrollStopError(
        "LOCAL_STATE_MISMATCH",
        "Xero Draft 已有 Bonus，但缺少与该 PayRun 匹配的本地快照；已停止更新以免错误计算税后金额",
        { payRunId: payRun.payRunId },
      );
    }
    if (hasExistingBonus && existingSnapshot !== undefined && existingSnapshot.payRunId === payRun.payRunId) {
      const bonusGrossInXero = slipBefore.earningsLines
        .filter((line) => line.earningsType === this.#config.bonusEarningsType && line.isTaxableEarnings)
        .reduce((sum, line) => sum + line.amount.cents, 0);
      if (
        existingSnapshot.paySlipId !== slipBefore.paySlipId ||
        bonusGrossInXero !== existingSnapshot.bonusGrossCents ||
        totalPayBeforeWrite.cents !== existingSnapshot.totalPayAfterCents
      ) {
        throw new PayrollStopError(
          "POST_NOT_CONFIRMED",
          "Xero 中的 Bonus 或净额已在工具外变化，已停止更新；请人工核对后再继续",
          { payRunId: payRun.payRunId },
        );
      }
    }
    const totalPayBefore =
      hasExistingBonus &&
      existingSnapshot !== undefined &&
      existingSnapshot.payRunId === payRun.payRunId
        ? subtractMoney(totalPayBeforeWrite, money(existingSnapshot.bonusNetDeltaCents))
        : totalPayBeforeWrite;

    const idempotencyKey = `bonus:${input.period.payPeriodStartDate}:${input.bonusGross.cents}`;
    await guard.assertCurrent();
    await this.#xero.upsertDraftBonusEarning({
      payRunId: payRun.payRunId,
      paySlipId: slipBefore.paySlipId,
      earningsType: this.#config.bonusEarningsType,
      amount: input.bonusGross,
      idempotencyKey,
    });

    // 写请求的返回值一律不信，必须重新 GET 读回。
    const refreshed = await this.#readBackBonus(
      payRun.payRunId,
      input.bonusGross,
      totalPayBeforeWrite,
      existingSnapshot === undefined
        ? input.bonusGross.cents !== 0
        : input.bonusGross.cents !== existingSnapshot.bonusGrossCents,
    );
    const slipAfter = requirePaySlip(refreshed, this.#config.employeeId, "读取写入 Bonus 后的净额");
    const calculation = calculateBonus({
      bonusGross: input.bonusGross,
      totalPayBefore,
      totalPayAfter: slipAfter.totalPay,
    });
    assertBonusNetDeltaNotNegative(calculation);
    const automaticBankTransfer = money(this.#config.automaticBankTransferCents);
    const manualTransferAmount = subtractMoney(calculation.totalPayAfter, automaticBankTransfer);
    if (manualTransferAmount.cents < 0) {
      throw new PayrollStopError("BONUS_NET_DELTA_NEGATIVE", "Xero 本周税后总额低于银行自动转账金额，已停止并请人工核对");
    }

    const snapshot: DraftSnapshot = {
      payPeriodStartDate: input.period.payPeriodStartDate,
      payPeriodEndDate: input.period.payPeriodEndDate,
      paymentDate: input.period.paymentDate,
      payRunId: payRun.payRunId,
      paySlipId: slipAfter.paySlipId,
      bonusGrossCents: calculation.bonusGross.cents,
      bonusNetDeltaCents: calculation.bonusNetDelta.cents,
      totalPayBeforeCents: calculation.totalPayBefore.cents,
      totalPayAfterCents: calculation.totalPayAfter.cents,
      automaticBankTransferCents: automaticBankTransfer.cents,
      manualTransferAmountCents: manualTransferAmount.cents,
      updatedAt: now.toISOString(),
      idempotencyKey,
      // 「本次提交有没有真正改变 Xero 的净额」用于提示重复提交。
      unchanged: slipAfter.totalPay.cents === totalPayBeforeWrite.cents,
    };

    const state = (await this.#store.read<DraftState>("draft")) ?? emptyDraftState();
    await guard.assertCurrent();
    await this.#store.write<DraftState>("draft", {
      ...state,
      version: state.version + 1,
      snapshots: [
        ...state.snapshots.filter(
          (item) => item.payPeriodStartDate !== input.period.payPeriodStartDate,
        ),
        snapshot,
      ],
      audit: [
        ...state.audit,
        {
          at: now.toISOString(),
          event: createdPayRun ? "draft-created" : "draft-updated",
          detail: {
            payRunId: payRun.payRunId,
            paySlipId: slipAfter.paySlipId,
            bonusGrossCents: snapshot.bonusGrossCents,
            bonusNetDeltaCents: snapshot.bonusNetDeltaCents,
            totalPayAfterCents: snapshot.totalPayAfterCents,
            idempotencyKey,
          },
        },
      ],
    });

    return {
      payRunId: payRun.payRunId,
      paySlipId: slipAfter.paySlipId,
      calculation,
      createdPayRun,
      unchanged: slipAfter.totalPay.cents === totalPayBeforeWrite.cents,
      updatedAt: now.toISOString(),
      idempotencyKey,
      automaticBankTransfer,
      manualTransferAmount,
    };
  }

  async #findOrCreateDraft(period: PayPeriod, guard: LeaseGuard): Promise<{ payRun: PayRun; createdPayRun: boolean }> {
    const query = {
      payrollCalendarId: this.#config.payrollCalendarId,
      payPeriodStartDate: period.payPeriodStartDate,
      payPeriodEndDate: period.payPeriodEndDate,
    };
    const candidates = await this.#hydrateCandidates(await this.#xero.listPayRuns(query));

    if (candidates.length > 0) {
      return {
        payRun: selectUniqueDraft({
          candidates,
          payrollCalendarId: this.#config.payrollCalendarId,
          period,
          employeeId: this.#config.employeeId,
        }),
        createdPayRun: false,
      };
    }

    await guard.assertCurrent();
    const created = await this.#xero.createDraftPayRun({
      payrollCalendarId: this.#config.payrollCalendarId,
      payPeriodStartDate: period.payPeriodStartDate,
      payPeriodEndDate: period.payPeriodEndDate,
      paymentDate: period.paymentDate,
      idempotencyKey: `draft-create:${period.payPeriodStartDate}`,
    });
    const readBack = await this.#xero.getPayRun(created.payRunId);
    if (readBack === null) {
      throw new XeroTransportError(`创建 Draft 后无法读回 pay run ${created.payRunId}`);
    }

    // 创建后立即复查：确认没有同时冒出第二个候选，否则宁可停机。
    const recheck = await this.#hydrateCandidates(await this.#xero.listPayRuns(query));
    const selected = selectUniqueDraft({
      candidates: recheck,
      payrollCalendarId: this.#config.payrollCalendarId,
      period,
      employeeId: this.#config.employeeId,
    });
    return { payRun: selected, createdPayRun: true };
  }

  async #hydrateCandidates(candidates: readonly PayRun[]): Promise<readonly PayRun[]> {
    return Promise.all(candidates.map(async (candidate) => {
      const detailed = await this.#xero.getPayRun(candidate.payRunId);
      if (detailed === null) throw new XeroTransportError(`候选 Pay Run ${candidate.payRunId} 在读取详情时消失`);
      return detailed;
    }));
  }

  async #readBack(payRunId: string, context: string): Promise<PayRun> {
    const payRun = await this.#xero.getPayRun(payRunId);
    if (payRun === null) {
      throw new XeroTransportError(`${context}读回 pay run ${payRunId} 返回空`);
    }
    return payRun;
  }

  async #readBackBonus(payRunId: string, expected: Money, previousTotal: Money, requireChange: boolean): Promise<PayRun> {
    const delays = [250, 500, 1_000] as const;
    let previousCandidate: PayRun | undefined;
    for (let attempt = 0; attempt <= delays.length; attempt += 1) {
      const payRun = await this.#readBack(payRunId, "写入 Bonus 后");
      const slip = findPaySlip(payRun, this.#config.employeeId);
      const amount = slip?.earningsLines
        .filter((line) => line.earningsType === this.#config.bonusEarningsType && line.isTaxableEarnings)
        .reduce((sum, line) => sum + line.amount.cents, 0);
      const total = slip?.totalPay.cents;
      const changed = !requireChange || total !== previousTotal.cents;
      if (amount === expected.cents && changed && previousCandidate !== undefined) {
        const priorSlip = findPaySlip(previousCandidate, this.#config.employeeId);
        if (priorSlip?.totalPay.cents === total) return payRun;
      }
      previousCandidate = amount === expected.cents && changed ? payRun : undefined;
      const wait = delays[attempt];
      if (wait !== undefined) await this.#clock.sleep(wait);
    }
    throw new XeroTransportError(`写入 Bonus 后 Xero 未在限定时间内完成重算（pay run ${payRunId}）`);
  }
}

export function hasEmployeeSlip(payRun: PayRun, employeeId: string): boolean {
  return findPaySlip(payRun, employeeId) !== undefined;
}
